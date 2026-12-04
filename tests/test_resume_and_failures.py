"""Phase A: segment persistence, failure classification, auth abort and job summary (offline)."""
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import request
import workshop_app as app


class ResumeAndFailureTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.service = app.WorkshopService(self.root / 'data')
        self.library = self.root / 'SteamLibrary'
        self.mod = self.library / 'steamapps/workshop/content/394360/321'
        self.source = self.mod / 'localisation/english/many_l_english.yml'
        self.source.parent.mkdir(parents=True)
        lines = ''.join(f' entry_{index:03}:0 "Word {index} $VALUE$"\n' for index in range(200))
        self.source.write_text('l_english:\n' + lines + ' bad:0 "Bad" broken\n', encoding='utf-8')
        self.service.save_config({'steam_libraries': [str(self.library)]})
        with patch.object(app, 'steam_libraries', return_value=[self.library]):
            self.item = self.service.scan(lambda ids: {})[0]
        self.identifier = self.item['id']
        self.browser = self.service.cache.browser

    @staticmethod
    def chinese(text):
        return '中文 ' + text

    def stored(self):
        with self.service.connect() as db:
            return db.execute('SELECT COUNT(*) FROM translation_entries WHERE mod_id=?', (self.identifier,)).fetchone()[0]

    def test_interrupted_job_keeps_finished_segments_and_resumes(self):
        calls = []

        def stops_after_first_segment(texts, *args):
            calls.append(len(texts))
            if len(calls) > 1:
                raise request.ProviderAuthError(401)
            return [{'text': self.chinese(text), 'success': True} for text in texts]

        with self.assertRaises(request.ProviderAuthError):
            self.service.translate(self.identifier, translator=stops_after_first_segment, deploy=False)
        self.assertEqual(calls, [150, 50])
        self.assertEqual(self.stored(), 150)
        # The entry browser already shows the saved segment after the stop.
        self.assertEqual(self.browser.list(self.identifier, 'cached')['total'], 150)

        resumed = []

        def counting(texts, *args):
            resumed.extend(texts)
            return [{'text': self.chinese(text), 'success': True} for text in texts]

        result = self.service.translate(self.identifier, translator=counting, deploy=False)
        self.assertEqual(len(resumed), 50)
        self.assertEqual(result['summary']['cached'], 150)
        self.assertEqual(result['summary']['ai_success'], 50)
        self.assertEqual(self.stored(), 200)

    def test_failures_are_classified_shown_in_browser_and_cleared_on_success(self):
        def half_fails(texts, *args):
            results = []
            for text in texts:
                index = int(text.split()[1])
                if index % 2:
                    results.append({'text': text, 'success': False, 'error': request.FAILURE_KINDS['rate_limit'], 'error_kind': 'rate_limit'})
                elif index % 4 == 2:
                    results.append({'text': 'still english ' + text, 'success': True})
                else:
                    results.append({'text': self.chinese(text), 'success': True})
            return results

        result = self.service.translate(self.identifier, translator=half_fails, deploy=False)
        summary = result['summary']
        self.assertEqual(summary['ai_success'] + summary['ai_failed'], 200)
        self.assertEqual(summary['failure_kinds'], {'rate_limit': 100, 'wrong_language': 50})
        self.assertEqual(summary['format_error_lines'], 1)
        self.assertEqual(summary['kept_source'], 151)
        self.assertEqual(self.item['counts']['ai_failed'], 150)
        failed = self.browser.list(self.identifier, 'ai_failed', page_size=200)
        self.assertEqual(failed['total'], 150)
        reasons = {row['reason'] for row in failed['entries']}
        self.assertIn('AI 翻译失败：' + request.FAILURE_KINDS['rate_limit'], reasons)
        self.assertTrue(any('未返回目标语言' in reason for reason in reasons))
        # AI failure is an automatic status only.
        with self.assertRaises(ValueError):
            self.browser.mark(self.identifier, failed['entries'][0]['entry_id'], 'ai_failed')

        sent = []

        def succeeds(texts, *args):
            sent.extend(texts)
            return [{'text': self.chinese(text), 'success': True} for text in texts]

        self.service.translate(self.identifier, translator=succeeds, deploy=False)
        self.assertEqual(len(sent), 150)
        self.assertEqual(self.browser.list(self.identifier, 'ai_failed')['total'], 0)
        with self.service.connect() as db:
            self.assertEqual(db.execute('SELECT COUNT(*) FROM translation_failures').fetchone()[0], 0)


    def test_segment_error_reports_its_real_cause(self):
        def broken(texts, *args):
            raise ValueError('batch_size 和 pool_size 必须大于零')

        result = self.service.translate(self.identifier, translator=broken, deploy=False)
        self.assertEqual(result['summary']['failure_kinds'], {'other': 200})
        reasons = {row['reason'] for row in self.browser.list(self.identifier, 'ai_failed', page_size=5)['entries']}
        self.assertTrue(all('请求结果数量' not in reason for reason in reasons), reasons)


class RequestFailureTests(unittest.TestCase):
    config = {'api_key': 'test-key', 'model': 'fake', 'target_language': 'zh-CN'}

    def run_batch(self, complete, texts):
        with patch.object(request, 'text_completion', return_value=complete), patch.object(request.time, 'sleep'):
            return request.request_deepseek_batch(texts, 'st', 0, len(texts), batch_size=2, pool_size=1, config=self.config)

    def test_auth_rejection_stops_the_whole_batch_run(self):
        calls = []

        def rejected(**kwargs):
            calls.append(1)
            raise request.ProviderError(401)

        with self.assertRaises(request.ProviderAuthError) as caught:
            self.run_batch(rejected, [f'Text {index}' for index in range(20)])
        self.assertNotIn('test-key', str(caught.exception))
        self.assertEqual(len(calls), 1)

    def test_rate_limit_and_timeout_are_classified_after_retries(self):
        calls = []

        def limited(**kwargs):
            calls.append(1)
            raise request.ProviderError(429)

        results = self.run_batch(limited, ['One', 'Two'])
        self.assertEqual(len(calls), 4)
        self.assertEqual([r['error_kind'] for r in results], ['rate_limit', 'rate_limit'])
        self.assertFalse(any(r['success'] for r in results))

    def test_batch_requests_allow_slow_reasoning_models(self):
        seen = {}

        def factory(config, timeout=90, max_retries=0):
            seen['timeout'] = timeout
            return lambda **kwargs: '中文'

        with patch.object(request, 'text_completion', side_effect=factory):
            request.request_deepseek_batch(['One'], 'st', 0, 1, batch_size=1, pool_size=1, config=self.config)
        self.assertEqual(seen['timeout'], 180)
        self.assertEqual(app.DEFAULT_CONFIG['batch_size'], 40)

    def test_failure_kind_mapping(self):
        cases = [
            (request.ProviderError(403), 'auth'),
            (request.ProviderError(429), 'rate_limit'),
            (request.ProviderError(408), 'timeout'),
            (TimeoutError(), 'timeout'),
            (request.ProviderError(502), 'server_error'),
            (request.ProviderError(400), 'provider_other'),
            (ConnectionResetError(), 'network'),
            (ValueError('模型返回空文本'), 'empty'),
            (KeyError('choices'), 'bad_response'),
            (RuntimeError('x'), 'other'),
        ]
        for error, kind in cases:
            with self.subTest(error=error):
                self.assertEqual(request.failure_kind(error)[0], kind)
        self.assertEqual(request.validation_kind('Hello $X$', '你好')[0], 'format_mismatch')
        self.assertEqual(request.validation_kind('Hello', 'Hello')[0], 'wrong_language')


class ValidatorFixTests(unittest.TestCase):
    def test_icon_token_stops_at_escape_and_color_code(self):
        source = r'§HHead of State§!\n\nName:\n§YTakahito§!\n\n£portrait_Takahito\n\nRole:\n§YRegent§!'
        self.assertIn('£portrait_Takahito', request.TOKENS.findall(source))
        translated = r'§H国家元首§!\n\n姓名：\n§Y崇仁§!\n\n£portrait_Takahito\n\n职务：\n§Y摄政§!'
        self.assertTrue(request.valid_translation(source, translated, 'zh-CN'))
        self.assertIn('£GFX_icon£', request.TOKENS.findall('Gain £GFX_icon£ now'))

    def test_unchanged_acronym_is_accepted_but_other_english_is_not(self):
        self.assertTrue(request.valid_translation('MNSC', 'MNSC', 'zh-CN'))
        self.assertTrue(request.valid_translation('EOKA', ' EOKA ', 'zh-CN'))
        self.assertFalse(request.valid_translation('Oralstaaten', 'Oralstaaten', 'zh-CN'))
        self.assertFalse(request.valid_translation('MNSC', 'MNSD', 'zh-CN'))
        self.assertFalse(request.valid_translation('The Army', 'The Army', 'zh-CN'))

    def test_hoi4_prompt_and_code_have_no_content_abort(self):
        for language in ('zh-CN', 'zh-TW', 'ru', 'ko', 'ja'):
            self.assertNotIn('__ILLEGAL_CONTENT_ABORT__', request.findrule('hoi4', language))
        self.assertFalse(hasattr(request, 'audit_hoi4_compliance'))


if __name__ == '__main__':
    unittest.main()
