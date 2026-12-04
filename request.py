#print(findrule("st"))
import json
from pathlib import Path
import concurrent.futures

# SDK imports are deferred until a real API request or packaged self-test.
OpenAI = None
class APIConnectionError(Exception):
    pass
class APITimeoutError(Exception):
    pass

def load_sdk():
    global OpenAI, APIConnectionError, APITimeoutError
    if OpenAI is not None:
        return
    try:
        from openai import OpenAI as sdk_client, APIConnectionError as sdk_connection, APITimeoutError as sdk_timeout
    except ImportError as error:
        raise RuntimeError('缺少 openai 依赖，请运行启动脚本或安装 requirements.txt') from error
    OpenAI, APIConnectionError, APITimeoutError = sdk_client, sdk_connection, sdk_timeout

import logging
import time
import os
import re
from collections import Counter


_RULES_CACHE = None

def findrule(game, language=None):
    from localization import normalize, current_language
    language = normalize(language or current_language())
    """
    仅在首次调用时读取 rules.json，后续直接复用缓存，避免频繁 IO。
    """
    global _RULES_CACHE
    if _RULES_CACHE is None:
        rules_path = Path(__file__).resolve().parent / "rules.json"
        with rules_path.open("r", encoding="utf-8") as fi:
            _RULES_CACHE = json.load(fi)
    if 'common' in _RULES_CACHE:
        context = _RULES_CACHE.get('games', {}).get(game, {})
        common = _RULES_CACHE.get('languages', {}).get(language, {}).get('common', _RULES_CACHE['common'])
        guidance = _RULES_CACHE.get('languages', {}).get(language, {}).get('games', {}).get(game, context.get('guidance', ''))
        return (common + {'zh-CN':'\n\n当前游戏：', 'zh-TW':'\n\n目前遊戲：', 'ru':'\n\nИгра: ', 'ko':'\n\n게임: ', 'ja':'\n\nゲーム：', 'en':'\n\nCurrent game: '}.get(language, '\n\nCurrent game: ') + context.get('name', game)
                + '\n' + guidance)
    return _RULES_CACHE[game]
#print(findrule("st"))
# Match script variables, game icons, colour/format tokens and literal escapes.
TOKENS = re.compile(r'\$[^$\r\n]*\$|\[[^\]\r\n]*\]|£[^£\s\\§]+£?|@[A-Za-z0-9_]+!?|§(?:[^\r\n]|$)|\#(?:[A-Za-z][A-Za-z0-9_]*|!)|\\+(?:[nrt"]|\\)')

def output_text(text):
    """The exact value the YML parser will read after publication."""
    text = text.replace('\n', r'\n')
    return re.sub(r'(?<!\\)((?:\\\\)*)"', r'\1\\"', text)

def protect_tokens(text):
    """Protect even malformed source markers; the model must not repair them."""
    import secrets
    prefix = 'WT' + secrets.token_hex(8) + '_'
    tokens = {}
    def mask(match):
        placeholder = '⟦' + prefix + str(len(tokens)) + '⟧'
        tokens[placeholder] = match.group()
        return placeholder
    return TOKENS.sub(mask, text), tokens

class ProtectedTokenError(ValueError):
    pass

def restore_tokens(text, tokens):
    placeholders = re.findall(r'⟦WT[a-f0-9]+_\d+⟧', text)
    if Counter(placeholders) != Counter(tokens.keys()):
        raise ProtectedTokenError('受保护的变量占位符缺失、重复或被修改')
    for placeholder, original in tokens.items():
        text = text.replace(placeholder, original)
    return text

def validation_error(original, translated, language=None):
    from localization import current_language
    language = language or current_language()
    pattern = target_pattern(language)
    if not is_token_only(original) and not re.search(pattern, translated):
        return '未返回目标语言译文，不能将英文回复作为完成缓存'
    before, after = Counter(TOKENS.findall(original)), Counter(TOKENS.findall(output_text(translated)))
    details = []
    for label, tokens in (('缺少', before - after), ('新增', after - before)):
        if tokens:
            details.append(label + '格式标记 ' + repr(list(tokens.elements())[:8]))
    return '；'.join(details) or '返回空文本、分隔符或不支持的换行'

def is_token_only(text):
    """若文本为空白，或剔除全部游戏标识符后不再包含任何英文字母，则视为仅剩标识符/已翻译。"""
    return not isinstance(text, str) or not re.search(r'[A-Za-z]', TOKENS.sub('', text))


def target_pattern(language):
    return {'ru': r'[\u0400-\u052f]', 'ko': r'[\uac00-\ud7af\u1100-\u11ff]',
            'ja': r'[\u3040-\u30ff\u3400-\u9fff]',
            'en': r'[a-zA-Z]'}.get(language, r'[\u3400-\u9fff]')

# All-caps abbreviations such as MNSC or EOKA may legitimately stay untranslated.
ACRONYM = re.compile(r'[A-Z][A-Z0-9&./-]{1,11}')


def kept_acronym(original, translated):
    return isinstance(original, str) and isinstance(translated, str) and bool(ACRONYM.fullmatch(original.strip())) and translated.strip() == original.strip()


def valid_translation(original, translated, language=None):
    from localization import current_language
    language = language or current_language()
    if not isinstance(original, str) or not isinstance(translated, str):
        return False
    if not original.strip():
        return translated == original
    return (bool(translated.strip())
            and "---SEPARATOR---" not in translated
            and (is_token_only(original) or kept_acronym(original, translated) or bool(re.search(target_pattern(language), translated)))
            and Counter(TOKENS.findall(original)) == Counter(TOKENS.findall(output_text(translated))))

API_FORMATS = ('openai', 'responses', 'anthropic')


class ProviderError(RuntimeError):
    def __init__(self, status_code):
        self.status_code = status_code
        super().__init__(f'模型服务返回 HTTP {status_code}')


class ProviderAuthError(RuntimeError):
    """Rejected credentials fail every request, so the whole job stops at once."""
    def __init__(self, status_code):
        self.status_code = status_code
        super().__init__(f'模型服务拒绝鉴权（HTTP {status_code}）：请检查 API Key、模型权限和接口地址。'
                         '已完成的分段已保存，修正后重新开始会复用这些结果。')


FAILURE_KINDS = {
    'rate_limit': '限流（HTTP 429），重试后仍失败',
    'timeout': '请求超时，重试后仍失败',
    'network': '网络连接失败，重试后仍失败',
    'server_error': '模型服务内部错误',
    'provider_other': '模型服务返回错误',
    'empty': '模型返回空文本',
    'bad_response': '模型返回格式异常',
    'wrong_language': '未返回目标语言译文',
    'format_mismatch': '变量或格式标记不一致',
    'other': '翻译请求失败',
}


def failure_kind(error):
    """Map an exception to a stable category without echoing provider response bodies."""
    status = getattr(error, 'status_code', None)
    if status in (401, 403):
        return 'auth', f'鉴权失败（HTTP {status}）'
    if status == 429:
        return 'rate_limit', FAILURE_KINDS['rate_limit']
    if isinstance(error, (APITimeoutError, TimeoutError)) or status == 408:
        return 'timeout', FAILURE_KINDS['timeout']
    if isinstance(status, int) and status >= 500:
        return 'server_error', f'{FAILURE_KINDS["server_error"]}（HTTP {status}）'
    if isinstance(status, int):
        return 'provider_other', f'{FAILURE_KINDS["provider_other"]}（HTTP {status}）'
    if isinstance(error, (APIConnectionError, OSError)):
        return 'network', FAILURE_KINDS['network']
    if isinstance(error, ValueError) and str(error) == '模型返回空文本':
        return 'empty', FAILURE_KINDS['empty']
    if isinstance(error, (KeyError, IndexError, TypeError, json.JSONDecodeError)):
        return 'bad_response', FAILURE_KINDS['bad_response']
    return 'other', f'{FAILURE_KINDS["other"]}（{type(error).__name__}）'


def validation_kind(original, translated, language=None):
    reason = validation_error(original, translated, language)
    return ('wrong_language' if reason.startswith('未返回目标语言') else 'format_mismatch'), reason


def provider_json(config, endpoint, payload=None, timeout=20):
    import http.client
    import socket
    from urllib.parse import urlsplit

    url = urlsplit(config['base_url'].rstrip('/'))
    if url.scheme not in ('http', 'https') or not url.hostname or url.username or url.password or url.query or url.fragment:
        raise ValueError('API 地址无效')
    headers = {'Accept': 'application/json'}
    if config.get('api_format') == 'anthropic':
        headers.update({'x-api-key': config['api_key'], 'anthropic-version': '2023-06-01'})
    else:
        headers['Authorization'] = 'Bearer ' + config['api_key']
    if payload is not None:
        headers['Content-Type'] = 'application/json'

    address = config.get('_api_address')

    class PinnedHTTPSConnection(http.client.HTTPSConnection):
        def connect(self):
            # Connect to the validated address while keeping hostname-based TLS verification.
            raw = socket.create_connection((address, self.port), self.timeout)
            try:
                self.sock = self._context.wrap_socket(raw, server_hostname=self.host)
            except BaseException:
                raw.close()
                raise

    if address and url.scheme != 'https':
        raise ValueError('网页版 API 地址必须使用 HTTPS')
    connection_type = (PinnedHTTPSConnection if address else http.client.HTTPSConnection) if url.scheme == 'https' else http.client.HTTPConnection
    conn = connection_type(url.hostname, url.port, timeout=timeout)
    try:
        conn.request('POST' if payload is not None else 'GET', url.path + '/' + endpoint,
                     body=json.dumps(payload).encode() if payload is not None else None, headers=headers)
        response = conn.getresponse()
        if response.status != 200:
            raise ProviderError(response.status)
        raw = response.read(2 * 1024 * 1024 + 1)
        if len(raw) > 2 * 1024 * 1024:
            raise ValueError('模型服务返回内容过大')
        return json.loads(raw)
    finally:
        conn.close()


def list_models(config):
    models = provider_json(config, 'models').get('data', [])
    return sorted({row['id'] for row in models if isinstance(row, dict)
                   and isinstance(row.get('id'), str) and 0 < len(row['id']) <= 120})[:1000]


def text_completion(config, timeout=90, max_retries=0):
    api_format = config.get('api_format', 'openai')
    if api_format == 'openai' and not config.get('_api_address'):
        load_sdk()
        client = OpenAI(api_key=config['api_key'], base_url=config.get('base_url', 'https://api.deepseek.com'),
                        timeout=timeout, max_retries=max_retries)

    def complete(model, messages, max_tokens=None):
        if api_format == 'anthropic':
            payload = {'model': model, 'max_tokens': max_tokens or 8192,
                       'system': '\n'.join(m['content'] for m in messages if m['role'] == 'system'),
                       'messages': [m for m in messages if m['role'] != 'system']}
            result = provider_json(config, 'messages', payload, timeout)
            return ''.join(b['text'] for b in result['content'] if b['type'] == 'text')
        if api_format == 'responses':
            payload = {'model': model, 'input': messages, 'store': False}
            if max_tokens:
                payload['max_output_tokens'] = max_tokens
            result = provider_json(config, 'responses', payload, timeout)
            return ''.join(b['text'] for item in result['output'] if item['type'] == 'message'
                           for b in item['content'] if b['type'] == 'output_text')
        options = {'model': model, 'messages': messages}
        if max_tokens:
            options['max_tokens'] = max_tokens
        if config.get('_api_address'):
            result = provider_json(config, 'chat/completions', options, timeout)
            return result['choices'][0]['message']['content']
        return client.chat.completions.create(**options).choices[0].message.content

    return complete


def request_deepseek_batch(tran, game, al_cnt, all_len, batch_size=25, pool_size=40, config=None, progress=None, glossary=None):
    """返回与输入顺序一致的 {text, success, error}；失败项保留原文。"""
    if batch_size < 1 or pool_size < 1:
        raise ValueError("batch_size 和 pool_size 必须大于零")
    if not tran:
        return []
    translatable = [index for index, text in enumerate(tran) if not is_token_only(text)]
    if len(translatable) != len(tran):
        # 空白或仅含标识符/数字/标点的条目直接视为已翻译，跳过 API 送审并原样保留全部标识符。
        results = [{"text": text, "success": True, "error": None} for text in tran]
        if translatable:
            translated = request_deepseek_batch([tran[index] for index in translatable], game,
                al_cnt + len(tran) - len(translatable), all_len, batch_size, pool_size, config, progress, glossary=glossary)
            for index, result in zip(translatable, translated):
                results[index] = result
        return results
    config = config or {}
    if glossary is None:
        glossary = config.get("glossary")
    api_key = config.get("api_key") or os.environ.get("DEEPSEEK_API_KEY")
    if not api_key:
        raise RuntimeError("请在设置中填写 API Key")
    # Reasoning models can take 100+ seconds for a 40-entry batch; 90 s would time out and resend.
    complete = text_completion({**config, 'api_key': api_key}, timeout=180)
    model = config.get("model", "deepseek-chat")
    language = config.get('target_language', 'zh-CN')
    rule = findrule(game, language)
    separator = "\n---SEPARATOR---\n"

    def _glossary_suffix(texts):
        if not glossary:
            return ''
        from glossary import format_glossary_prompt_for_batch
        return format_glossary_prompt_for_batch(texts, glossary, language)

    def failed(original, error, kind='other'):
        return {"text": original, "success": False, "error": error, "error_kind": kind}

    rejected = []

    def request_failed(original, error):
        kind, reason = failure_kind(error)
        if kind == 'auth':
            rejected.append(error.status_code)
            raise ProviderAuthError(error.status_code)
        return failed(original, reason, kind)

    def translate_text(text, protected=False, extra_rule=''):
        # SDK 重试关闭，由这里控制：首次请求加最多三次临时错误重试。
        for attempt in range(4):
            if rejected:
                # Another worker hit rejected credentials; send nothing more.
                raise ProviderAuthError(rejected[0])
            try:
                content = complete(
                    model=model,
                    messages=[{"role": "system", "content": rule + extra_rule + (
                        '\n本条中的 ⟦WT…⟧ 是程序保护的游戏标记。必须逐字保留每个占位符各一次，'
                        '不要翻译、删除、复制或修复它们。仅翻译其余正文，仅返回译文。' if protected else '')},
                              {"role": "user", "content": text}],
                )
                if not isinstance(content, str) or not content.strip():
                    raise ValueError("模型返回空文本")
                return content
            except Exception as error:
                status = getattr(error, "status_code", None)
                transient = isinstance(error, (APIConnectionError, APITimeoutError, OSError)) or status in (408, 409, 429) or (isinstance(status, int) and status >= 500)
                if not transient or attempt == 3:
                    raise
                time.sleep(2 ** attempt)

    def translate_batch(batch):
        batch_glossary = _glossary_suffix(batch)
        try:
            content = translate_text(separator.join(batch), extra_rule=batch_glossary)
        except ProviderAuthError:
            raise
        except Exception as error:
            logging.warning("翻译请求失败，条目保留原文且不缓存 (%s)", type(error).__name__)
            return [request_failed(text, error) for text in batch]
        parts = content.split(separator)
        if len(parts) == len(batch) and all(valid_translation(original, part.strip(), language) for part, original in zip(parts, batch)):
            return [{"text": output_text(part.strip()), "success": True, "error": None} for part in parts]
        logging.warning("批次分隔符数量或内容不正确，改为逐条翻译")
        results = []
        for original in batch:
            item_glossary = _glossary_suffix([original])
            try:
                for validation_attempt in range(3):
                    if validation_attempt:
                        masked, tokens = protect_tokens(original)
                        try:
                            text = restore_tokens(translate_text(masked, protected=True, extra_rule=item_glossary).strip(), tokens)
                        except ProtectedTokenError:
                            text = ''
                            continue
                    else:
                        text = translate_text(original, extra_rule=item_glossary).strip()
                    if valid_translation(original, text, language):
                        break
                else:
                    kind, reason = validation_kind(original, text, language)
                    results.append(failed(original, reason, kind))
                    continue
                results.append({"text": output_text(text), "success": True, "error": None})
            except ProviderAuthError:
                raise
            except Exception as error:
                logging.warning("逐条翻译失败，保留原文且不缓存 (%s)", type(error).__name__)
                results.append(request_failed(original, error))
        return results

    results = [None] * len(tran)
    completed = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=pool_size) as executor:
        futures = {executor.submit(translate_batch, tran[i:i + batch_size]): i
                   for i in range(0, len(tran), batch_size)}
        for future in concurrent.futures.as_completed(futures):
            start = futures[future]
            try:
                batch_results = future.result()
            except BaseException:
                # Do not keep sending batches after a job-ending error such as rejected credentials.
                executor.shutdown(wait=False, cancel_futures=True)
                raise
            results[start:start + len(batch_results)] = batch_results
            completed += len(batch_results)
            message = f"已处理 {al_cnt + completed}/{all_len}"
            print(message)
            if progress:
                progress(message)
    return results
