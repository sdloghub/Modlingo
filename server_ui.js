/* Personal server controls; loaded only in --server-mode. */
(() => {
  window.serverWorkshopLinks = true;
  document.querySelector('h1').textContent = 'ModLingo';
  const headerSub = document.querySelector('header .sub');
  if (headerSub) headerSub.textContent = '面向五款 Paradox 游戏的在线创意工坊汉化工作台：保留变量、颜色与格式标记，只在英文哈希仍然匹配时复用旧译文。';
  $('mode').className = '';
  $('mode').innerHTML = '<a href="#" id="tutorial_help" class="header-link">不会使用？查看教程</a>';
  $('tutorial_help').onclick = event => { event.preventDefault(); window.openWorkshopTutorial(); };
  $('open_tutorial').hidden = true;
  const workflow = document.querySelector('.workflow');
  if (workflow) workflow.hidden = true;
  $('scan').hidden = true;
  // Shared refresh code still updates this node in server mode.
  if ($('storage')) $('storage').hidden = true;
  if ($('config_location')) $('config_location').hidden = true;
  const settings = $('settings');
  settings.querySelector('summary').textContent = '本次翻译 API';
  let field = settings.querySelector('[for="storage_mode"]');
  while (field) {
    field.hidden = true;
    if (field === $('provider')) break;
    field = field.nextElementSibling;
  }
  $('libraries').hidden = true;
  $('libraries').previousElementSibling.hidden = true;
  $('api_key').previousElementSibling.textContent = 'API Key';
  const keyNote = document.createElement('div');
  keyNote.className = 'sub';
  keyNote.id = 'api_key_note';
  keyNote.textContent = '本站不保存 API Key，只在本次请求中使用。建议使用临时或限额的 Key。';
  $('api_key').after(keyNote);
  $('api_key').placeholder = window.t('settings.api_key_ph_empty', '填写密钥后读取模型或翻译');

  const configFields = ['api_format', 'base_url', 'model', 'batch_size', 'concurrency'];
  const readConfig = () => Object.fromEntries(configFields.map(name =>
    [name, $(name).type === 'number' ? Number($(name).value) : $(name).value.trim()]));
  const importButton = document.createElement('button');
  importButton.type = 'button';
  importButton.textContent = '导入配置';
  const configFile = document.createElement('input');
  configFile.type = 'file';
  configFile.accept = '.json,application/json';
  configFile.hidden = true;
  $('save').before(importButton, configFile);
  importButton.onclick = () => configFile.click();
  configFile.onchange = async () => {
    try {
      const file = configFile.files[0];
      if (!file) return;
      if (file.size > 65536) throw new Error('配置文件过大');
      const cfg = JSON.parse(await file.text());
      const format = cfg.api_format ?? 'openai';
      const url = new URL(cfg.base_url);
      if (!Object.hasOwn(providerDefaults, format) || url.protocol !== 'https:' ||
          url.username || url.password || url.search || url.hash ||
          typeof cfg.model !== 'string' || !cfg.model.trim() || cfg.model.length > 120 ||
          !Number.isInteger(cfg.batch_size) || cfg.batch_size < 1 || cfg.batch_size > 50 ||
          !Number.isInteger(cfg.concurrency) || cfg.concurrency < 1 || cfg.concurrency > 10) {
        throw new Error('配置文件包含无效的接口设置');
      }
      for (const name of configFields) $(name).value = name === 'api_format' ? format : cfg[name];
      $('api_key').value = '';
      $('available_models').replaceChildren();
      toast('已导入配置，请填写本次 API Key');
    } catch (error) { toast(error.message); }
    finally { configFile.value = ''; }
  };
  $('save').textContent = '导出配置';
  $('save').nextElementSibling.textContent = '配置文件不包含 API Key。';
  $('save').onclick = () => {
    const cfg = readConfig();
    try {
      const address = new URL(cfg.base_url);
      if (address.protocol !== 'https:' || address.username || address.password || address.search || address.hash) throw new Error();
    } catch {
      toast('请填写不含账号和查询参数的 HTTPS 接口地址');
      return;
    }
    const url = URL.createObjectURL(new Blob([JSON.stringify(cfg, null, 2)], {type:'application/json'}));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'translator-api.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const developerControls = document.createElement('div');
  developerControls.className = 'footer-tools';
  developerControls.innerHTML = '<button type="button" id="dev_login_btn" class="footer-link">开发者登录</button><label id="developer_switch" hidden><input type="checkbox" id="developer_enabled"> 开发者模式</label>';
  document.querySelector('main footer').append(developerControls);
  const loginDialog = document.createElement('dialog');
  loginDialog.innerHTML = '<form><h2>开发者登录</h2><label for="dev_user">用户名</label><input id="dev_user" autocomplete="username" required><label for="dev_password">密码</label><input id="dev_password" type="password" autocomplete="current-password" required><p id="dev_login_error" role="status"></p><div class="row"><button type="button" id="dev_login_cancel">取消</button><button type="submit">登录</button></div></form>';
  document.body.appendChild(loginDialog);
  $('dev_login_cancel').onclick = () => loginDialog.close();
  loginDialog.onclose = () => { $('dev_password').value = ''; };
  $('dev_login_btn').onclick = async () => {
    try {
      if (state?.dev_logged_in) {
        await api('dev-logout', {});
        selected = null;
        await refresh();
        renderMods();
        renderSelection();
      } else {
        $('dev_login_error').textContent = '';
        loginDialog.showModal();
        if (window.workshopRetranslate) window.workshopRetranslate(loginDialog);
      }
    } catch (error) { toast(error.message); }
  };
  loginDialog.querySelector('form').onsubmit = async event => {
    event.preventDefault();
    const submit = event.submitter;
    if (submit) submit.disabled = true;
    try {
      await api('dev-login', {username:$('dev_user').value, password:$('dev_password').value});
      loginDialog.close();
      await refresh();
    } catch (error) { $('dev_login_error').textContent = error.message; }
    finally {
      $('dev_password').value = '';
      if (submit) submit.disabled = false;
    }
  };
  $('developer_enabled').onchange = async event => {
    const toggle = event.target;
    toggle.disabled = true;
    try {
      await api('developer-mode', {enabled:toggle.checked});
      selected = null;
      await refresh();
      renderMods();
      renderSelection();
    } catch (error) { toggle.checked = !!state?.config.developer_mode; toast(error.message); }
    finally { toggle.disabled = false; }
  };
  if ($('memory_limit_note')) {
    $('memory_limit_note').textContent = '网页版已启用服务器内存上限保护（单次扫描上限 32 MB / 40,000 条，术语扫描上限 16 MB / 300 条）；也可点击「词云扫描 / 编辑术语表」使用内置浏览器端 JS/TS 引擎本地秒扫词云。';
  }
  window.startServerTranslation = async () => {
    const mod = state?.mods.find(m => m.id === selected);
    if (!mod) return;
    const useAI = $('use_ai').checked;
    const wf = $('workflow_mode')?.value || 'fast';
    const ex = $('glossary_extract_mode')?.value || 'short_keys';
    const ap = $('glossary_approval_mode')?.value || 'manual';
    const settings = useAI ? {...readConfig(), api_key:$('api_key').value.trim()} : {};
    if (useAI && !settings.api_key && (mod.counts?.untranslated > 0 || (wf === 'glossary' && (ex === 'ai_extract' || ap === 'ai_approve')))) {
      toast('请先在「本次翻译 API」填写自己的 API Key。'); return;
    }
    const modeLabel = wf === 'glossary' ? `术语表模式（提取：${ex}，审批：${ap}${ex==='ai_extract'||ap==='ai_approve'?' · 注意：可能会花较多 Token':''}）` : '快速模式（无术语表，节省消耗）';
    if (!await ask(useAI ? `翻译「${mod.title}」？\n模式：${modeLabel}\n英文文本将发往 ${settings.base_url}，模型为 ${settings.model}，可能产生费用。密钥不保存；译文只在你的工作区内处理，完成后由你选择是否共享。` : `仅导入缓存和本机已有中文到「${mod.title}」？不调用任何 API，缺失条目保留英文。`, '确认翻译')) return;
    try {
      await api('translate', {id:selected, api:settings, use_ai:useAI, workflow_mode:wf, extract_mode:ex, approval_mode:ap});
      $('api_key').value = '';
      settings.api_key = '';
      await refresh();
    } catch (error) { settings.api_key = ''; toast(error.message); }
  };
  const sharing = document.createElement('section');
  sharing.innerHTML = '<h3>共享翻译</h3><p class="sub">共享由你自愿选择。不共享的译文仅在当前访客工作区使用；允许共享不代表允许发布创意工坊。</p><button type="button" id="share_translation" disabled>将本次翻译共享到服务器</button><div id="shared_translations"></div>';
  $('actions').appendChild(sharing);
  const shareDialog = document.createElement('dialog');
  shareDialog.setAttribute('aria-label', '自愿共享翻译');
  shareDialog.style.maxWidth = '440px';
  shareDialog.innerHTML = `<h2>是否共享这份翻译？</h2><p>共享后，其他访客可以复用译文，并看到你的署名和翻译模型。不共享也可正常下载自己的补丁。</p><div id="share_fields" hidden><label for="share_author">翻译者名称（可留空）</label><input id="share_author" maxlength="80" placeholder="留空显示匿名"><p id="share_model" class="sub"></p><label><input type="checkbox" id="share_publish">允许网站开发者使用这份译文发布到创意工坊，并保留翻译者署名和模型</label><p class="sub">此项默认不勾选；仅共享到本站不需要授权创意工坊发布。</p></div><p id="share_error" role="status"></p><div class="row"><button id="share_cancel">暂不共享</button><button id="share_accept" class="primary">愿意共享</button></div>`;
  document.body.appendChild(shareDialog);
  const offered = new Set();
  let sharingId = null, sharingJob = null, consentStep = false;
  function offer(id, job) {
    if (shareDialog.open) return;
    sharingId = id; sharingJob = job; consentStep = false;
    $('share_fields').hidden = true; $('share_author').value = ''; $('share_publish').checked = false;
    $('share_error').textContent = ''; $('share_accept').textContent = '愿意共享';
    $('share_model').textContent = '翻译模型：' + (job.result.model || '未知模型');
    shareDialog.showModal();
    if (window.workshopRetranslate) window.workshopRetranslate(shareDialog);
  }
  $('share_cancel').onclick = () => shareDialog.close();
  $('share_accept').onclick = async () => {
    if (!consentStep) { consentStep = true; $('share_fields').hidden = false; $('share_accept').textContent = '确认共享'; return; }
    $('share_accept').disabled = true;
    try {
      await api('share-translation', {id:sharingId, author:$('share_author').value, publish_allowed:$('share_publish').checked});
      shareDialog.close(); toast('已共享，并保存署名、模型和发布许可。'); await refresh();
    } catch (error) { $('share_error').textContent = error.message; }
    finally { $('share_accept').disabled = false; }
  };
  $('share_translation').onclick = () => {
    const job = state.jobs?.[selected];
    if (job?.kind === 'translate' && job.result && !job.error && !job.running) offer(selected, job);
  };
  const terminalPanel = document.createElement('section');
  terminalPanel.className = 'card wide';
  terminalPanel.hidden = true;
  terminalPanel.innerHTML = `<h2>开发者 · 服务器终端</h2><p class="sub"><span>服务器 IP</span>：<span id="terminal_ip">—</span> · <span>服务器地区</span>：<span id="terminal_region">—</span></p><p class="sub">使用当前开发者登录连接服务器，以网站服务用户执行命令；每次连接最长 15 分钟。支持命令行输入及 Ctrl+C，不支持全屏编辑器。</p><div class="row"><button id="terminal_connect" type="button">连接终端</button><button id="terminal_disconnect" type="button" disabled>断开连接</button><button id="terminal_interrupt" type="button" disabled>中断命令</button><span id="terminal_status" role="status">未连接</span></div><pre id="terminal_output" tabindex="0" aria-label="Server terminal output" style="white-space:pre-wrap;overflow-wrap:anywhere;background:#17191d;color:#e6e6e6;padding:16px;min-height:180px;max-height:480px;overflow:auto;font:13px/1.6 monospace"></pre><form id="terminal_form"><label for="terminal_input">终端输入</label><div class="row"><input id="terminal_input" class="grow" autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="8191" placeholder="输入命令后按 Enter" disabled><button id="terminal_send" type="submit" disabled>发送</button></div></form>`;
  document.querySelector('main footer').before(terminalPanel);
  let terminalPolling = false;
  function renderTerminal(result) {
    const connected = !!result.connected;
    $('terminal_status').textContent = connected ? '已连接' : '未连接';
    $('terminal_connect').disabled = connected;
    for (const id of ['terminal_disconnect', 'terminal_interrupt', 'terminal_input', 'terminal_send']) $(id).disabled = !connected;
    if ('ip' in result) $('terminal_ip').textContent = result.ip;
    if ('region' in result) $('terminal_region').textContent = result.region;
    if ('output' in result) {
      const output = $('terminal_output');
      const bottom = output.scrollHeight - output.scrollTop - output.clientHeight < 40;
      // Render untrusted command output only as text. Strip terminal control sequences.
      output.textContent = result.output.replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, '').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/\r/g, '');
      if (bottom) output.scrollTop = output.scrollHeight;
    }
  }
  async function terminalAction(action, body = {}) {
    try {
      const result = await api('terminal-' + action, body);
      if (state?.config.developer_mode) renderTerminal(result);
    } catch (error) { $('terminal_status').textContent = error.message; }
  }
  $('terminal_connect').onclick = async () => { await terminalAction('connect'); $('terminal_input').focus(); };
  $('terminal_disconnect').onclick = () => terminalAction('disconnect');
  $('terminal_interrupt').onclick = () => terminalAction('input', {input:'\x03'});
  $('terminal_form').onsubmit = async event => {
    event.preventDefault();
    const input = $('terminal_input').value;
    $('terminal_input').value = '';
    await terminalAction('input', {input:input + '\n'});
  };
  $('terminal_input').onkeydown = event => {
    if (event.ctrlKey && event.key.toLowerCase() === 'c') { event.preventDefault(); terminalAction('input', {input:'\x03'}); }
  };
  async function terminalUpdate() {
    if (!state?.config.developer_mode || terminalPanel.hidden || terminalPolling || document.hidden) return;
    terminalPolling = true;
    try { await terminalAction('status'); } finally { terminalPolling = false; }
  }
  setInterval(terminalUpdate, 1000);

  window.syncServerUI = () => {
    if (!state) return;
    const developer = !!state.config.developer_mode;
    $('developer_switch').hidden = !state.dev_logged_in;
    $('developer_enabled').checked = developer;
    $('developer_exports').hidden = true;
    $('open_upload_mod').hidden = !developer;
    if (!developer && $('upload_mod_dialog').open) $('upload_mod_dialog').close();
    const currentMod = state.mods.find(mod => mod.id === selected);
    $('mod_access_control').hidden = !developer || !currentMod;
    $('mod_guest_access').checked = currentMod?.guest_allowed !== false;
    const terminalWasHidden = terminalPanel.hidden;
    terminalPanel.hidden = !developer;
    if (developer && terminalWasHidden) terminalUpdate();
    if (!developer) {
      renderTerminal({connected:false, output:'', ip:'—', region:'—'});
    }
    $('dev_login_btn').textContent = state.dev_logged_in ? '开发者已登录 · 退出' : '开发者登录';
    const job = state.jobs?.[selected];
    $('share_translation').disabled = !job || job.running || job.kind !== 'translate' || !!job.error || !job.result;
    const key = selected + ':' + job?.result?.version_id;
    if (job?.kind === 'translate' && !job.running && !job.error && job.result && !offered.has(key)) {
      offered.add(key); if (!document.querySelector('dialog[open]')) offer(selected, job);
    }
    const records = (state.shared_translations || []).filter(record => record.mod_id === selected);
    $('shared_translations').innerHTML = records.length ? records.map(record => `<p><strong>翻译者：${escapeText(record.author)}</strong> · 模型：${escapeText(record.model)}<br><span class="sub">创意工坊发布许可：${record.publish_allowed ? '已授权，须保留署名和模型' : '未授权'}</span><br><button type="button" data-shared-id="${record.id}">复用此翻译</button></p>`).join('') : '<p class="sub">此 Mod 暂无自愿共享的翻译。</p>';
    document.querySelectorAll('[data-shared-id]').forEach(button => {
      button.disabled = modBusy(selected);
      button.onclick = async () => {
        try { const result = await api('use-shared', {id:selected, share_id:Number(button.dataset.sharedId)}); await refresh(); toast(`已导入 ${result.author}（${result.model}）的匹配译文，可生成汉化补丁；原文变化的条目需重新翻译。`); }
        catch (error) { toast(error.message); }
      };
    });
  };
  $('scan').parentElement.querySelector('h2').textContent = '服务器 Mod 库';
  document.querySelector('.library-note').textContent = '粘贴创意工坊链接查询；已有 Mod 直接使用，未下载的 Mod 可请求匿名下载。仅保留本地化、描述和封面。';
  $('search').placeholder = '粘贴 Steam 创意工坊 Mod 链接';
  $('search').setAttribute('aria-label', 'Steam 创意工坊链接');
  $('search').oninput = null;
  const lookupRow = document.createElement('div');
  lookupRow.className = 'lookup-field';
  const lookupButton = document.createElement('button');
  lookupButton.textContent = '查询 Mod';
  lookupButton.type = 'button';
  lookupButton.className = 'primary';
  const downloadButton = document.createElement('button');
  downloadButton.type = 'button';
  downloadButton.className = 'scan-action';
  downloadButton.textContent = '请求下载';
  downloadButton.hidden = true;
  $('search').before(lookupRow);
  lookupRow.append($('search'), lookupButton, downloadButton);
  const linkStatus = document.createElement('p');
  linkStatus.className = 'sub link-status';
  linkStatus.setAttribute('role', 'status');
  const setLinkStatus = (message, kind = '') => {
    linkStatus.textContent = message;
    if (kind) linkStatus.dataset.state = kind; else delete linkStatus.dataset.state;
  };
  lookupRow.after(linkStatus);
  let checkedLink = '', pending = false;
  async function choose(id) {
    selected = id;
    await refresh();
    activeGame = state.mods.find(m => m.id === id)?.game || activeGame;
    renderMods(); renderSelection();
  }
  $('search').oninput = () => { downloadButton.hidden = true; checkedLink = ''; };
  lookupButton.onclick = async () => {
    if (pending) return;
    lookupButton.disabled = true;
    downloadButton.hidden = true;
    const link = $('search').value.trim();
    if (!link) { setLinkStatus('请先粘贴 Steam 创意工坊 Mod 链接。', 'error'); lookupButton.disabled = false; $('search').focus(); return; }
    setLinkStatus('正在查询 Steam…', 'busy');
    try {
      const item = await api('workshop-lookup', {link});
      if ($('search').value.trim() !== link) { setLinkStatus('链接已改变，请重新查询。'); return; }
      checkedLink = link;
      setLinkStatus(item.title + (item.downloaded ? ' · 已在服务器，已选中。' : ' · 尚未下载，可请求下载。'));
      downloadButton.hidden = item.downloaded;
      if (item.downloaded) await choose(item.id);
    } catch (e) { setLinkStatus(e.message, 'error'); }
    finally { lookupButton.disabled = false; }
  };
  $('search').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); lookupButton.click(); } };
  downloadButton.onclick = async () => {
    if (pending || !checkedLink) return;
    pending = true; downloadButton.disabled = true; lookupButton.disabled = true;
    setLinkStatus('正在下载，完成后自动清理其他文件；请稍候…', 'busy');
    try {
      const result = await api('workshop-download', {link: checkedLink});
      if (result.job_id) {
        while (true) {
          await new Promise(resolve => setTimeout(resolve, 2000));
          const current = await api('state');
          const job = current.jobs?.__global__;
          if (!job || job.id !== result.job_id) throw Error('下载任务状态已改变，请重新查询链接。');
          setLinkStatus(job.messages?.at(-1) || '正在连接 Steam 并下载…', 'busy');
          if (!job.running) { if (job.error) throw Error(job.error); break; }
        }
      }
      await choose(result.id);
      downloadButton.hidden = true;
      setLinkStatus('Mod 已就绪。点击「扫描此 Mod」，配置自己的 API 后开始翻译。');
    } catch (e) { setLinkStatus(e.message, 'error'); }
    finally { pending = false; downloadButton.disabled = false; lookupButton.disabled = false; }
  };

  const triggerBtn = document.createElement('button');
  triggerBtn.id = 'open_upload_mod';
  triggerBtn.hidden = true;
  triggerBtn.type = 'button';
  triggerBtn.className = 'upload-trigger-btn';
  triggerBtn.textContent = '上传 Mod';
  $('scan').before(triggerBtn);

  const accessControl = document.createElement('label');
  accessControl.id = 'mod_access_control';
  accessControl.hidden = true;
  accessControl.innerHTML = '<input type="checkbox" id="mod_guest_access"> 向访客开放此 Mod（默认开放）';
  $('actions').appendChild(accessControl);
  $('mod_guest_access').onchange = async () => {
    $('mod_guest_access').disabled = true;
    try {
      await api('mod-access', {id:selected, guest_allowed:$('mod_guest_access').checked});
      await refresh();
    } catch (error) { toast(error.message); await refresh(); }
    finally { $('mod_guest_access').disabled = false; }
  };

  const dialog = document.createElement('dialog');
  dialog.id = 'upload_mod_dialog';
  dialog.setAttribute('aria-labelledby', 'upload_mod_title');
  dialog.innerHTML = `
    <div class="row"><h2 id="upload_mod_title" class="grow" style="margin:0">上传原 Mod</h2><button id="close_upload_mod" type="button">关闭</button></div>
    <p class="sub" style="margin:10px 0 14px">选择包含 localisation / localization 目录的 ZIP（最大 32 MB，解压后最大 128 MB）。只修改服务器副本，完成后下载汉化补丁。相同工坊 ID 的已有 Mod 不会被覆盖。</p>
    <label for="upload_game">游戏</label>
    <select id="upload_game">
      <option value="281990">群星</option>
      <option value="394360">钢铁雄心4</option>
      <option value="236850">欧陆风云4</option>
      <option value="1158310">十字军之王3</option>
      <option value="529340">维多利亚3</option>
    </select>
    <label for="upload_uid">原 Mod 工坊 ID（工坊链接中 id= 后的数字）</label>
    <input id="upload_uid" inputmode="numeric" placeholder="例如 3393552523">
    <label for="upload_zip">Mod ZIP 文件</label>
    <input id="upload_zip" type="file" accept=".zip">
    <p id="upload_status" class="sub" role="status" style="margin:10px 0 0"></p>
    <div class="row" style="margin-top:16px;justify-content:flex-end">
      <button id="cancel_upload_mod" type="button">取消</button>
      <button id="upload_mod" type="button" class="primary">确认上传</button>
    </div>`;
  document.body.appendChild(dialog);

  triggerBtn.onclick = () => {
    $('upload_status').textContent = '';
    dialog.showModal();
    if (window.workshopRetranslate) window.workshopRetranslate(dialog);
  };
  $('close_upload_mod').onclick = () => dialog.close();
  $('cancel_upload_mod').onclick = () => dialog.close();

  // Bundle only supported translations; preserve relative paths for hash matching.
  async function folderImportArchive(files) {
    const selectedFiles = Array.from(files).filter(file => /\.(yml|yaml|json)$/i.test(file.name));
    if (!selectedFiles.length) throw Error('文件夹中没有可导入的 .yml、.yaml 或 .json 文件');
    if (selectedFiles.length > 5000) throw Error('文件夹最多包含 5000 个译文文件');
    const limit = 32 * 1024 * 1024;
    if (selectedFiles.reduce((size, file) => size + file.size, 0) > limit) throw Error('译文文件总大小不能超过 32 MB');
    const encoder = new TextEncoder(), parts = [], central = [];
    const table = Array.from({length: 256}, (_, value) => {
      for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
      return value >>> 0;
    });
    let offset = 0, centralSize = 0;
    for (const file of selectedFiles) {
      const path = file.webkitRelativePath || file.name;
      if (path.startsWith('/') || path.includes('\\') || path.split('/').some(part => !part || part === '..' || part === '.')) throw Error('文件夹包含无效路径');
      const name = encoder.encode(path);
      if (name.length > 65535) throw Error('文件路径过长');
      const data = new Uint8Array(await file.arrayBuffer());
      let crc = 0xffffffff;
      for (const byte of data) crc = (crc >>> 8) ^ table[(crc ^ byte) & 255];
      crc = (crc ^ 0xffffffff) >>> 0;
      const local = new Uint8Array(30 + name.length), header = new DataView(local.buffer);
      header.setUint32(0, 0x04034b50, true);
      header.setUint16(4, 20, true); header.setUint16(6, 0x0800, true);
      header.setUint32(14, crc, true);
      header.setUint32(18, data.length, true); header.setUint32(22, data.length, true);
      header.setUint16(26, name.length, true); local.set(name, 30);
      const record = new Uint8Array(46 + name.length), directory = new DataView(record.buffer);
      directory.setUint32(0, 0x02014b50, true);
      directory.setUint16(4, 20, true); directory.setUint16(6, 20, true); directory.setUint16(8, 0x0800, true);
      directory.setUint32(16, crc, true);
      directory.setUint32(20, data.length, true); directory.setUint32(24, data.length, true);
      directory.setUint16(28, name.length, true); directory.setUint32(42, offset, true);
      record.set(name, 46);
      parts.push(local, data); central.push(record);
      offset += local.length + data.length; centralSize += record.length;
      if (offset + centralSize + 22 > limit) throw Error('打包后的译文超过 32 MB，请选择较小的文件夹');
    }
    const end = new Uint8Array(22), footer = new DataView(end.buffer);
    footer.setUint32(0, 0x06054b50, true);
    footer.setUint16(8, selectedFiles.length, true); footer.setUint16(10, selectedFiles.length, true);
    footer.setUint32(12, centralSize, true); footer.setUint32(16, offset, true);
    return {blob: new Blob([...parts, ...central, end], {type: 'application/zip'}), count: selectedFiles.length};
  }

  // 网页版浏览器文件导入对话框
  const importDialog = document.createElement('dialog');
  importDialog.id = 'upload_import_dialog';
  importDialog.setAttribute('aria-labelledby', 'upload_import_title');
  importDialog.innerHTML = `
    <div class="row"><h2 id="upload_import_title" class="grow" style="margin:0">导入译文 / 缓存</h2><button id="close_upload_import" type="button">关闭</button></div>
    <p class="sub" style="margin:10px 0 14px">选择当前目标语言的本地化文件 (.yml / .yaml)、哈希缓存 (.json) 或此前导出的 ZIP 包（最大 32 MB）。也可选择整个文件夹，将自动包含子文件夹中的译文和缓存；其他类型文件不会上传。</p>
    <label for="upload_import_file">选择本地文件</label>
    <input id="upload_import_file" type="file" accept=".yml,.yaml,.json,.zip">
    <label for="upload_import_folder" style="margin-top:12px">或选择本地文件夹（包含子文件夹）</label>
    <input id="upload_import_folder" type="file" webkitdirectory multiple>
    <div id="saved_import_controls" hidden style="margin-top:12px">
      <p class="sub">开发者上传的文件默认保存；当前 Mod 不匹配也会保留，可切换原 Mod 后再次导入。</p>
      <label for="saved_import_select">或使用已保存的译文</label>
      <select id="saved_import_select"><option value="">选择已保存文件</option></select>
    </div>
    <label for="upload_import_provider" style="margin-top:12px">导入者名称（可留空自动命名）</label>
    <input id="upload_import_provider" maxlength="80" placeholder="例如：某汉化组、个人译者（留空将自动命名）">
    <div class="cache-options" style="margin-top:12px;padding:10px 12px">
      <div class="sub" style="margin-bottom:6px">本程序导出的压缩包（含 .cache.json）会自动直接提取包内中英术语表（优先 &lt;5 个单词的短键值）。</div>
      <label><input type="checkbox" id="upload_import_extract_glossary_ai"> 若导入纯 .yml 文件，使用 AI 自动提取中文重复出现内容做术语表（备注：可能会消耗较多 Token）</label>
    </div>
    <p id="upload_import_status" class="sub" role="status" style="margin:10px 0 0"></p>
    <div class="row" style="margin-top:16px;justify-content:flex-end">
      <button id="cancel_upload_import" type="button">取消</button>
      <button id="confirm_upload_import" type="button" class="primary">确认导入</button>
    </div>`;
  document.body.appendChild(importDialog);

  $('close_upload_import').onclick = () => importDialog.close();
  $('cancel_upload_import').onclick = () => importDialog.close();

  $('upload_import_file').onchange = () => { $('upload_import_folder').value = ''; $('saved_import_select').value = ''; };
  $('upload_import_folder').onchange = () => { $('upload_import_file').value = ''; $('saved_import_select').value = ''; };
  $('saved_import_select').onchange = () => { $('upload_import_file').value = ''; $('upload_import_folder').value = ''; };
  let importTarget = null;
  // 网页版拦截原导入按钮：调用浏览器文件选择
  $('import_btn').onclick = () => {
    if (!selected) { toast('请先在左侧选择一个 Mod'); return; }
    importTarget = selected;
    $('saved_import_controls').hidden = !state.config.developer_mode;
    $('saved_import_select').innerHTML = '<option value="">选择已保存文件</option>' + (state.saved_imports || []).map(upload => `<option value="${escapeText(upload.id)}">${escapeText(upload.filename)} · ${escapeText(upload.created_at)}</option>`).join('');
    $('upload_import_status').textContent = '';
    $('upload_import_file').value = '';
    $('upload_import_folder').value = '';
    importDialog.showModal();
    if (window.workshopRetranslate) window.workshopRetranslate(importDialog);
  };

  $('confirm_upload_import').onclick = async () => {
    if (!selected) { toast('请先在左侧选择一个 Mod'); return; }
    const file = $('upload_import_file').files[0];
    const folderFiles = Array.from($('upload_import_folder').files);
    const savedId = state.config.developer_mode ? $('saved_import_select').value : '';
    if (!file && !folderFiles.length && !savedId) { $('upload_import_status').textContent = '请选择要导入的文件或文件夹'; return; }
    if (file && file.size > 32 * 1024 * 1024) { $('upload_import_status').textContent = '文件最大为 32 MB'; return; }
    $('confirm_upload_import').disabled = true;
    $('upload_import_status').textContent = '正在上传文件并解析条目，请稍候…';
    let savedName = '';
    try {
      let body = file, filename = file?.name;
      if (folderFiles.length) {
        $('upload_import_status').textContent = '正在整理文件夹中的译文…';
        const archive = await folderImportArchive(folderFiles);
        body = archive.blob; filename = (folderFiles[0].webkitRelativePath.split('/')[0] || 'folder-translations') + '.zip';
        $('upload_import_status').textContent = `正在上传 ${archive.count} 个译文 / 缓存文件…`;
      }
      const extractGlossaryAi = Boolean($('upload_import_extract_glossary_ai')?.checked);
      const query = new URLSearchParams({
        id: importTarget,
        provider: $('upload_import_provider').value.trim(),
        filename,
        extract_glossary_ai: extractGlossaryAi ? '1' : '0'
      });
      let result;
      if (savedId) {
        result = await api('import-saved', {id: importTarget, upload_id: savedId, extract_glossary_ai: extractGlossaryAi});
      } else {
        const response = await fetch('/api/upload-import?' + query, {
          method: 'POST',
          headers: {'X-App-Token': token, 'Content-Type': 'application/octet-stream'},
          body
        });
        result = await response.json();
        if (!response.ok) throw Error(result.error || '导入失败');
      }
      savedName = result.saved_upload?.filename || '';
      while (true) {
        const current = await api('state');
        const job = current.jobs?.[importTarget];
        if (!job || job.id !== result.job_id) throw Error('导入任务状态已改变，请检查任务记录。');
        if (!job.running) {
          if (job.error) throw Error(job.error);
          if (!job.result.version_id) throw Error(job.result.warning || '未找到匹配译文，未生成缓存版本');
          toast(`${savedName ? '上传文件已保留；' : ''}已保存缓存版本 #${job.result.version_id}：新增 ${job.result.imported} 条，当前可用 ${job.result.cached} 条，跳过 ${job.result.rejected} 条。`);
          break;
        }
        $('upload_import_status').textContent = '正在比对原文并导入译文…';
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
      importDialog.close();
      await refresh();
    } catch (error) {
      $('upload_import_status').textContent = (savedName ? `文件「${savedName}」已保存，可切换原 Mod 后再次导入。` : '') + error.message;
      await refresh();
    } finally {
      $('confirm_upload_import').disabled = false;
    }
  };

  for (const id of ['open', 'open_aggregate', 'open_mod_export']) $(id).hidden = true;
  $('pick_file').hidden = true;
  $('pick_folder').hidden = true;
  $('import_path').placeholder = '服务器上的译文 / 缓存文件路径';
  $('upload_mod').onclick = async () => {
    const file = $('upload_zip').files[0];
    if (!file || !/^[1-9][0-9]{0,19}$/.test($('upload_uid').value.trim())) {
      $('upload_status').textContent = '请选择 ZIP 并填写正确的工坊 ID'; return;
    }
    if (file.size > 32 * 1024 * 1024) { $('upload_status').textContent = 'ZIP 最大为 32 MB'; return; }
    $('upload_mod').disabled = true;
    $('upload_status').textContent = '正在上传和检查文件，请稍候…';
    try {
      const query = new URLSearchParams({appid: $('upload_game').value, uid: $('upload_uid').value.trim()});
      const response = await fetch('/api/upload-mod?' + query, {
        method: 'POST', headers: {'X-App-Token': token, 'Content-Type': 'application/zip'}, body: file
      });
      const result = await response.json();
      if (!response.ok) throw Error(result.error || '上传失败');
      selected = result.id;
      await refresh();
      activeGame = state.mods.find(m => m.id === selected)?.game || activeGame;
      renderMods(); renderSelection();
      $('upload_status').textContent = '上传成功。点击「扫描此 Mod」，然后配置 API 并开始翻译。';
      dialog.close();
      toast('Mod 上传成功！请点击「扫描此 Mod」后开始翻译。');
    } catch (error) { $('upload_status').textContent = error.message; }
    finally { $('upload_mod').disabled = false; }
  };
})();
