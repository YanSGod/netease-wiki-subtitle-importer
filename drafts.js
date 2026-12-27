// 独立于 AI 和站内表单。仅保存这两栏纯文本，恢复仍交给编辑器的预览与写入检查。
function createDrafts({ host, songId, read, preview, say }) {
  const id = String(songId);
  const key = 'ncm-wiki:drafts:v2:' + id;
  const songKey = /^ncm-wiki:drafts:v2:\d+$/;
  const option = 'ncm-wiki:drafts:v2:auto';
  const maxVersions = 5;
  const listeners = new AbortController();
  const { signal } = listeners;
  let versions = [], snapshot = null, pending = null, timer, inputTimer, compared = null;
  let damaged = false, savingFailed = false;

  function add(parent, tag, text, className = '') {
    const el = document.createElement(tag);
    el.className = className;
    el.textContent = text;
    parent.append(el);
    return el;
  }
  function action(parent, name, text, callback) {
    const button = add(parent, 'button', text);
    button.type = 'button';
    button.dataset.draft = name;
    button.addEventListener('click', async () => {
      try { await callback(); }
      catch (e) { report(e.message || '本次操作未完成，请重新打开草稿。', 'error'); }
    }, { signal });
    return button;
  }

  const panel = add(host, 'div', '', 'ncm-drafts');
  add(panel, 'style', `
    .ncm-drafts{display:grid;gap:9px;font-variant-numeric:tabular-nums;min-width:0}
    .ncm-drafts .lineup{display:flex;align-items:center;flex-wrap:wrap;gap:6px 10px;min-width:0}
    .ncm-drafts label{display:inline-flex;align-items:center;gap:5px;cursor:pointer}
    .ncm-drafts input{margin:0;accent-color:var(--red,#cc2935)}
    .ncm-drafts small,.ncm-drafts [role=status]{color:var(--muted,#646b78);font-size:12px}
    .ncm-drafts [role=status][data-alert=true]{color:var(--red,#b4202e)}
    .ncm-drafts select{flex:1;min-width:min(100%,235px);font-size:12px}
    .ncm-drafts .history{padding:9px 0;border-block:1px solid var(--edge,#e3e5ea)}
    .ncm-drafts .manage{margin-left:auto;display:flex;flex-wrap:wrap;gap:10px}
    .ncm-drafts .manage button{font-size:12px;min-height:26px;background:none;border:0;padding:2px}
    .ncm-drafts .manage button:enabled:hover{color:var(--red,#b4202e);text-decoration:underline}
    .ncm-drafts .diff{max-height:225px;overflow:auto;border:1px solid var(--edge,#e3e5ea);border-radius:7px;font-size:12px}
    .ncm-drafts .diff>div{padding:5px 9px;display:grid;grid-template-columns:58px minmax(0,1fr) minmax(0,1fr);gap:8px;white-space:pre-wrap;overflow-wrap:anywhere}
    .ncm-drafts .diff>div:nth-child(odd){background:rgba(126,130,140,.075)}
    .ncm-drafts .diff>div:first-child{font-weight:600}
    .ncm-drafts .diff>div>span:last-child{border-left:2px solid var(--red,#cc2935);padding-left:8px}
    @media(prefers-color-scheme:dark){.ncm-drafts .diff>div:nth-child(odd){background:rgba(135,140,154,.14)}}
  `);
  const top = add(panel, 'div', '', 'lineup');
  action(top, 'save', '保存当前稿', () => save(current(), false)).className = 'primary';
  const label = add(top, 'label', '');
  const auto = add(label, 'input', '');
  auto.type = 'checkbox';
  label.append('自动保存');
  const status = add(top, 'span', '');
  status.setAttribute('role', 'status');
  const history = add(panel, 'div', '', 'lineup history');
  const chooser = add(history, 'select', '');
  chooser.setAttribute('aria-label', '本曲草稿版本');
  chooser.addEventListener('change', hideDiff, { signal });
  const compare = action(history, 'compare', '对比当前稿', showDiff);
  action(history, 'preview', '预览恢复', () => {
    const item = selected();
    if (item) return preview([...item.text]);
  });
  const diff = add(panel, 'div', '', 'diff');
  diff.hidden = true;
  diff.tabIndex = 0;
  diff.setAttribute('role', 'region');
  diff.setAttribute('aria-label', '当前稿与草稿按行对比');
  const footer = add(panel, 'div', '', 'lineup');
  const stats = add(footer, 'small', '');
  const manage = add(footer, 'div', '', 'manage');
  const remove = action(manage, 'remove', '删除所选版本', () => erase('one'));
  const clear = action(manage, 'clear', '清空本曲', () => erase('song'));
  action(manage, 'clearAll', '清空所有歌曲草稿', () => erase('all'));
  add(panel, 'small', '开启后，所有歌曲在编辑停顿时自动保存。每曲保留最近 5 版，1 分钟内的连续自动保存合为一版。原文和译文以明文存于本浏览器的网易云站点，本站脚本及同一浏览器配置下的其他账号可读取。关闭不会删除旧稿，清除站点数据会丢失草稿。');

  const same = (a, b) => a && b && a[0] === b[0] && a[1] === b[1];
  const valid = pair => Array.isArray(pair) && pair.length === 2 && pair.every(s => typeof s === 'string');
  const lines = s => s ? s.split('\n').length : 0;
  const time = ms => new Date(ms).toLocaleString('zh-CN', { hour12: false });
  function current() {
    const pair = read(); // 由调用方先检查页面、曲目及编辑器身份。
    if (!valid(pair) || !songKey.test(key)) throw new Error('编辑器尚未就绪，请稍后再试。');
    return [...pair];
  }
  function report(text, level = '') {
    status.textContent = text;
    status.dataset.alert = String(!!level);
    if (level && !signal.aborted) say(text, level);
  }
  function hideDiff() {
    compared = null;
    diff.hidden = true;
    diff.replaceChildren();
    compare.textContent = '对比当前稿';
    compare.setAttribute('aria-expanded', 'false');
  }
  function render() {
    hideDiff();
    chooser.replaceChildren();
    for (const v of versions) {
      add(chooser, 'option', time(v.at) + (v.auto ? ' · 自动' : ' · 手动') +
        ' · 原文 ' + lines(v.text[0]) + ' 行 / 译文 ' + lines(v.text[1]) + ' 行');
    }
    history.hidden = remove.hidden = !versions.length;
    clear.hidden = !damaged && !versions.length;
    stats.textContent = '歌曲 ' + id + ' · ' + (damaged ? '草稿无法读取' : versions.length + ' 个版本');
  }
  function reload() {
    versions = [];
    damaged = false;
    try {
      if (!songKey.test(key)) throw new Error();
      auto.checked = localStorage.getItem(option) === '1';
      snapshot = localStorage.getItem(key);
      const items = snapshot === null ? [] : JSON.parse(snapshot);
      if (!Array.isArray(items) || items.length > maxVersions || !items.every(v => v &&
        Number.isSafeInteger(v.at) && v.at >= 0 && v.at <= 8640000000000000 &&
        typeof v.auto === 'boolean' && valid(v.text))) throw new Error();
      versions = items;
      report(versions.length ? '已保存至本机' : '本曲暂无草稿');
    } catch {
      damaged = true;
      status.textContent = '本地存储不可用或记录异常，未覆盖已有草稿。';
      status.dataset.alert = 'true';
    }
    render();
  }
  function selected() {
    current();
    if (snapshot !== localStorage.getItem(key)) {
      reload();
      report('其他页面已更新草稿，请重新选择版本。', 'warn');
      return null;
    }
    return versions[chooser.selectedIndex];
  }
  function showDiff() {
    if (compared) return hideDiff();
    const item = selected();
    if (!item) return;
    compared = current();
    const row = (...cells) => {
      const line = add(diff, 'div', '');
      for (const s of cells) add(line, 'span', s);
    };
    row('行号', '当前稿', '所选草稿');
    let count = 0;
    for (let col = 0; col < 2; col++) {
      const a = compared[col].split('\n'), b = item.text[col].split('\n');
      for (let i = 0; i < Math.max(a.length, b.length); i++) {
        if (a[i] === b[i] || ++count > 40) continue;
        row((col ? '译 ' : '原 ') + (i + 1), a[i] || '（空）', b[i] || '（空）');
      }
    }
    if (!count) { hideDiff(); report('所选草稿与当前内容一致。'); return; }
    diff.hidden = false;
    compare.textContent = '收起对比';
    compare.setAttribute('aria-expanded', 'true');
    report('按行号对比有 ' + count + ' 处不同' + (count > 40 ? '，显示前 40 处。' : '。'));
  }
  function cancel() {
    clearTimeout(timer);
    clearTimeout(inputTimer);
    pending = null;
  }
  function save(text, automatic) {
    cancel();
    if (!text.some(s => s.trim())) return report('当前两栏均为空，已保留原有草稿。');
    try {
      if (automatic && localStorage.getItem(option) !== '1') return;
      if (snapshot !== localStorage.getItem(key) || damaged) {
        reload();
        if (damaged) throw new Error();
        return report('其他页面已更新草稿。请检查当前稿后重新保存。', 'warn');
      }
      const last = versions[0], at = Date.now();
      const duplicate = same(text, last?.text);
      if (duplicate && (automatic || !last.auto)) return report('与最新草稿一致，无需重复保存。');
      const merge = duplicate || (automatic && last?.auto && at >= last.at && at - last.at < 60000);
      const next = [{ at, text, auto: automatic }, ...versions.slice(merge ? 1 : 0)].slice(0, maxVersions);
      const raw = JSON.stringify(next);
      // 单次替换本曲全部版本，配额不足时原记录不变，不自动清理其他歌曲。
      localStorage.setItem(key, raw);
      snapshot = raw;
      versions = next;
      savingFailed = false;
      render();
      report((automatic ? '已自动保存' : '已保存') + ' · ' + time(at));
    } catch (e) {
      savingFailed = true;
      report(e.name === 'QuotaExceededError'
        ? '本地空间不足，未保存。请先导出歌词，清理旧稿后手动保存。'
        : '无法保存草稿，请检查站点存储权限或导出歌词。', 'error');
    }
  }
  function erase(scope) {
    current();
    if (scope === 'one' && !selected()) return;
    const keys = scope === 'all' ? Object.keys(localStorage).filter(k => songKey.test(k)) : [key];
    if (!keys.length) return report('没有可清理的草稿。');
    const target = scope === 'one' ? '所选的这一版草稿' :
      scope === 'song' ? '歌曲 ' + id + ' 的所有草稿' : '全部 ' + keys.length + ' 首歌曲的本地草稿';
    if (!window.confirm('确定删除' + target + '？删除后无法恢复，编辑区文字将保留。')) return;
    cancel();
    if (scope === 'one') {
      if (!selected()) return;
      const rest = versions.filter((_, i) => i !== chooser.selectedIndex);
      if (rest.length) localStorage.setItem(key, JSON.stringify(rest));
      else localStorage.removeItem(key);
    } else {
      for (const k of keys) localStorage.removeItem(k);
    }
    savingFailed = false;
    reload();
    report('已删除' + target + '。');
  }
  auto.addEventListener('change', () => {
    cancel();
    try {
      if (auto.checked) localStorage.setItem(option, '1');
      else localStorage.removeItem(option);
      savingFailed = false;
      report(auto.checked ? '下次编辑后开始自动保存。' : '已关闭自动保存，已有草稿仍保留。');
    } catch {
      auto.checked = false;
      report('无法保存设置，请检查站点存储权限。', 'error');
    }
  }, { signal });

  function changed(userEdit = false) {
    if (signal.aborted || (!compared && !userEdit)) return;
    let text;
    try { text = current(); } catch { return; }
    if (compared && !same(text, compared)) {
      hideDiff();
      report('当前稿已修改，请重新对比。');
    }
    if (!userEdit || !auto.checked || savingFailed) return;
    cancel();
    if (!text.some(s => s.trim())) return report('两栏均为空，已保留原有草稿。');
    pending = text;
    report('等待自动保存…');
    timer = setTimeout(() => {
      if (pending) save(pending, true);
    }, 1500);
  }
  // 观察器的普通刷新和首屏异步加载不代表用户改动。输入后等 Quill 更新，
  // 工具导入、时间调整等程序化写入则由调用方在两栏回读成功后调用 changed(true)。
  function edited(e) {
    if (!e.target.closest?.('.lyricEdits .ql-editor') || (!auto.checked && !compared)) return;
    clearTimeout(inputTimer);
    inputTimer = setTimeout(() => changed(true), 0);
  }
  for (const event of ['input', 'paste', 'cut', 'compositionend']) {
    document.addEventListener(event, edited, { capture: true, signal });
  }
  window.addEventListener('storage', e => {
    if (e.key !== null && e.key !== key && e.key !== option) return;
    cancel();
    reload();
    report('其他页面已更新草稿或设置。');
  }, { signal });
  reload();
  return {
    changed,
    destroy() {
      if (signal.aborted) return;
      listeners.abort();
      // 切歌时只使用旧页面已确认的副本，禁止从新编辑器取值。
      if (pending) save(pending, true);
      cancel();
      panel.remove();
    }
  };
}
