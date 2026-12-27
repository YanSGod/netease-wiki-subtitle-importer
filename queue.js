// 本地任务表。仅在用户选定本曲的附件后调用宿主预览，不读取或操作站内投稿按钮。
function createQueue({ container, songId, notify, openFiles, inspectFile, currentTitle = () => '' }) {
  const storageKey = 'ncm-wiki:queue:v3';
  const states = { todo:'未开始',ready:'已校轴',written:'已写入',received:'已收件',pending:'待审核',approved:'已通过',returned:'退回重办' };
  const kinds = { song: '歌曲', playlist: '歌单' };
  const maxTasks = 1000, pageSize = 6, maxSize = 2 * 1024 * 1024;
  const formats = '.lrc,.srt,.vtt,.ass,.ssa,.ttml,.xml,.txt';
  const listeners = new AbortController();
  const { signal } = listeners;
  const id = String(songId), here = 'song:' + id, initialURL = location.href;
  const key = t => t.kind + ':' + t.id;
  const safeId = value => (typeof value === 'string' || Number.isSafeInteger(value)) && /^[1-9]\d{0,18}$/.test(String(value));
  const now = () => new Date().toISOString();
  const stamp = value => new Date(value).toLocaleString('zh-CN', { hour12: false });
  const sealed = t => ['received','pending','approved'].includes(t.status);
  const pack = items => JSON.stringify({ format: 'ncm-wiki-queue', version: 3, items });
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const isLive = () => !signal.aborted && initialURL === location.href;
  const newEntry = (kind, number) => ({ kind, id: String(number), title: '', note: '', updatedAt: now(),
    status: 'todo', files: [], history: [] });
  function fileFrom(f) {
    const file = new File([f.text], f.name, { type: 'text/plain;charset=utf-8' });
    if (!file.arrayBuffer) file.arrayBuffer = async () => new TextEncoder().encode(f.text).buffer;
    return file;
  }
  let items = [], saved = null, active = here, page = 0, damage = false, writing = null;
  let busy = false, stale = false, retry = null;

  function string(value, max, field) {
    check(typeof value === 'string' && value.length <= max && !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value),
      field + '过长或格式错误。');
    return value;
  }
  function time(value) {
    check(typeof value === 'string' && Number.isFinite(Date.parse(value)), '时间格式错误。');
    return new Date(value).toISOString();
  }
  function enumValue(map, value) {
    check(typeof value === 'string', '任务类型或状态有误。');
    if (Object.hasOwn(map, value)) return value;
    if (map===states && value==='已提交待审') return 'pending';
    const found = Object.keys(map).find(k => map[k] === value);
    check(found, '任务类型或状态无法识别。');
    return found;
  }
  // 仅接受明确位于文件名开头的歌曲 ID，避免将年份、轨道号和文件夹名当作歌曲。
  function fileId(name) {
    string(name, 255, '文件名');
    const match = /^(?:netease_|song(?:Id)?[-_= ]?|歌曲(?:ID)?[-_= ]?)?([1-9]\d{0,18})(?:[._ -]|$)/i.exec(name);
    check(match && !/[\\/\r\n]/.test(name) && /\.(?:lrc|srt|vtt|ass|ssa|ttml|xml|txt)$/i.test(name) &&
      !/^\d+[._ -]+\d{4,19}[._ -]/.test(name), '文件名须以明确的歌曲 ID 开头，如 12345_译文.lrc。');
    return match[1];
  }
  function role(name) {
    const orig = /原[文词詞]|[._ -]orig(?:inal)?[._ -]/i.test(name);
    const trans = /[译譯]|中文|[._ -](?:trans(?:lation)?|tlyric|zh(?:-?cn)?|chs|cn)[._ -]/i.test(name);
    return orig === trans ? '' : orig ? 'orig' : 'trans';
  }
  function pair(files) {
    if (files.length < 2) return files;
    check(files.length === 2 && files.map(f => role(f.name)).sort().join('/') === 'orig/trans',
      '同曲多个文件须分别标明原文与译文，已有文件未替换。');
    return role(files[0].name) === 'orig' ? files : [files[1], files[0]];
  }
  function attachment(f, number) {
    check(f && fileId(f.name) === number, '附件与歌曲 ID 不符。');
    const text = string(f.text, maxSize, '歌词');
    check(text.trim(), '歌词文件为空。');
    return { name: f.name, text, summary: string(f.summary ?? '', 500, '文件摘要') };
  }
  function clean(row) {
    check(row && typeof row === 'object' && safeId(row.id), '歌曲或歌单 ID 有误，请保留完整数字。');
    const item = newEntry(enumValue(kinds, row.kind ?? 'song'), row.id);
    item.title = string(row.title ?? '', 200, '标题').replace(/[\r\n]+/g, ' ');
    item.note = string(row.note ?? '', 500, '备注').replace(/\r\n?/g, '\n');
    item.updatedAt = time(row.updatedAt || item.updatedAt);
    item.status = enumValue(states, row.status ?? 'todo');
    const history = row.history ?? [], files = row.files ?? [];
    check(Array.isArray(history) && history.length <= 30 && Array.isArray(files) && files.length <= 2,
      '任务历史或附件数量有误。');
    check(item.kind === 'song' || (!files.length && item.status === 'todo'), '歌单只能作为来源收藏。');
    item.history = history.map(e => ({ at: time(e.at), status: enumValue(states, e.status), note: string(e.note ?? '', 500, '历史备注') }));
    item.files = pair(files.map(f => attachment(f, item.id)));
    return item;
  }
  function readBackup(data) {
    check(data?.format === 'ncm-wiki-queue' && data.version === 3 && Array.isArray(data.items) &&
      data.items.length <= maxTasks, '无法识别的任务备份。');
    const rows = data.items.map(clean);
    check(new Set(rows.map(key)).size === rows.length, '备份中有重复的任务 ID。');
    return rows;
  }
  function parseId(token, fallback = 'song') {
    let kind = fallback, value = token;
    if (/^https?:\/\//i.test(token)) {
      const url = new URL(token);
      check(url.hostname === 'music.163.com' && !url.username && !url.password, '只支持网易云歌曲或歌单链接。');
      const dest = url.hash.startsWith('#/') ? new URL(url.hash.slice(1), url.origin) : url;
      const route = dest.pathname.replace(/\/$/, '');
      check(dest.origin === url.origin && ['/song', '/wiki/song', '/playlist'].includes(route), '无法识别链接类型。');
      kind = route === '/playlist' ? 'playlist' : 'song';
      const list = dest.searchParams.getAll(route === '/wiki/song' ? 'songId' : 'id');
      check(list.length === 1, '链接中缺少唯一 ID。');
      value = list[0];
    } else {
      const typed = /^(song|playlist|歌曲|歌单)[:：](.+)$/i.exec(token);
      if (typed) { kind = enumValue(kinds, typed[1].toLowerCase()); value = typed[2]; }
    }
    check(safeId(value), '仅接受完整的数字 ID，或网易云歌曲、歌单链接。');
    return newEntry(kind, value);
  }

  // CSV 只含可编辑的跟踪信息。转义 Excel 的公式前缀，长 ID 按文本导出。
  const csvHeader = ['类型', 'ID', '标题', '状态', '更新时间', '备注'];
  function csv(items) {
    const cell = value => {
      const prefix = /^(?:\s*[=+\-@'＝＋－＠]|\d{15,}$|[\t\r\n])/.test(value) ? "'" : '';
      return '"' + prefix + value.replace(/"/g, '""') + '"';
    };
    const rows = items.map(t => [kinds[t.kind], t.id, t.title, states[t.status], t.updatedAt, t.note]);
    return '\uFEFF' + [csvHeader, ...rows].map(row => row.map(cell).join(',')).join('\r\n');
  }
  function parseCSV(text) {
    const rows = [];
    let cols = [], field = '', quoted = false, closed = false;
    for (let i = 0; i <= text.length; i++) {
      const ch = text[i] ?? '\n';
      if (quoted) {
        if (ch !== '"') field += ch;
        else if (text[i + 1] === '"') { field += '"'; i++; }
        else { quoted = false; closed = true; }
      } else if (ch === ',' || ch === '\n' || ch === '\r') {
        check(cols.length < 32, 'CSV 列数过多。');
        cols.push(field.replace(/^'(?=\s*[=+\-@'＝＋－＠]|\d{15,}$|[\t\r\n])/, ''));
        field = ''; closed = false;
        if (ch !== ',') {
          if (cols.some(v => v.trim())) rows.push(cols);
          cols = [];
          if (ch === '\r' && text[i + 1] === '\n') i++;
          check(rows.length <= maxTasks + 1, 'CSV 最多 1000 条任务。');
        }
      } else if (ch === '"' && !field && !closed) quoted = true;
      else { check(!closed && ch !== '"', 'CSV 引号不成对。'); field += ch; }
    }
    check(!quoted && rows.length > 1, 'CSV 需要表头和数据行，且引号须闭合。');
    const keys = ['kind', 'id', 'title', 'status', 'updatedAt', 'note'];
    const header = rows.shift().map(s => {
      const v = s.trim();
      if (/^(?:songid|歌曲id|id)$/i.test(v)) return 'id';
      if (/^(?:name|曲名|歌名)$/i.test(v)) return 'title';
      return keys[csvHeader.indexOf(v)] || keys.find(k => k.toLowerCase() === v.toLowerCase());
    });
    check(header.filter(h => h === 'id').length === 1, 'CSV 须有唯一的 ID 列。');
    return rows.map((row, i) => {
      check(row.length === header.length, 'CSV 第 ' + (i + 2) + ' 行列数不符。');
      const task = {};
      header.forEach((k, n) => { if (k && row[n] !== '') task[k] = row[n]; });
      return clean(task);
    });
  }
  function fromJSON(data) {
    if (data?.format === 'ncm-wiki-queue') return readBackup(data);
    // 从网易云歌单或用户整理的列表只取 id 和标题，丢弃额外字段和站内链接。
    function songs(list) {
      const tracks = list?.playlist?.tracks ?? list?.tracks ?? list?.songs;
      const ids = list?.playlist?.trackIds ?? list?.trackIds;
      if (!tracks) return ids;
      check(Array.isArray(tracks), '歌单曲目格式有误。');
      if (!ids) return tracks;
      check(Array.isArray(ids), '歌单 ID 列表有误。');
      const seen = new Set(tracks.map(t => String(t?.songId ?? t?.id ?? t)));
      return [...tracks, ...ids.filter(t => !seen.has(String(t?.id ?? t)))];
    }
    const rows = Array.isArray(data) ? data.flatMap(t => songs(t) ?? [t]) : songs(data);
    check(Array.isArray(rows) && rows.length <= maxTasks, '请导入任务备份、歌曲 ID 数组或不超过 1000 首的本地歌单。');
    return rows.map(t => {
      if (typeof t === 'string') return parseId(t);
      if (typeof t === 'number') return clean({ id: t });
      return clean({ id: t?.songId ?? t?.id, title: t?.title ?? t?.name ?? '', kind: t?.kind ?? 'song', note: t?.note ?? '' });
    });
  }

  function add(parent, tag, label = '', className = '') {
    const el = document.createElement(tag);
    el.className = className;
    el.textContent = label;
    parent.append(el);
    return el;
  }
  const row = parent => add(parent, 'div', '', 'nq-row');
  function control(parent, type, field, description) {
    const el = add(parent, type);
    el.dataset.queue = field;
    el.setAttribute('aria-label', description);
    return el;
  }
  function button(parent, name, text) {
    const el = control(parent, 'button', name, text);
    el.type = 'button';
    el.removeAttribute('aria-label'); // 动态按钮以当前可见文字作为无障碍名称
    el.textContent = text;
    return el;
  }
  function select(parent, name, label, options) {
    const el = control(parent, 'select', name, label);
    for (const [v, text] of Object.entries(options)) add(el, 'option', text).value = v;
    return el;
  }
  function input(parent, name, label, type, limit) {
    const el = control(parent, 'input', name, label);
    el.type = type;
    el.placeholder = label;
    if (limit) el.maxLength = limit;
    return el;
  }
  function link(parent, t, text) {
    const el = add(parent, 'a', text);
    el.href = 'https://music.163.com/#/' + (t.kind === 'song' ? 'wiki/song?songId=' + t.id + '&type=2' : 'playlist?id=' + t.id);
    el.target = '_blank';
    el.rel = 'noopener noreferrer';
    return el;
  }
  const view = add(container, 'div', '', 'ncm-queue');
  add(view, 'style', `
    .ncm-queue{--nq-ink:#a31d2a;display:grid;grid-template-columns:minmax(0,1fr);gap:8px;min-width:0;font-size:13px}
    .ncm-queue .nq-row{display:flex;align-items:center;flex-wrap:wrap;gap:6px 9px;min-width:0}
    .ncm-queue .nq-row>strong{margin-right:auto;overflow-wrap:anywhere}
    .ncm-queue .nq-row>span:empty{display:none}
    .ncm-queue .nq-group{display:grid;gap:7px;min-width:0}
    .ncm-queue .nq-group>small:empty{display:none}
    .ncm-queue .nq-more summary,.ncm-queue button.nq-toggle{font-size:12px;min-height:26px;padding:2px 4px;background:transparent;color:var(--muted,#646b78);border:0}
    .ncm-queue button.nq-toggle:after{content:"";width:5px;height:5px;border:solid currentColor;border-width:0 1px 1px 0;transform:translateY(-1px) rotate(45deg);margin-inline:2px}
    .ncm-queue button.nq-toggle[aria-expanded=true]:after{transform:translateY(1px) rotate(225deg)}
    .ncm-queue button.nq-toggle[aria-expanded=true],.ncm-queue button.nq-toggle:hover,.ncm-queue .nq-more summary:hover{background:#fcefed;color:var(--nq-ink)}
    .ncm-queue .nq-more .nq-group{margin-top:6px}
    .ncm-queue .nq-foot>small{margin-left:auto}
    .ncm-queue button:is([data-queue=delete],[data-queue=clear]){color:var(--nq-ink);margin-left:auto}
    .ncm-queue button,.ncm-queue select,.ncm-queue input,.ncm-queue textarea{padding:5px 8px;font-size:12px;min-height:30px}
    .ncm-queue .nq-row>textarea,.ncm-queue .nq-row>input[type=search]{width:auto;flex:1;min-width:min(157px,100%)}
    .ncm-queue input[data-queue=title]{width:100%}
    .ncm-queue .nq-row>textarea{max-height:110px}
    .ncm-queue small,.ncm-queue .nq-history,.ncm-queue .nq-status,.ncm-queue .nq-issues{font-size:12px;color:var(--muted,#646b78);overflow-wrap:anywhere;white-space:pre-line}
    .ncm-queue .nq-issues,.ncm-queue .nq-history{max-height:105px;overflow:auto;padding:5px 8px;background:#fffcf6;border-radius:6px}
    .ncm-queue .nq-status:empty,.ncm-queue .nq-issues:empty{display:none}
    .ncm-queue a,.ncm-queue .nq-status[data-error=true],.ncm-queue .nq-issues{color:var(--nq-ink)}
    .ncm-queue a{text-decoration:underline;text-underline-offset:3px;font-size:12px}
    .ncm-queue .nq-body{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.25fr);gap:10px}
    .ncm-queue .nq-body.single{display:block}
    .ncm-queue .nq-detail,.ncm-queue .nq-list{display:grid;grid-template-columns:minmax(0,1fr);align-content:start;align-self:start;min-width:0}
    .ncm-queue .nq-detail{background:white;border:1px solid var(--edge,#dedfe3);padding:10px;border-radius:8px;overflow-wrap:anywhere;gap:8px}
    .ncm-queue .nq-list{gap:2px}
    .ncm-queue .nq-list>button{justify-content:space-between;min-width:0;text-align:left;font-weight:400;border-color:transparent;background:transparent;gap:8px}
    .ncm-queue .nq-list>button:hover{background:#fff}
    .ncm-queue .nq-list>button[aria-pressed=true]{background:#fcefed;color:var(--nq-ink)}
    .ncm-queue .nq-list span{min-width:0;display:flex;align-items:center;gap:7px}
    .ncm-queue .nq-list b{font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .ncm-queue .nq-list small{flex:none;white-space:nowrap;font-size:11px}
    .ncm-queue .nq-list em{font-style:normal;font-size:11px;flex:none;color:#56606d}
    .ncm-queue em[data-state=returned]{color:var(--nq-ink)}
    .ncm-queue em[data-state=approved]{color:#16704c}
    .ncm-queue .nq-history>div+div{border-top:1px solid var(--edge,#dedfe3);padding-top:3px;margin-top:3px}
    @container(max-width:670px){.ncm-queue .nq-body{grid-template-columns:minmax(0,1fr)}.ncm-queue .nq-list{max-height:166px;overflow:auto;padding:3px}.ncm-queue .nq-foot>small{margin-left:0}}
  `);
  const head = row(view);
  const stats = add(head, 'strong');
  const current = button(head, 'current', '加入本曲');
  const nextSong = add(head, 'span');
  button(head, 'pick', '选歌词文件').title = '也可拖入以歌曲 ID 开头的歌词文件';
  button(head, 'import', '导入 JSON / CSV').title = '导入任务备份或本地歌单，已有任务保持不变';
  const picker = input(view, 'files', '选择歌词文件', 'file');
  picker.multiple = true;
  picker.hidden = true;
  picker.accept = formats;
  const backup = input(view, 'list', '导入任务或本地歌单', 'file');
  backup.hidden = true;
  backup.accept = '.csv,.json';
  const status = add(view, 'div', '', 'nq-status');
  status.setAttribute('role', 'status');
  const problems = add(view, 'div', '', 'nq-issues');
  const recovery = row(view);
  const recover = button(recovery, 'retry', '重试保存');
  const recoverFile = button(recovery, 'rescue', '下载未保存副本');
  const reset = button(recovery, 'refresh', '重新载入');
  const tools = row(view);
  const filter = select(tools, 'filter', '筛选任务', { all: '全部任务', ...states, playlist: '收藏歌单' });
  const search = input(tools, 'search', '查 ID、标题、文件或备注', 'search', 200);
  const pager = row(tools);
  const prev = button(pager, 'prev', '上一页');
  const pageText = add(pager, 'small');
  const next = button(pager, 'next', '下一页');
  const body = add(view, 'div', '', 'nq-body');
  const list = add(body, 'div', '', 'nq-list');
  const detail = add(body, 'div', '', 'nq-detail');
  const line = row(detail);
  const name = add(line, 'strong');
  const destination = add(line, 'span');
  const filesView = add(detail, 'small');
  const edit = row(detail);
  const preview = button(edit, 'preview', '预览本曲文件');
  preview.className = 'primary';
  const state = select(edit, 'status', '手动记录投稿状态', states);
  const extra = add(detail, 'details', '', 'nq-more');
  const extraLabel = add(extra, 'summary', '备注与管理');
  const fields = add(extra, 'div', '', 'nq-group');
  const title = input(fields, 'title', '任务标题（可选）', 'search', 200);
  const note = control(fields, 'textarea', 'note', '投稿备注');
  note.maxLength = 500;
  note.rows = 2;
  note.placeholder = '记录待核对的位置、提交批次或退回原因';
  const activity = add(fields, 'small');
  const itemActions = row(fields);
  const logButton = button(itemActions, 'history', '查看变更记录');
  const detach = button(itemActions, 'detach', '移除附件');
  button(itemActions, 'delete', '删除此项');
  const history = add(fields, 'div', '', 'nq-history');
  history.setAttribute('role', 'list');
  history.hidden = true;
  const changes = row(detail);
  button(changes, 'save', '保存记录');
  button(changes, 'discard', '取消编辑');
  const foot = row(view);
  foot.classList.add('nq-foot');
  function disclosure(label, target) {
    const toggle = add(foot, 'button', label, 'nq-toggle');
    toggle.type = 'button';
    toggle.setAttribute('aria-controls', target);
    const section = add(view, 'div', '', 'nq-group');
    section.id = target;
    function setOpen(open) {
      section.hidden = !open;
      toggle.setAttribute('aria-expanded', String(open));
    }
    setOpen(false);
    toggle.addEventListener('click', () => setOpen(section.hidden), { signal });
    return { toggle, section, setOpen };
  }
  const batch = disclosure('批量添加', 'nq-batch');
  const addRow = row(batch.section);
  const kind = select(addRow, 'kind', '裸 ID 的类型', kinds);
  const ids = control(addRow, 'textarea', 'ids', '批量 ID 或网易云链接');
  ids.rows = 1;
  ids.maxLength = 100000;
  ids.placeholder = 'ID 或链接，用空格、逗号或换行分隔';
  button(addRow, 'add', '添加');
  add(batch.section, 'small', '歌单链接仅收藏，导入歌单 JSON 可添加曲目。可拖入 12345_双语.lrc 或同 ID 的原文、译文两份文件。');
  const dataTools = disclosure('备份与清理', 'nq-data');
  const exports = row(dataTools.section);
  button(exports, 'json', '备份 JSON');
  button(exports, 'csv', '导出 CSV');
  button(exports, 'clear', '清空任务');
  add(dataTools.section, 'small', 'JSON 含明文歌词和备注，CSV 仅含进度。导入保留已有任务，清除站点数据前请备份。');
  add(foot, 'small', '仅本地记录，不会投稿或查询审核。明文保存，勿填密钥。');

  function report(message, isError = false) {
    if (signal.aborted) return;
    status.textContent = message;
    status.dataset.error = String(isError);
    if (isError) notify(message, true);
  }
  const selected = () => items.find(t => key(t) === active);
  function dirty() {
    const t = selected();
    return t && (title.value !== t.title || note.value !== t.note || state.value !== t.status);
  }
  function updateChanges() {
    changes.hidden = !dirty();
  }
  for (const field of [state, title, note]) {
    field.addEventListener('input', updateChanges, { signal });
    field.addEventListener('change', updateChanges, { signal });
  }
  function recoveryBar() {
    recovery.hidden = !retry && !stale && !damage;
    recover.hidden = !retry || stale;
    recoverFile.hidden = !retry;
    dataTools.toggle.hidden = !items.length && !damage;
    if (damage || dataTools.toggle.hidden) dataTools.setOpen(damage);
    reset.textContent = retry ? '放弃未保存操作并重载' : '重新载入';
  }
  function showHistory(t) {
    history.replaceChildren();
    for (const e of t.history.slice().reverse()) {
      const label = stamp(e.at) + ' · ' + states[e.status] + (e.note ? ' · ' + e.note : '');
      add(history, 'div', label).setAttribute('role', 'listitem');
    }
  }
  function showDetail() {
    const t = selected();
    body.classList.toggle('single', !t);
    detail.hidden = !t;
    if (!t || detail.dataset.selected !== active) extra.open = false;
    detail.dataset.selected = active;
    changes.hidden = true;
    if (!t) return;
    const isSong = t.kind === 'song', local = key(t) === here;
    name.textContent = (local ? '本曲' : kinds[t.kind]) + ' ' + t.id;
    destination.replaceChildren();
    if (!local) link(destination, t, isSong ? '打开编辑页 ↗' : '查看歌单 ↗');
    title.value = t.title;
    note.value = t.note;
    state.value = t.status;
    state.hidden = !isSong;
    edit.hidden = !isSong;
    extraLabel.textContent = t.note ? '查看备注与管理' : '备注与管理';
    filesView.textContent = t.files.map(f => [f.name, f.summary].filter(Boolean).join(' · ')).join('\n');
    filesView.hidden = !t.files.length && !sealed(t);
    preview.hidden = !local || !t.files.length;
    detach.hidden = !t.files.length;
    preview.disabled = sealed(t);
    detach.disabled = sealed(t);
    if (sealed(t)) filesView.textContent += (t.files.length ? '\n' : '') + '附件已保护。需修改时请先核对并更新状态。';
    activity.textContent = '最近更新 · ' + stamp(t.updatedAt);
    history.hidden = true;
    history.replaceChildren();
    logButton.hidden = !t.history.length;
    logButton.setAttribute('aria-expanded', 'false');
    logButton.textContent = '查看变更记录（' + t.history.length + '）';
  }
  function render(chooseFirst = false) {
    const songs = items.filter(t => t.kind === 'song');
    const count = s => songs.filter(t => t.status === s).length;
    const remaining = count('todo') + count('ready') + count('returned');
    const playlists = items.length - songs.length;
    stats.textContent = [songs.length ? songs.length + ' 首' : '', remaining ? '待办 ' + remaining : '',
      playlists ? playlists + ' 个歌单' : ''].filter(Boolean).join(' · ') || '暂无任务';
    for (const option of filter.options) {
      const mode = option.value;
      const n = mode === 'all' ? items.length : mode === 'playlist' ? playlists : count(mode);
      option.textContent = (states[mode] || (mode === 'all' ? '全部任务' : '收藏歌单')) + (n ? ' ' + n : '');
    }
    current.textContent = items.some(t => key(t) === here) ? '定位本曲' : '加入本曲';
    current.disabled = !safeId(id);
    nextSong.replaceChildren();
    const index = songs.findIndex(t => key(t) === here);
    const todo = [...songs.slice(index + 1), ...songs.slice(0, index < 0 ? 0 : index)]
      .find(t => ['todo','returned','ready'].includes(t.status));
    if (todo) {
      const nextLink = link(nextSong, todo, '下一首待办 ↗');
      nextLink.title = [todo.title, todo.id].filter(Boolean).join(' · ');
      nextLink.setAttribute('aria-label', '下一首待办 ' + nextLink.title);
    }
    const term = search.value.trim().toLowerCase(), mode = filter.value;
    const filtered = items.filter(t => (mode === 'all' || (t.kind === 'playlist' ? mode === 'playlist' : mode === t.status)) &&
      [t.id, t.title, t.note, ...t.files.map(f => f.name)].some(x => x.toLowerCase().includes(term)));
    const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
    const pos = filtered.findIndex(t => key(t) === active);
    if (pos >= 0 && !chooseFirst) page = Math.floor(pos / pageSize);
    page = Math.max(0, Math.min(page, pages - 1));
    const slice = filtered.slice(page * pageSize, (page + 1) * pageSize);
    if (chooseFirst || pos < 0) active = slice.length ? key(slice[0]) : items.length ? '' : here;
    pageText.textContent = (page + 1) + ' / ' + pages;
    pager.hidden = pages === 1;
    prev.disabled = page === 0;
    next.disabled = page + 1 >= pages;
    list.replaceChildren();
    if (!slice.length) add(list, 'small', items.length ? '没有符合条件的任务。' : '从本曲开始，或拖入以歌曲 ID 开头的歌词文件。');
    for (const t of slice) {
      const item = button(list, 'select', '');
      item.dataset.task = key(t);
      item.setAttribute('aria-pressed', String(active === key(t)));
      const desc = add(item, 'span');
      const label = t.title || t.files[0]?.name;
      const currentSong = key(t) === here;
      add(desc, 'b', label || (currentSong ? '本曲' : kinds[t.kind]) + ' ' + t.id);
      if (label) add(desc, 'small', (currentSong ? '本曲 · ' : '') + t.id);
      item.title = [label, t.id, t.files.length ? t.files.length + ' 份文件' : ''].filter(Boolean).join(' · ');
      add(item, 'em', t.kind === 'playlist' ? '歌单' : states[t.status]).dataset.state = t.status;
    }
    tools.hidden = !items.length;
    showDetail();
    recoveryBar();
  }
  function focusTask(taskKey) {
    active = taskKey;
    filter.value = 'all';
    search.value = '';
    render();
  }

  // 每次提交都核对上次读到的版本，跨页编辑或容量错误时保留未写入的副本。
  function refresh(force = false) {
    if (!isLive()) return;
    let raw;
    try {
      raw = localStorage.getItem(storageKey);
      if (!force && saved === raw && !damage) return;
      if (!force && (busy || retry || dirty())) {
        stale = true;
        recoveryBar();
        return report('其他页面已更新。请先复制未保存的备注，再重新载入。', true);
      }
      const rows = raw === null ? [] : readBackup(JSON.parse(raw));
      items = rows;
      damage = stale = false;
      saved = raw;
      retry = null;
      render();
      report('');
    } catch {
      damage = true;
      if (raw !== undefined) saved = raw;
      recoveryBar();
      report('无法读取本站任务。请检查存储权限；损坏记录可先备份原始数据再清空。', true);
    }
  }
  function guard(allowDamage = false) {
    check(isLive(), '歌曲已切换，请在当前页面重试。');
    check(!damage || allowDamage, '已有记录不可读，未覆盖。');
    if (stale || saved !== localStorage.getItem(storageKey)) {
      stale = true;
      recoveryBar();
      throw new Error('其他页面已更新任务。为避免覆盖，请重新载入。');
    }
  }
  function persist(nextItems, focus, message) {
    guard();
    check(nextItems.length <= maxTasks, '任务已达上限，请备份并清理后再添加。');
    const raw = pack(nextItems);
    try {
      if (nextItems.length) localStorage.setItem(storageKey, raw);
      else localStorage.removeItem(storageKey);
    } catch {
      retry = { nextItems, focus, message };
      recoveryBar();
      report('任务尚未保存。可下载未保存副本，检查存储空间后重试。', true);
      return false;
    }
    saved = nextItems.length ? raw : null;
    retry = null;
    items = nextItems;
    if (focus) focusTask(focus);
    else render();
    report(message);
    return true;
  }
  function replace(t, focus, message) {
    return persist(items.map(row => key(row) === key(t) ? t : row), focus, message);
  }
  function log(t, status, note) {
    const at = now();
    return { ...t, status, updatedAt: at, history: [...t.history, { at, status, note }].slice(-30) };
  }
  function addCandidate({ id: number, name: track, artist, album }) {
    if (!isLive()) return false;
    try {
      check(!busy && !retry && !dirty(), '请先完成当前任务的编辑或保存。');
      guard();
      check(safeId(number), '歌曲 ID 无效。');
      const task = newEntry('song', number);
      const taskKey = key(task);
      if (items.some(t => key(t) === taskKey)) {
        focusTask(taskKey);
        report('歌曲 ' + task.id + ' 已在任务中，保留原进度。');
        return true;
      }
      task.title = [track, artist].filter(s => typeof s === 'string' && s.trim()).join(' · ').slice(0, 200);
      task.note = typeof album === 'string' && album ? ('专辑 · ' + album).slice(0, 500) : '';
      return persist([...items, clean(task)], taskKey, '已添加歌曲 ' + task.id + '。');
    } catch (e) { report(e.message, true); return false; }
  }
  function saveDetail() {
    const t = selected();
    check(t, '请选择任务。');
    if (!dirty()) return report('记录没有变化。');
    const updated = state.value;
    const label = updated === 'received' ? '已看到歌曲 '+t.id+' 的提交成功回执？仅记录平台收件，审核结果需要另行核对。' :
      updated === 'pending' ? '已在网易云编辑记录确认歌曲 '+t.id+' 正在等待审核？' :
      '确定将歌曲 ' + t.id + ' 的本地记录改为“' + states[updated] + '”？';
    if (updated !== t.status && (sealed(t) || ['received','pending','approved','returned'].includes(updated)) &&
        !window.confirm(label + '这里只更新本机记录。')) return;
    const changed = clean({ ...t, title: title.value, note: note.value, status: updated });
    replace(log(changed, updated, changed.note), null, '已保存本机记录。');
  }
  function remove(onlyFiles) {
    const t = selected();
    check(t && (!onlyFiles || !sealed(t)), '请先选中可修改的任务。');
    const label = onlyFiles ? '的附件，保留备注和进度' : '及其全部附件和变更记录';
    if (!window.confirm('确定移除' + kinds[t.kind] + ' ' + t.id + label + '？')) return;
    if (onlyFiles) replace(log({ ...t, files: [] }, t.status, '移除附件'), null, '已移除附件。');
    else persist(items.filter(row => row !== t), null, '已删除所选任务。');
  }
  function clear() {
    guard(true);
    check(!retry, '请先保存或放弃未完成的操作。');
    if (!damage && !items.length) return report('任务列表已为空。');
    const subject = damage ? '无法读取的原始任务数据' : '全部 ' + items.length + ' 个任务及所附歌词';
    if (!window.confirm('确认清空' + subject + '？此操作无法撤销，建议先备份 JSON。')) return;
    guard(true);
    localStorage.removeItem(storageKey);
    saved = null;
    damage = false;
    writing = null;
    items = [];
    focusTask(here);
    report('已清空本机任务，站内记录和本地草稿未改动。');
  }
  function mark(undo,fromQueue=true) {
    if (!isLive()) return;
    const t = items.find(row => key(row) === here);
    const previous = writing;
    writing = null;
    if (!t || sealed(t) || (undo && previous?.task !== t)) return;
    if (!undo && !fromQueue && t.files.length) return;
    if (busy || retry || dirty()) {
      report('任务尚有编辑未保存。请在完成后手动核对本曲状态。', true);
      return;
    }
    try {
      guard();
      const next = undo ? previous.status : 'written';
      if (next === t.status) return;
      const updated = log(t, next, undo ? '已撤销本次歌词写入' : '歌词已写入，尚未确认提交');
      if (replace(updated, null, undo ? '已恢复写入前的本曲进度。' : '已记录本曲写入，仍需自行提交。') && !undo) {
        writing = { task: updated, status: t.status };
      }
    } catch (e) { report(e.message, true); }
  }

  function merge(rows, allowAttachments, errors = []) {
    guard();
    check(!dirty(), '当前编辑尚未保存。请先保存任务记录，再重新添加文件。');
    const all = new Map(items.map(t => [key(t), t]));
    let added = 0, attached = 0, duplicates = 0, focus;
    for (const row of rows) {
      const k = key(row), old = all.get(k);
      if (!old) {
        all.set(k, row);
        focus ||= k;
        added++;
      } else if (allowAttachments && row.files.length) {
        try {
          const fresh = row.files.filter(f => !old.files.some(o => o.name === f.name && o.text === f.text));
          if (!fresh.length) { duplicates++; continue; }
          check(!sealed(old), '已收件、待审或已通过，未添加附件。');
          const files = pair([...old.files, ...fresh]);
          all.set(k, { ...old, files, updatedAt: now() });
          focus ||= k;
          attached++;
        } catch (e) { errors.push(row.id + ' · ' + e.message); }
      } else duplicates++;
      if (k === here) focus = here;
    }
    const summary = ['新增 ' + added, attached && '补充附件 ' + attached, duplicates && '保留重复项 ' + duplicates,
      errors.length && '跳过 ' + errors.length + ' 项'].filter(Boolean).join(' · ');
    problems.textContent = errors.join('\n');
    if (added || attached) return persist([...all.values()], focus, summary);
    report(summary, !!errors.length);
    return false;
  }
  function addIds() {
    const tokens = ids.value.trim().split(/[\s,，;；、]+/).filter(Boolean);
    check(tokens.length && tokens.length <= maxTasks, '每次可加入 1 至 1000 个 ID。');
    const rows = [], errors = [];
    tokens.forEach((value, n) => {
      try { rows.push(parseId(value, kind.value)); }
      catch { errors.push('第 ' + (n + 1) + ' 项不是有效的歌曲或歌单 ID。'); }
    });
    if (merge(rows, false, errors) && !errors.length) {
      ids.value = '';
      if (!batch.section.hidden) {
        batch.setOpen(false);
        batch.toggle.focus({preventScroll:true});
      }
    }
  }
  async function inspect(file, number) {
    check(file.size <= maxSize, '单个歌词文件不能超过 2 MiB。');
    const value = await inspectFile(file);
    check(value && value.name === file.name, '文件名在读取期间发生变化。');
    return attachment(value, number);
  }
  async function attachFiles(files) {
    check(files.length <= 100 && files.reduce((n, f) => n + f.size, 0) <= 8 * maxSize,
      '每批最多 100 个歌词文件，共 16 MiB。请分批加入。');
    const groups = new Map(), errors = [];
    for (const [i, file] of files.entries()) {
      if (!isLive()) return;
      report('检查文件 ' + (i + 1) + ' / ' + files.length);
      let group;
      try {
        const number = fileId(file.name);
        if (!groups.has(number)) groups.set(number, newEntry('song', number));
        group = groups.get(number);
        const data = await inspect(file, number);
        if (!group.files.some(f => f.name === data.name && f.text === data.text)) group.files.push(data);
      } catch (e) {
        if (group) group.invalid = true;
        errors.push(file.name + ' · ' + e.message);
      }
    }
    if (!isLive()) return;
    const rows = [];
    for (const task of groups.values()) {
      if (task.invalid) continue;
      try { rows.push(clean(task)); }
      catch (e) { errors.push(task.id + ' · ' + e.message); }
    }
    merge(rows, true, errors);
    if (errors.length) problems.prepend('同曲附件作为一组处理，出错的整组均未加入。\n');
  }
  async function importList(file) {
    check(file.size <= 16 * 1024 * 1024 && !/\.wiki\.json$/i.test(file.name),
      '请选择 16 MiB 以内的 JSON 或 CSV 任务清单。');
    let text = file.text ? await file.text() : await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('读取任务清单失败。'));
      reader.readAsText(file);
    });
    if (!isLive()) return;
    text = text.replace(/^\uFEFF/, '');
    check(!text.includes('\uFFFD'), '文本乱码，请转为 UTF-8 后重试。');
    let rows;
    if (/\.csv$/i.test(file.name)) rows = parseCSV(text);
    else {
      check(/\.json$/i.test(file.name), '只支持 UTF-8 的 CSV 和 JSON 清单。');
      let data;
      try { data = JSON.parse(text); }
      catch { throw new Error('JSON 格式有误，未导入任何任务。'); }
      rows = fromJSON(data);
    }
    check(rows.length, '没有可导入的任务。');
    const existing = new Set(items.map(key));
    for (const task of rows) {
      if (existing.has(key(task))) continue;
      for (const [i, f] of task.files.entries()) {
        if (!isLive()) return;
        task.files[i] = await inspect(fileFrom(f), task.id);
      }
    }
    if (isLive()) merge(rows, false);
  }
  async function openCurrent() {
    const t = selected();
    guard();
    check(t && key(t) === here && t.files.length && !sealed(t), '仅可预览当前歌曲的可编辑任务。');
    const files = t.files.map(fileFrom);
    for (const [i, f] of files.entries()) {
      const checked = await inspect(f, id);
      check(checked.text === t.files[i].text, '附件重新解码后有差异，请检查编码。');
    }
    guard();
    check(t === selected(), '已切换任务，请重新预览。');
    // 预览可能保持数分钟。附件、回执或本地存档变化后，旧预览不再具备写入资格。
    await openFiles(files, () => {
      guard();
      check(!retry && !dirty() && items.find(x=>key(x)===here)===t && !sealed(t),
        '本曲任务或附件已变化，请取消旧预览，回到队列重新核对。');
    });
  }
  function exportList(type) {
    const rescue = type === 'rescue';
    const raw = damage && !rescue && type === 'json';
    const list = rescue ? retry?.nextItems : items;
    check(raw ? !!saved : list?.length, '没有可导出的记录。');
    const asCSV = type === 'csv';
    const content = asCSV ? csv(list) : raw ? saved : pack(list);
    const href = URL.createObjectURL(new Blob([content], { type: asCSV ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8' }));
    const a = document.createElement('a');
    a.download = '网易云投稿' + (asCSV ? '清单.csv' : raw ? '原始记录.json' : rescue ? '未保存副本.json' : '任务备份.json');
    a.href = href;
    try { a.click(); } finally { setTimeout(() => URL.revokeObjectURL(href), 5000); }
    report(asCSV ? '已生成 CSV 清单，不含歌词和历史。' : '已生成本地 JSON 文件，可能包含歌词正文，请妥善保存。');
  }

  async function runFiles(files, isList) {
    if (!files.length || busy || signal.aborted) return;
    try {
      guard();
      check(!dirty() && !retry, '请先保存当前编辑或处理上一次保存失败。');
      busy = true;
      view.setAttribute('aria-busy', 'true');
      problems.textContent = '';
      if (isList) {
        check(files.length === 1, '每次只能导入一份任务清单。');
        await importList(files[0]);
      } else await attachFiles(files);
    } catch (e) { report(e.message, true); }
    finally {
      busy = false;
      view.removeAttribute('aria-busy');
    }
  }
  function changeFilter() {
    if (busy || dirty() || retry) {
      report('请先完成当前记录，再切换筛选。', true);
      return;
    }
    page = 0;
    render(true);
  }
  async function action(button) {
    const command = button.dataset.queue;
    if (busy) return;
    if (command === 'refresh') {
      if ((!retry && !dirty()) || window.confirm('放弃本地未保存的操作并重新载入任务？')) {
        writing = null;
        refresh(true);
      }
      return;
    }
    if (['json', 'csv', 'rescue'].includes(command)) return exportList(command);
    if (command === 'clear' && damage) return clear();
    guard();
    if (command === 'retry' && retry) return persist(retry.nextItems, retry.focus, retry.message);
    check(!retry, '请先处理上一次未保存的操作。');
    if (command === 'save') return saveDetail();
    if (command === 'discard') return render();
    if (command === 'history') {
      history.hidden = !history.hidden;
      if (!history.hidden) showHistory(selected());
      logButton.setAttribute('aria-expanded', String(!history.hidden));
      logButton.textContent = history.hidden ? '查看变更记录' : '收起变更记录';
      return;
    }
    check(!dirty(), '请先保存当前任务的标题、状态或备注。');
    problems.textContent = '';
    switch (command) {
      case 'current': return addCandidate({ id, name: currentTitle() });
      case 'add': return addIds();
      case 'pick': return picker.click();
      case 'import': return backup.click();
      case 'prev': page--; return render(true);
      case 'next': page++; return render(true);
      case 'select':
        active = button.dataset.task;
        render();
        return list.querySelector('[aria-pressed=true]')?.focus({preventScroll:true});
      case 'detach': return remove(true);
      case 'delete': return remove(false);
      case 'clear': return clear();
      case 'preview':
        busy = true;
        try { await openCurrent(); }
        finally { busy = false; }
    }
  }
  view.addEventListener('click', e => {
    const target = e.target.closest?.('button[data-queue]');
    if (target) action(target).catch(err => report(err.message, true));
  }, { signal });
  filter.addEventListener('change', changeFilter, { signal });
  search.addEventListener('input', changeFilter, { signal });
  for (const el of [picker, backup]) {
    el.addEventListener('change', () => {
      const files = [...el.files];
      el.value = '';
      runFiles(files, el === backup);
    }, { signal });
  }
  for (const event of ['dragover', 'drop']) {
    view.addEventListener(event, e => {
      if (!e.dataTransfer?.files || (!e.dataTransfer.files.length && !e.dataTransfer.types?.includes('Files'))) return;
      e.stopPropagation();
      e.preventDefault();
      if (event === 'drop') {
        const files = [...e.dataTransfer.files];
        runFiles(files, files.some(f => /\.(?:csv|json)$/i.test(f.name)));
      }
    }, { signal });
  }
  window.addEventListener('storage', e => {
    if (e.key === null || e.key === storageKey) refresh();
  }, { signal });
  render();
  refresh(true);
  return {
    refresh: () => refresh(),
    onWritten: fromQueue => mark(false,fromQueue),
    onUndo: () => mark(true),
    addCandidate,
    destroy() {
      listeners.abort();
      view.remove();
      items = [];
      retry = saved = writing = null;
    }
  };
}
