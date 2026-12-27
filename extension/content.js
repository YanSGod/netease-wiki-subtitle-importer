(function () {
  'use strict';

  const fail = message => { throw new Error(message); };
  const normalized = text => text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const compact = text => text.replace(/\s+/g, ' ').trim();
  const pad = (n, width = 2) => String(n).padStart(width, '0');
  const limit = 2 * 1024 * 1024;
  const MAX_LINES = 20000;
  const count = text => text ? text.split('\n').length : 0;

  // 文件只在本地解码。无 BOM 的 UTF-16 依靠时间标签里的 ASCII 字节判断。
  function decode(buffer, encoding = 'auto') {
    const b = new Uint8Array(buffer);
    if (!b.length || b.length > limit) fail('请选择非空且不超过 2 MiB 的文件');
    const read = label => new TextDecoder(label, { fatal: true }).decode(b);
    let text;
    if (encoding === 'auto') {
      if (b[0] === 255 && b[1] === 254) encoding = 'utf-16le';
      else if (b[0] === 254 && b[1] === 255) encoding = 'utf-16be';
      else if (b[0] === 239 && b[1] === 187 && b[2] === 191) encoding = 'utf-8';
      else {
        const zeros = [0, 0];
        for (let i = 0; i < Math.min(b.length, 8192); i++) if (!b[i]) zeros[i % 2]++;
        if (zeros[1] >= 2 && zeros[1] > 3 * zeros[0]) encoding = 'utf-16le';
        else if (zeros[0] >= 2 && zeros[0] > 3 * zeros[1]) encoding = 'utf-16be';
        else {
          try { text = read('utf-8'); encoding = 'utf-8'; }
          catch { encoding = 'gb18030'; }
        }
      }
    }
    try { text ??= read(encoding); }
    catch { fail('解码失败，请指定正确编码或另存为 UTF-8'); }
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffd]/.test(text)) fail('含异常字符，请检查编码和文件类型');
    return { text: normalized(text), encoding };
  }

  // 所有比较、索引和排序均使用整数毫秒。非法时间不退回到零秒。
  function validMs(n) {
    const ms = Math.round(n);
    if (!Number.isSafeInteger(ms) || ms < 0 || ms > 599999999) fail('时间超出范围，请检查负时间、偏移量和倍率');
    return ms;
  }

  function clock(value) {
    const unit = /^(\d+(?:\.\d+)?)(ms|s|m|h)$/.exec(value);
    if (unit) return validMs(+unit[1] * ({ ms: 1, s: 1000, m: 60000, h: 3600000 })[unit[2]]);
    const m = /^(?:(\d+):)?(\d+):([0-5]\d)(?:[.,](\d+))?$/.exec(value);
    if (!m || (m[1] && +m[2] >= 60)) fail('时间格式错误 ' + value.slice(0, 40));
    return validMs(((+m[1] || 0) * 3600 + +m[2] * 60 + +m[3] + Number('0.' + (m[4] || 0))) * 1000);
  }

  function stamp(ms, srt = false) {
    const min = Math.floor(ms / 60000);
    const sec = pad(Math.floor(ms / 1000) % 60);
    const frac = pad(ms % 1000, 3);
    return srt ? `${pad(Math.floor(min / 60))}:${pad(min % 60)}:${sec},${frac}` : `[${pad(min)}:${sec}.${frac}]`;
  }

  const tag = /\[(\d+):(\d{2})(?:[.:](\d{1,3}))?\]/g;
  const prefix = /^(?:\[\d+:\d{2}(?:[.:]\d{1,3})?\]\s*)+/;
  const timedText = text => /^\s*\[\d+:/m.test(text || '');
  const fromTag = (_, m, s, f) => clock(m + ':' + s + '.' + (f || '0'));
  const offsetTag = /^\[offset:\s*([+-]?\d+)\s*\]$/i;
  const metadata = /^\[(?:ar|ti|al|au|by|re|ve|length|language|id|tool|kana|source):[^\]]*\]$/i;
  const credit = /^(?:作词|作曲|编曲|词曲|作詞|词|曲|翻译|译者|歌词制作|lyric(?:s|ist)|composer|arranger)\s*[:：]/i;
  const lrcText = rows => rows.map(r => stamp(r.ms) + r.text).join('\n');

  function timeline(raw, notes = new Set(), keepEmpty = false) {
    const lines = normalized(raw).split('\n').map(s => s.trim());
    const offsets = lines.map(l => l.match(offsetTag)).filter(Boolean);
    if (offsets.length > 1) fail('检测到多个 offset，请先合并为一条');
    const delta = offsets.length ? +offsets[0][1] : 0;
    if (delta) notes.add(`已对全曲应用 offset ${delta} ms（正值延后）`);
    const rows = [];
    let expanded = 0;
    for (const [i, line] of lines.entries()) {
      if (!line || offsetTag.test(line)) continue;
      if (metadata.test(line)) { notes.add('已略去 LRC 文件头'); continue; }
      const head = line.match(prefix)?.[0];
      if (!head) {
        if (credit.test(line)) { notes.add('未定时署名请填写在词曲资料栏'); continue; }
        fail(`第 ${i + 1} 行缺少有效时间标签`);
      }
      const text = line.slice(head.length).replace(/<\d+:\d{2}(?:[.:]\d{1,3})?>/g, '').trim();
      if (/^\[\d+:/.test(text)) fail(`第 ${i + 1} 行存在错误时间标签`);
      if (credit.test(text)) notes.add('含带时间的署名，请核对是否应填入词曲资料栏');
      if (!text && !keepEmpty) { notes.add('已清理空时间行'); continue; }
      for (const m of head.matchAll(tag)) {
        const ms = validMs(fromTag(...m) + delta);
        expanded += text.length + 16;
        if (rows.length >= MAX_LINES || expanded > limit * 2) fail('时间标签过多或展开后体积过大');
        if (ms < rows.at(-1)?.ms) notes.add('已按时间排序');
        rows.push({ ms, text, line: i + 1, raw: m[0] });
      }
    }
    return rows.sort((a, b) => a.ms - b.ms);
  }

  function pairRows(rows, mode, notes) {
    const cues = [];
    for (let i = 0; i < rows.length;) {
      const { ms } = rows[i];
      const values = [];
      while (rows[i]?.ms === ms) values.push(rows[i++].text);
      if (values.length > 2 && mode !== 'mono') fail(stamp(ms) + ' 有三条以上同时间文本，请先整理或选择合并');
      if (values.length > 1 && mode === 'mono') notes.add('同时间的多行已合并');
      cues.push({ ms, text: mode === 'mono' ? values.join(' ') : values[0], translation: mode === 'mono' ? '' : values[1] });
    }
    return cues;
  }

  // 不创建 HTML 文档，避免标签触发外链请求。只解码字幕中常见的实体。
  function cueText(text) {
    const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', lrm: '', rlm: '' };
    return compact(text.replace(/<\/?[a-z][^>]*>|<(?:\d+:)?\d+:\d{2}\.\d+>/gi, '')
      .replace(/&(amp|lt|gt|quot|apos|nbsp|lrm|rlm|#\d+|#x[\da-f]+);/gi, (s, k) => {
        if (k[0] !== '#') return entities[k.toLowerCase()];
        const n = k[1].toLowerCase() === 'x' ? parseInt(k.slice(2), 16) : Number(k.slice(1));
        return n >= 32 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : s;
      }));
  }

  function multiline(ms, parts, mode, notes) {
    const lines = parts.map(compact).filter(Boolean);
    const chinese = s => /\p{Script=Han}/u.test(s) && !/[\u3040-\u30ff]/.test(s);
    let split = -1;
    if (lines.length > 1 && mode === 'bi') split = 1;
    if (lines.length > 1 && mode === 'auto') {
      const idx = lines.findIndex(chinese);
      if (idx > 0 && lines.slice(idx).every(chinese)) split = idx;
      else notes.add('多行语言不明确，已合并。可改选“首行原文”');
    }
    return split < 0 ? { ms, text: lines.join(' ') }
      : { ms, text: lines.slice(0, split).join(' '), translation: lines.slice(split).join(' ') };
  }

  function subtitles(raw, mode, notes) {
    const cues = [];
    const blocks = raw.trim().split(/\n(?:[ \t]*\n)+/);
    for (const [i, block] of blocks.entries()) {
      const lines = block.split('\n').map(s => s.trim());
      if (/^(?:NOTE(?:\s|$)|STYLE$|REGION$)/.test(lines[0])) continue;
      if (/^WEBVTT(?:\s|$)/.test(lines[0])) {
        if (!block.includes('-->')) continue;
        lines.shift();
      }
      const start = lines.findIndex(s => s.includes('-->'));
      if (start < 0 || start > 1 || lines.slice(start + 1).some(l => l.includes('-->'))) {
        fail(`第 ${i + 1} 个字幕块分隔或时间轴异常`);
      }
      const times = /^(\S+)\s*-->\s*(\S+)(?:\s+.*)?$/.exec(lines[start]);
      if (!times) fail(`第 ${i + 1} 个字幕块时间不完整`);
      const ms = clock(times[1]);
      if (clock(times[2]) <= ms) fail(stamp(ms) + ' 结束时间必须晚于开始');
      const parts = lines.slice(start + 1).join('\n').split(/\n|<br\s*\/?>/gi).map(cueText);
      cues.push(multiline(ms, parts, mode, notes));
    }
    return cues;
  }

  function ass(raw, mode, notes) {
    let columns = 'layer,start,end,style,name,marginl,marginr,marginv,effect,text'.split(',');
    let section = '';
    const cues = [];
    for (const [i, row] of raw.split('\n').entries()) {
      const line = row.trim();
      if (/^\[.+\]$/.test(line)) section = line.toLowerCase();
      if (section && section !== '[events]') continue;
      if (/^format:/i.test(line)) {
        columns = line.slice(7).toLowerCase().split(',').map(s => s.trim());
        continue;
      }
      if (!/^dialogue:/i.test(line)) continue;
      if (columns.at(-1) !== 'text' || !columns.includes('start') || !columns.includes('end')) fail('ASS 需要 Start、End 和末列 Text');
      const fields = line.slice(9).split(',');
      if (fields.length < columns.length) fail(`ASS 第 ${i + 1} 行字段不足`);
      const ms = clock(fields[columns.indexOf('start')].trim());
      if (clock(fields[columns.indexOf('end')].trim()) <= ms) fail(stamp(ms) + ' ASS 结束时间无效');
      const text = fields.slice(columns.length - 1).join(',').replace(/\{[^{}]*\\[^{}]*\}/g, '').replace(/\\,/g, ',').replace(/\\h/g, ' ');
      cues.push(multiline(ms, text.split(/\\[Nn]/), mode, notes));
    }
    return cues;
  }

  function ttml(raw, notes) {
    if (/<!DOCTYPE|<!ENTITY/i.test(raw)) fail('不支持含 DTD 或外部实体的 XML');
    const xml = new DOMParser().parseFromString(raw, 'application/xml');
    const elements = (base, key) => [...base.getElementsByTagNameNS('*', key)];
    if (elements(xml, 'parsererror').length || xml.documentElement.localName !== 'tt') fail('TTML 文档解析失败');
    const role = el => [...el.attributes].find(a => a.localName === 'role')?.value.split(/\s+/) || [];
    function collect(node, result, kind = 'orig', depth = 0) {
      if (depth > 100) fail('TTML 嵌套层数过多');
      for (const child of node.childNodes) {
        if (child.nodeType === 3 || child.nodeType === 4) result[kind] += child.nodeValue;
        else if (child.nodeType === 1) {
          const roles = role(child);
          if (roles.some(r => /^x-roman(?:ization)?$/.test(r))) continue;
          if (child.localName === 'br') { result[kind] += ' '; continue; }
          const trans = roles.includes('x-translation');
          if (trans && result.trans.trim()) {
            notes.add('TTML 同段含多条翻译，已用空格分隔');
            result.trans += ' ';
          }
          collect(child, result, trans ? 'trans' : kind, depth + 1);
        }
      }
    }
    const cues = [];
    for (const p of elements(xml, 'p')) {
      const result = { orig: '', trans: '' };
      collect(p, result);
      const text = compact(result.orig);
      if (!text && !result.trans.trim()) continue;
      const start = p.getAttribute('begin') || elements(p, 'span').find(n => n.hasAttribute('begin'))?.getAttribute('begin');
      if (!start || !text) fail('TTML 段落缺少开始时间或原文');
      let ms = clock(start);
      for (let parent = p.parentElement; parent; parent = parent.parentElement) {
        if (parent.getAttribute('timeContainer') === 'seq') fail('不支持顺序时间容器，请先转为绝对时间');
        if (parent.hasAttribute('begin')) ms = validMs(ms + clock(parent.getAttribute('begin')));
      }
      cues.push({ ms, text, translation: compact(result.trans) });
    }
    return cues;
  }

  function parse(name, text, mode = 'auto') {
    const raw = normalized(text).trim();
    if (!raw || raw.length > limit) fail('文件为空或过大');
    const inputLines = raw.split('\n');
    if (inputLines.length > MAX_LINES || inputLines.some(s => s.length > 65536)) fail('文件超过 2 万行或单行过长');
    const notes = new Set();
    let ext = name.split('.').pop().toLowerCase();
    if (ext === 'txt' || !name.includes('.')) {
      if (/^(?:WEBVTT|.*-->)/m.test(raw)) ext = 'srt';
      else if (/^\s*Dialogue:/im.test(raw)) ext = 'ass';
      else if (/^(?:<\?xml|<(?:\w+:)?tt\b)/i.test(raw)) ext = 'ttml';
      else if (/^\s*\[(?:\d+:|offset:|ar:|ti:|by:)/im.test(raw)) ext = 'lrc';
      else {
        const plain = raw.split('\n').map(s => s.trim()).filter(Boolean);
        if (plain.length !== count(raw)) notes.add('纯文本已去掉空行，请核对对应关系');
        return { plain, orig: [], trans: [], notes: [...notes] };
      }
    }
    let cues;
    switch (ext) {
      case 'lrc': cues = pairRows(timeline(raw, notes), mode, notes); break;
      case 'vtt': case 'srt': cues = subtitles(raw, mode, notes); break;
      case 'ass': case 'ssa': cues = ass(raw, mode, notes); break;
      case 'ttml': case 'xml': cues = ttml(raw, notes); break;
      default: fail('不支持此文件类型，请使用 LRC、SRT、VTT、ASS、SSA、TTML、XML 或 TXT');
    }
    if (cues.length > MAX_LINES) fail('字幕条数过多');
    const orig = [], trans = [];
    if (cues.some((c, i) => i && c.ms < cues[i - 1].ms)) notes.add('已按时间排序');
    for (const { ms, text, translation } of cues.sort((a, b) => a.ms - b.ms)) {
      if (!text) { notes.add('已清理空字幕'); continue; }
      if (orig.at(-1)?.ms === ms) fail(stamp(ms) + ' 有重叠字幕，请先合并同时间事件');
      orig.push({ ms, text });
      if (translation) trans.push({ ms, text: translation });
    }
    if (!orig.length) fail('未解析出有效歌词，未写入任何内容');
    return { orig, trans, plain: [], notes: [...notes] };
  }

  function uniqueRows(text, keepEmpty = false) {
    const rows = timeline(text, new Set(), keepEmpty);
    for (let i = 1; i < rows.length; i++) {
      if (rows[i].ms === rows[i - 1].ms) fail(stamp(rows[i].ms) + ' 在同一栏出现多次，请先合并');
    }
    return rows;
  }

  function templateRows(template) {
    // 混合模板中的空标签是间奏。整栏都是空标签时，保留每个待填位置。
    const filled = uniqueRows(template);
    return filled.length ? filled : uniqueRows(template, true);
  }

  function align(lines, template) {
    const rows = templateRows(template);
    if (!rows.length) fail('没有可套用的时间轴，请先导入原文');
    if (lines.length !== rows.length) fail(`原文模板 ${rows.length} 行，纯文本 ${lines.length} 行。行数不同，未截断或补空`);
    return rows.map((r, i) => stamp(r.ms) + lines[i]).join('\n');
  }

  function diff(original, translated) {
    const orig = templateRows(original), trans = uniqueRows(translated);
    const byTime = new Map(orig.map(r => [r.ms, r]));
    const values = new Map(trans.map(r => [r.ms, r.text]));
    const missing = orig.filter(r => !values.has(r.ms));
    const extra = trans.filter(r => !byTime.has(r.ms));
    const line = r => `第 ${r.line} 行 ${stamp(r.ms)}`;
    const issues = [];
    if (missing.length) issues.push(`缺译 ${missing.length} 处，原文 ${missing.slice(0, 5).map(line).join('、')}`);
    if (extra.length) issues.push(`译文多出或错位 ${extra.length} 处，译文 ${extra.slice(0, 5).map(line).join('、')}`);
    return { orig, trans, values, issues, summary: `原文 ${orig.length} 行 · 有效译文 ${trans.length} 行` };
  }

  function exportText(original, translated, ext) {
    const { orig, values, trans } = diff(original, translated);
    if (!orig.length || !orig.some(r => r.text)) fail('当前没有可导出的原文时间轴');
    const times = new Set(orig.map(r => r.ms));
    if (trans.some(r => !times.has(r.ms))) fail('存在找不到原文的译文时间，请先校对，避免导出丢行');
    return orig.map(({ ms, text }, i) => {
      const tr = values.get(ms);
      if (ext === 'lrc') return stamp(ms) + text + (tr ? '\n' + stamp(ms) + tr : '');
      const end = orig[i + 1]?.ms ?? ms + 3000;
      return `${i + 1}\n${stamp(ms, true)} --> ${stamp(end, true)}\n${text}${tr ? '\n' + tr : ''}`;
    }).join(ext === 'lrc' ? '\n' : '\n\n') + '\n';
  }

  function transform(text, fn) {
    if (/^\s*\[offset:/im.test(text) || /<\d+:\d{2}/.test(text)) fail('请先导入文件以应用 offset 或转换逐字时间');
    const map = new Map();
    const output = normalized(text).split('\n').map(line => {
      const head = line.trimStart().match(prefix)?.[0];
      if (!head) {
        if (/^\s*\[\d+:/.test(line)) fail('原时间标签有误，请先校对');
        return line;
      }
      const changed = head.replace(tag, (...args) => {
        const before = fromTag(...args), after = validMs(fn(before));
        if (map.has(after) && map.get(after) !== before) fail('调整后时间将重叠，请减小调整幅度');
        map.set(after, before);
        return stamp(after);
      });
      return line.replace(head, changed);
    }).join('\n');
    return output;
  }

  // 只提示需要人工确认的内容，不代替平台审核，不改词。
  function review(text, label) {
    const warnings = [];
    const checks = [
      [/https?:\/\/|www\.|加群|微信公众号|求关注|QQ\s*群/i, '可能含外链或推广信息'],
      [/\b(?:fuck(?:ing|ed)?|shit|bitch)\b|操你|傻逼|他妈的/i, '含粗口，请对照原词与投稿规范'],
      [/^\s*纯音乐[，, ]*请欣赏[。！!]?\s*$/, '是纯音乐占位提示，请核实是否需要填写歌词'],
      [/^\s*[(（].*(?:verse\s*\d|solo|独奏|第.+段|泛音|呼麦|хөөмий|хархираа)|呼麦起调|待补|待译|未听清/i, '可能是段落注记或占位内容，请核对是否为实际演唱文字'],
      [credit, '署名请与词曲资料核对']
    ];
    if (label === '译文' && /^\s*[=\-_.。?？!！]{1,3}\s*$/.test(text)) {
      warnings.push('译文仅为无效占位字符（如“=”），若已锁定可前往歌词报错页申请替换');
    }
    const lines = text.split('\n');
    for (const [re, message] of checks) {
      const matches = [];
      lines.forEach((l, i) => { if (re.test(l.replace(prefix, ''))) matches.push(i + 1); });
      if (matches.length) warnings.push(`${label}第 ${matches.slice(0, 6).join('、')} 行${matches.length > 6 ? '等' : ''}${message}`);
    }
    return warnings;
  }

  const translationName = /(?:^|[ ._-])(?:trans(?:lation)?|zh(?:-?cn)?|cn|chs)(?:[ ._-]|$)|译|翻譯|中文/i;
  const originalName = /(?:^|[ ._-])orig(?:inal)?(?:[ ._-]|$)|原文|原词|原詞/i;
  function arrange(files, mode, locked, order) {
    if (mode === 'orig' && locked) fail('原文已锁定，未改写译文');
    const notes = files.flatMap(f => f.notes);
    const source = f => f.plain.length ? f.plain.join('\n') : lrcText(f.orig);
    const translation = f => f.plain.length ? f.plain : lrcText(f.trans.length ? f.trans : f.orig);
    if (files.length === 2) {
      if (mode !== 'auto' || files.some(f => f.trans.length)) fail('双文件模式只接受一份单语原文和一份单语译文，请使用自动导入');
      const score = f => Number(translationName.test(f.name)) - Number(originalName.test(f.name));
      let [a, b] = files;
      if (order === 'reverse' || (order === 'auto' && score(a) > score(b))) [a, b] = [b, a];
      notes.push(`原文文件 ${a.name}${locked ? '（已锁定，跳过）' : ''}，译文文件 ${b.name}。若顺序错误，请在选项中更改`);
      return { original: locked ? null : source(a), translated: translation(b), notes };
    }
    const f = files[0];
    if (mode === 'trans' || locked) return { original: null, translated: translation(f), notes };
    return { original: source(f), translated: mode === 'auto' && f.trans.length ? lrcText(f.trans) : null, notes };
  }

  function plan(input, current) {
    const { original, translated } = input;
    const notes = new Set(input.notes);
    const base = original ?? current[0];
    let t = translated;
    const timed = timedText(base);
    if (Array.isArray(t)) {
      if (timed) t = align(t, base);
      else if (timedText(current[1])) t = align(t, current[1]);
      else if (base && count(base) === t.length) { t = t.join('\n'); notes.add('原文无时间轴，按行导入纯文本'); }
      else fail('缺少时间模板，或纯文本原译行数不同，未写入');
    }
    const other = t ?? current[1] ?? '';
    if (original !== null) review(original, '原文').forEach(n => notes.add(n));
    if (t !== null) review(t, '译文').forEach(n => notes.add(n));
    let summary = `原文 ${count(base)} 行 · 译文 ${count(other)} 行`;
    let realigned = null;
    if (base && other && timed && timedText(other)) {
      // 网易云要求左侧原词中的空时间轴行在右侧译文中同样存在，且逐字比对时间标签精度（如 [00:49.50] 与 [00:49.500] 不可混用）
      if (original === null && t !== null) {
        try {
          const origAll = uniqueRows(base, true);
          const origRaw = new Map();
          for (const r of origAll) {
            if (/^\[\d+:\d{2}\.\d{1,3}\]$/.test(r.raw || '')) origRaw.set(r.ms, r.raw);
          }
          const emptyOrig = origAll.filter(r => !r.text);
          const curTrans = uniqueRows(t, true);
          const curSet = new Set(curTrans.map(r => r.ms));
          const missingEmpty = emptyOrig.filter(r => !curSet.has(r.ms));
          const merged = missingEmpty.length ? [...curTrans, ...missingEmpty].sort((a, b) => a.ms - b.ms) : curTrans;
          const adapted = merged.map(r => (origRaw.get(r.ms) || stamp(r.ms)) + r.text).join('\n');
          if (adapted !== t) t = adapted;
          if (missingEmpty.length) notes.add(`已自动补齐原词中的 ${missingEmpty.length} 行空时间轴以通过网易云校验`);
        } catch { /* 由下方 diff 统一报错 */ }
      }
      const result = diff(base, t ?? other);
      summary = result.summary;
      result.issues.forEach(n => notes.add(n));
      if (t !== null && result.issues.length && result.orig.length && result.orig.length === result.trans.length) {
        realigned = align(result.trans.map(r => r.text), base);
      }
    } else if (other && base && timed !== timedText(other)) notes.add('原译只有一栏带时间轴，无法按时间对应');
    else if (other && base && count(base) !== count(other)) notes.add('原译行数不同，请核对');
    else if (!base && other) notes.add('缺少原文，暂时无法核对译文时间');
    return { text: [original, t], notes: [...notes], summary, realigned };
  }

  // Quill 的 getText 始终包含结尾换行。不要用 DOM、execCommand 或 api 来源代替用户事件。
  function quill(editor) {
    const container = editor.closest('.ql-container');
    const matches = q => q && (!q.root || q.root === editor) && typeof q.setText === 'function' && typeof q.getText === 'function';
    if (matches(container?.__quill)) return container.__quill;
    for (const el of [editor, container, editor.closest('.quill'), container?.parentElement]) {
      if (!el) continue;
      const key = Object.keys(el).find(k => /^__react(?:Fiber|InternalInstance)\$/.test(k));
      let fiber = key && el[key];
      for (let i = 0; fiber && i < 24; i++, fiber = fiber.return) {
        const sn = fiber.stateNode;
        if (typeof sn?.getEditor === 'function') {
          try {
            const q = sn.getEditor();
            if (matches(q)) return q;
          } catch { /* ReactQuill 可能还在挂载 */ }
        }
        if (matches(sn?.editor)) return sn.editor;
      }
    }
    return null;
  }

  const lockSelector = '.ql-disabled,.editorWrapperDisabled,.lyricEditsDisabled,[aria-disabled="true"],[inert]';
  function field(el) {
    const q = quill(el);
    const locked = el.getAttribute('contenteditable') === 'false' || !!el.closest(lockSelector) || q?.isEnabled?.() === false;
    const read = () => q ? normalized(q.getText()).replace(/\n$/, '')
      : [...el.querySelectorAll('p')].map(p => p.textContent).join('\n') || el.textContent;
    return { el, q, locked, read };
  }

  const labels = ['原文', '译文'];
  function writable(f, i) {
    if (!f || f.locked) fail(labels[i] + '栏缺失或已锁定');
    if (!f.q) fail('无法访问 Quill，请等待页面加载或检查脚本管理器的页面环境和 CSP');
  }

  function sameField(a, b) {
    return a?.el === b?.el && a?.q === b?.q && a?.locked === b?.locked;
  }

  function freeze(fields) {
    return fields.map(f => ({ ...f, text: f.read() }));
  }

  function unchanged(before, now, allowAdd = false) {
    if ((!allowAdd && before.length !== now.length) || before.some((a, i) => !sameField(a, now[i]) || a.text !== now[i].read())) {
      fail('编辑器、锁定状态或文字已变化，请重新操作');
    }
  }

  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  function write(f, text) {
    // Quill 会把末尾的一个换行当作自身的文档结束符。
    f.q.setText(text.endsWith('\n') ? text + '\n' : text, 'user');
  }

  async function commit(get, before, values) {
    unchanged(before, get());
    const indexes = [];
    values.forEach((value, i) => {
      if (value == null) return;
      writable(before[i], i);
      if (value !== before[i].text) indexes.push(i);
    });
    if (!indexes.length) fail('文字与当前内容相同，未修改');
    const written = [];
    try {
      for (let idx = 0; idx < indexes.length; idx++) {
        const i = indexes[idx];
        const f = get()[i];
        if (!sameField(before[i], f) || f.read() !== before[i].text) fail(labels[i] + '栏在写入前发生变化');
        writable(f, i);
        written.push(i);
        write(f, values[i]);
        if (f.read() !== values[i]) fail(labels[i] + '栏写入后回读不一致');
        // 网易云 p__song.js 中 handleLyricChange / handleTLyricChange 均用 setTimeout 回调父组件 onChange({ ...O, ... })；
        // 若同一事件循环内连写两栏，第二个回调会拿到旧闭包 O 覆盖掉前一栏状态。必须等待父组件完成一次重渲染再写下一栏。
        if (idx + 1 < indexes.length) await pause(140);
      }
      await pause(140);
      const after = freeze(get());
      if (after.length !== before.length || before.some((b, i) => !sameField(b, after[i]) || after[i].text !== (values[i] ?? b.text))) {
        fail('重渲染后内容或锁定状态发生变化');
      }
      return { after, restore: before.map((f, i) => indexes.includes(i) ? f.text : null), indexes };
    } catch (err) {
      let partial = false;
      for (const i of written.reverse()) {
        try {
          const f = get()[i];
          if (!sameField(before[i], f)) { partial = true; continue; }
          if (f.read() === before[i].text) continue;
          if (f.read() !== values[i]) { partial = true; continue; }
          write(f, before[i].text);
          if (f.read() !== before[i].text) partial = true;
          await pause(140);
        } catch { partial = true; }
      }
      fail(err.message + (partial ? '。未能完整恢复，请勿提交，先逐栏核对' : '。已核对并恢复本次改动'));
    }
  }

  const textFields = {
    transName: ['翻译名', '译名'], subTitle: ['副标题'], company: ['发行公司'],
    publishTime: ['发行时间', '发行日期'], source: ['资料来源'], remark: ['补充备注', '备注']
  };
  const tagFields = { language: '语种', artists: '艺人', lyricists: '作词', composers: '作曲', arrangers: '编曲' };
  const wikiName = /\.wiki\.json$/i;
  function parseWiki(text, songId) {
    let obj;
    try { obj = JSON.parse(text); } catch { fail('.wiki.json 格式错误，请检查 JSON 语法'); }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) fail('元信息必须是 JSON 对象');
    if ('songId' in obj) {
      const id = obj.songId;
      if (!(typeof id === 'string' || Number.isSafeInteger(id)) || !/^\d+$/.test(String(id)) || String(id) !== songId) {
        fail('元信息 songId 与当前歌曲 ' + songId + ' 不匹配，本次导入已拦截');
      }
    }
    const result = {};
    function clean(value, key) {
      if (typeof value !== 'string' || /[\0-\x08\x0b\x0c\x0e-\x1f]/.test(value)) fail('元信息字段异常：' + key);
      return normalized(value).trim();
    }
    for (const key of [...Object.keys(textFields), 'coverType', 'importMode', 'lyricFile']) {
      if (obj[key] != null) result[key] = clean(obj[key], key);
    }
    for (const key of Object.keys(tagFields)) {
      if (obj[key] == null) continue;
      const list = Array.isArray(obj[key]) ? obj[key] : [obj[key]];
      if (list.length > 100) fail('元信息标签过多：' + key);
      result[key] = [...new Set(list.map(s => clean(s, key)).filter(Boolean))];
    }
    return result;
  }

  // 百科的控件 ID 和 JSON 字段名并非一一同名。副标题实际为联想框，日期为只读选择器。
  const formIds = { subTitle: 'songSubTitle', remark: 'notes', coverType: 'originalCover' };
  const textSelector = 'textarea,input:not([type]),input[type="text"],input[type="url"]';
  const radioSelector = 'input[type="radio"]';
  const unavailable = el => el.disabled || el.readOnly || el.matches(':disabled') ||
    !!el.closest('[hidden],[inert],[aria-hidden="true"],[aria-disabled="true"],[role="combobox"],[role="listbox"],.ant-select,.ant-picker');
  const labelText = text => text.replace(/[\s*＊:：]/g, '');

  function radioSelected(radios) {
    const selected = [...document.querySelectorAll('input[type="radio"]:checked')];
    return radios.some(el => el.checked || (el.name && selected.some(r => r.name === el.name && r.form === el.form)));
  }

  // 只接受精确标签和唯一控件。宁可留空，也不按页面顺序猜测。
  function controls(key, names, selector) {
    const known = document.querySelectorAll('#' + (formIds[key] || key));
    if (known.length > 1) return [];
    if (known.length === 1) {
      const el = known[0];
      if (key === 'coverType') return [...el.querySelectorAll(radioSelector)];
      return el.matches('input,textarea') ? [el] : [];
    }
    const found = new Set();
    const add = el => { if (el?.matches(selector)) found.add(el); };
    for (const el of document.querySelectorAll(selector)) {
      if (names.includes(labelText(el.getAttribute('aria-label') || ''))) add(el);
    }
    for (const label of document.querySelectorAll('label,legend,span,div,dt,th,p')) {
      if (label.childElementCount > 4 || !names.includes(labelText(label.textContent))) continue;
      if (label.control) { add(label.control); continue; }
      const row = label.closest('.ant-form-item,fieldset,tr,.form-item') || label.parentElement;
      if (!row || row.matches('form,main,body') || row.querySelector('.editors-wrapper')) continue;
      row.querySelectorAll(selector).forEach(add);
    }
    return [...found];
  }

  function fillWiki(data, guard) {
    const report = [], verify = [];
    for (const [key, names] of Object.entries(textFields)) {
      const value = data[key];
      if (!value) continue;
      guard();
      const list = controls(key, names, textSelector);
      const el = list[0], name = names[0];
      if (list.length !== 1) { report.push(name + '未找到唯一文本框'); continue; }
      if (el.value !== '') { report.push(name + '已有值，保留'); continue; }
      if (!el.matches(textSelector) || el.hasAttribute('aria-autocomplete') || el.hasAttribute('list') || el.closest('[role="combobox"],.ant-select')) {
        report.push(name + '需手动选择'); continue;
      }
      if (unavailable(el)) { report.push(name + '只读或禁用，已跳过'); continue; }
      if ((el.tagName === 'INPUT' && value.includes('\n')) || (el.maxLength >= 0 && value.length > el.maxLength)) {
        report.push(name + '格式或长度不符，未填'); continue;
      }
      const proto = el.tagName === 'INPUT' ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      verify.push([name, () => el.isConnected && el.value === value]);
    }
    if (data.coverType) {
      guard();
      const radios = controls('coverType', ['原/翻唱', '原唱/翻唱', '原翻唱', '翻唱类型'], radioSelector);
      const matches = radios.filter(el => [...el.labels].some(l => labelText(l.textContent) === data.coverType));
      if (radioSelected(radios)) report.push('原/翻唱已有值，保留');
      else if (matches.length === 1 && !unavailable(matches[0])) {
        const radio = matches[0];
        radio.click();
        verify.push(['原/翻唱', () => radio.isConnected && radio.checked]);
      } else report.push('原/翻唱未匹配，未填');
    }
    return () => {
      const ok = [];
      for (const [name, read] of verify) {
        if (read()) ok.push(name);
        else report.push(name + '回读不符，请手动核对');
      }
      if (ok.length) report.unshift('已填并回读 ' + ok.join('、'));
      return report;
    };
  }

  const BAR = 'ncm-subtitle-importer-bar';
  const LINK = 'ncm-subtitle-wiki-link';
  // 只给当前挂载的编辑区加样式，保留原生 Quill、校验和添加/删除控件。
  const PAGE_CSS = `
    @media (max-width:1440px) {
      body:has([class*="nQrcode"]) .lyricEditorWrapper:has(> [data-ncm-editors]) {
        max-width:max(480px,min(100%,calc(100vw - 210px),calc(50vw + 330px)));
      }
    }
    .editors-wrapper[data-ncm-editors] {scroll-margin-block:60px 115px}
    .editors-wrapper[data-ncm-editors] .lyricEdits {border-top-left-radius:0;border-top-right-radius:0}
    .editors-wrapper[data-ncm-editors] .editorWrapper .quill,
    .editors-wrapper[data-ncm-editors] .editorWrapper .ql-editor,
    .editors-wrapper[data-ncm-editors] .editorWrapper .ql-container {width:100%!important;min-width:0;max-width:100%}
    .editors-wrapper[data-ncm-editors] .editorWrapper {min-width:0;--ncm-accent:#cd3136}
    .editors-wrapper[data-ncm-editors] .editorWrapper ~ .editorWrapper {--ncm-accent:#117d78}
    .editors-wrapper[data-ncm-editors] .editorWrapper:focus-within {box-shadow:inset 3px 0 var(--ncm-accent)}
    .editors-wrapper[data-ncm-editors] .lyricEdits .line {height:100%;background:#e4e6ea}
    .editors-wrapper[data-ncm-editors] .ql-editor {font-size:14px;line-height:1.6;padding-right:10px;scrollbar-width:thin;scrollbar-color:#c8cbd1 transparent}
    .editors-wrapper[data-ncm-editors] .ql-editor.ql-blank:before {content:"每行一句，填写歌曲演唱的原文";font-size:13px;color:#757982;font-style:normal;white-space:normal;right:24px;line-height:1.7}
    .editors-wrapper[data-ncm-editors] .editorWrapper ~ .editorWrapper .ql-editor.ql-blank:before {content:"按原文顺序填写译文，每行对应一句"}
    .editors-wrapper[data-ncm-editors] .ql-disabled .ql-editor.ql-blank:before {content:"此栏已锁定" !important}
    .editors-wrapper[data-ncm-editors] .tLyricBtn {background:#f2f9f8;color:#196f6d;border-color:#b0d4cf}
    .editors-wrapper[data-ncm-editors] .tLyricDelete:hover {color:#bd262d;background:#fff3f2}
    .editors-wrapper[data-ncm-editors] .ql-editor p {overflow-wrap:anywhere}
  `;
  const CSS = `
    :host{all:initial;display:block;margin:14px 0 0;font:13px/1.5 system-ui,"Microsoft YaHei",sans-serif;color:#222630;--edge:#e3e5ea;--muted:#646b78;--red:#ce2833}
    *{box-sizing:border-box} [hidden],output:empty{display:none!important}
    section{border:1px solid var(--edge);border-bottom:0;border-radius:12px 12px 0 0;background:#fff;container-type:inline-size}
    section.drag{outline:2px dashed var(--red);outline-offset:2px;background:#fff6f6}
    .row,.tools,.rail,.head,.primaryLine,.columns,.col,.colMain{display:flex;align-items:center;flex-wrap:wrap;gap:8px}
    .row{margin-top:10px}.row:first-child{margin-top:0}
    .tools{padding:14px 16px 12px;gap:10px 14px}
    .head{font-size:16px;font-weight:650;letter-spacing:.2px;gap:7px;margin-right:3px}
    .head svg{color:var(--red);width:21px;height:21px}
    .primaryLine{gap:7px}.rail{margin-left:auto;gap:3px}
    svg{width:16px;height:16px;flex:none;stroke:currentColor;stroke-width:1.8;fill:none;stroke-linecap:round;stroke-linejoin:round;pointer-events:none}
    button,input,select,textarea{background:#fff;border:1px solid #d9dce2;border-radius:7px;padding:6px 11px;color:inherit;font:inherit;max-width:100%}
    button,summary{display:inline-flex;align-items:center;justify-content:center;gap:5px;cursor:pointer;font-weight:500;white-space:nowrap;min-height:33px}
    select{cursor:pointer} button:enabled:hover,select:hover{border-color:#c76970;color:#b2212d}
    button:disabled{background:#f8f9fa;color:#959aa4;border-color:#eeeef1;cursor:default}
    button.primary:enabled{background:var(--red);color:white;border-color:var(--red);font-weight:600}
    button.primary:enabled:hover{background:#af1e28;color:white}
    summary{padding:6px 9px;color:#454e5d;border-radius:7px;list-style:none}
    summary::-webkit-details-marker{display:none}
    summary:after{content:"";border:solid currentColor;border-width:0 1.5px 1.5px 0;width:5px;height:5px;transform:rotate(45deg);margin:-3px 0 0 3px}
    details[open] summary:after{transform:rotate(225deg);margin:3px 0 0 3px}
    summary:hover,details[open] summary{background:#f0f2f5;color:#171e2b}
    summary.aiTab{border:1px solid #e2e5eb;background:#f8f9fb;color:#2c3442;padding:5px 10px}
    summary.aiTab:hover,details[open] summary.aiTab{background:#eef1f6;border-color:#cfd5df;color:#171e2b}
    .aiBadge{font-size:11px;line-height:1.2;padding:1px 6px;border-radius:99px;background:#fff;border:1px solid #dcdfe6;color:#646b78;font-weight:500}
    .aiBadge.ok{background:#eef8f4;border-color:#b7dfc9;color:#186047}
    .pureAlert{display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin:0 16px 10px;padding:8px 12px;border-radius:8px;background:#fff8eb;border:1px solid #f0d7a7;color:#7a4b0b;font-size:12.5px}
    .pureAlert span{flex:1;min-width:200px}
    .pureAlert button{min-height:27px;padding:3px 9px;font-size:12px}
    .aiHint{flex:1;min-width:220px;width:auto!important}
    .aiOpt{display:inline-flex;align-items:center;gap:5px;font-size:12px;color:#454e5d;cursor:pointer;white-space:nowrap}
    .rail details,.rail{display:contents}
    .tools details::details-content{display:contents}
    .tools details:not([open])>.tray{display:none}
    .tools details:first-child summary{margin-left:auto}
    .tray{order:4;width:100%;padding:12px 14px;border-radius:8px;background:#f7f8fa;overflow-wrap:anywhere}
    .guide{display:flex;align-items:center;flex-wrap:wrap;gap:5px 16px;margin:0 17px 12px;color:var(--muted);font-size:12px}
    .state{margin-left:auto}.state[data-alert=true]{color:#a3440c}
    .dim{color:var(--muted);font-size:12px}.tray .dim{margin:5px 0;overflow-wrap:anywhere}
    .columns{gap:0;flex-wrap:nowrap;border-top:1px solid var(--edge)}
    .col{flex:1;min-width:0;gap:6px 12px;padding:10px 16px;background:#fcf7f7;--accent:#bd2532;align-self:stretch}
    .col+.col{border-left:1px solid var(--edge);background:#f2f9f8;--accent:#126f6e}
    .columns.dual .col:first-child{flex:0 0 calc(50% - var(--gutter,14.5px))}
    .colMain{gap:6px 10px}.col strong{font-size:15px;letter-spacing:.2px;display:inline-flex;align-items:center;gap:8px}
    .col strong:before{content:"";width:4px;height:16px;border-radius:2px;background:var(--accent)}
    .col.active strong{color:var(--accent)}.col.active{box-shadow:inset 0 -2px var(--accent)}
    .col.locked{background:#f3f4f6;--accent:#606977}
    .col .stats,.col .mode{font-size:12px;color:#646b78;font-variant-numeric:tabular-nums}
    .col .mode{display:inline-flex;align-items:center;gap:4px}
    .col .mode svg{width:13px;height:13px}
    .col .mode:empty{display:none}.col.active .mode{color:var(--accent)}
    .col button{margin-left:auto;min-height:27px;padding:3px 9px;background:#ffffffbd;color:var(--accent);border-color:#00000015;font-size:12px}
    .col button+button{margin-left:0}
    .columns:not(.dual) .colMain{margin-right:auto}
    .columns:not(.dual) .col [data-action=trans]{color:#126f6e}
    .col button:disabled{display:none}
    .col [data-action=add]{margin-left:0;color:#126f6e}
    .col button:hover{border-color:currentColor;color:var(--accent)}
    output{display:block;margin:0 16px 12px;padding:8px 11px;background:#eef8f4;border-radius:6px;font-size:12px;color:#186047;overflow-wrap:anywhere;white-space:pre-line}
    output[data-level=error]{background:#fff0f0;color:#b00c12}output[data-level=warn]{background:#fff7eb;color:#884309}
    .preview{margin:0 16px 12px;border:1px solid #f1dfc0;border-radius:8px;padding:12px;overflow-wrap:anywhere}
    pre{max-height:170px;overflow:auto;margin:0;white-space:pre-wrap;font:13px/1.65 system-ui,sans-serif}
    input{width:96px}input[type=text]{width:145px}input[type=checkbox]{width:auto;accent-color:var(--red)}
    textarea{width:100%;min-height:64px;resize:vertical}
    button[data-copy]{white-space:normal;overflow-wrap:anywhere}
    .aiFields{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,275px),1fr));gap:8px;margin:10px 0}
    .aiFields label{display:flex;gap:6px;align-items:flex-start;background:white;border:1px solid var(--edge);border-radius:7px;padding:8px;white-space:pre-wrap;overflow-wrap:anywhere}
    .aiFields b{flex:none}.aiFields:empty{display:none}
    .aiFields a{display:block;color:#156296;text-decoration:underline;text-underline-offset:2px}
    .aiFields.results{display:block;max-height:220px;overflow:auto;background:white;padding:0 12px;border-radius:8px}
    .aiFields.results>div{padding:7px 0;border-bottom:1px solid var(--edge)}
    .aiFields.results button{float:right;margin:4px 0 4px 12px;font-size:12px}
    .aiFields.results pre{margin:10px 0}
    [data-action=aiConfig]{margin-left:auto}
    :focus-visible{outline:2px solid #185abc;outline-offset:2px}
    @container(max-width:840px){.tools{gap:7px}.tools details:first-child summary{margin-left:0}.col{padding:9px}.head{margin-right:auto}.rail:before{content:"";flex-basis:100%;height:0}.guide{margin-inline:10px}}
    @container(max-width:560px){.head{width:100%}.tools{padding:10px}.state{margin-left:0}.colMain{gap:4px}.col strong{font-size:14px}.col button{margin-left:0}.tools summary{font-size:12px;padding:4px}.primaryLine button{padding:5px 7px}.rail:before{display:none}}
  `;

  const icons = {
    wave: 'M3 10v4m4-9v14m5-17v20m5-15v10m4-7v4',
    upload: 'M12 16V3m-5 5 5-5 5 5M4 14v5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5',
    check: 'M20 12a8 8 0 1 1-4-7M9 11l3 3 9-10',
    undo: 'M8 5 3 10l5 5M3 10h10a7 7 0 0 1 7 7v2',
    clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 7v6l3 2',
    book: 'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14',
    star: 'M10 3C9 9 8 11 2 12c6 1 7 3 8 9 1-6 2-8 8-9-6-1-7-3-8-9ZM19 2v6m-3-3h6',
    more: 'M3 7h5m4 0h9M3 17h10m4 0h4M12 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0m5 10a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
    lock: 'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3'
  };
  function icon(el, key) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(svg.namespaceURI, 'path');
    path.setAttribute('d', icons[key]);
    svg.append(path);
    el.prepend(svg);
  }

  function node(parent, tagName, text = '', props = {}) {
    const el = document.createElement(tagName);
    el.textContent = text;
    Object.assign(el, props);
    parent.append(el);
    return el;
  }

  function panel(target) {
    const bar = document.createElement('div');
    bar.id = BAR;
    const root = bar.attachShadow({ mode: 'open' });
    node(root, 'style', CSS);
    const box = node(root, 'section');
    box.setAttribute('aria-label', '歌词文件导入与校对');
    const row = parent => node(parent, 'div', '', { className: 'row' });
    const buttons = {};
    function button(parent, key, label, primary = false) {
      const b = node(parent, 'button', label, { type: 'button', className: primary ? 'primary' : '' });
      b.dataset.action = key;
      buttons[key] = b;
      return b;
    }
    function select(parent, label, items) {
      const el = node(node(parent, 'label', label + ' '), 'select');
      for (const [value, text] of Object.entries(items)) node(el, 'option', text, { value });
      return el;
    }
    const tools = node(box, 'div', '', { className: 'tools' });
    const title = node(tools, 'strong', '歌词编辑', { className: 'head' });
    icon(title, 'wave');
    const actions = node(tools, 'div', '', { className: 'primaryLine' });
    icon(button(actions, 'auto', '选择文件', true), 'upload');
    icon(button(actions, 'check', '校对原译'), 'check');
    icon(button(actions, 'undo', '撤销'), 'undo');
    button(actions, 'retry', '一键重试', true).hidden = true;
    const rail = node(tools, 'div', '', { className: 'rail' });
    function drawer(name, symbol) {
      const details = node(rail, 'details');
      icon(node(details, 'summary', name), symbol);
      details.addEventListener('toggle', () => {
        if (details.open) for (const other of rail.querySelectorAll('details')) if (other !== details) other.open = false;
      });
      return node(details, 'div', '', { className: 'tray' });
    }
    const guide = node(box, 'div', '', { className: 'guide' });
    const hint = node(guide, 'span');
    const state = node(guide, 'span', '', { className: 'state' });
    const pureAlert = node(box, 'div', '', { className: 'pureAlert', hidden: true });
    const pureText = node(pureAlert, 'span');
    button(pureAlert, 'unpure', '取消纯音乐标记', true);
    button(pureAlert, 'copyReport', '复制报错模板');
    button(pureAlert, 'reportPage', '去歌词报错页');
    const accept = '.lrc,.srt,.vtt,.ass,.ssa,.ttml,.xml,.txt,.wiki.json';
    const file = node(box, 'input', '', { type: 'file', accept, hidden: true, multiple: true });
    const status = node(box, 'output');
    status.setAttribute('aria-live', 'polite');
    const preview = node(box, 'div', '', { className: 'preview', hidden: true });
    const sample = node(preview, 'pre');
    const confirmRow = row(preview);
    button(confirmRow, 'confirm', '确认写入', true);
    button(confirmRow, 'align', '按原文时间重新预览');
    button(confirmRow, 'cancel', '取消');
    const ai = drawer('AI 助手', 'star');
    const aiSummary = ai.previousElementSibling;
    aiSummary.className = 'aiTab';
    const aiBadge = node(aiSummary, 'span', '待配置', { className: 'aiBadge' });
    const timing = drawer('时间轴', 'clock');
    const meta = drawer('百科资料', 'book');
    const metaRow = row(meta);
    button(metaRow, 'wiki', '选择 .wiki.json');
    node(metaRow, 'span', '只补空项。点击下方标签复制，再去对应的联想框选择。', { className: 'dim' });
    const report = node(meta, 'div', '', { className: 'dim', hidden: true });
    const tags = node(meta, 'div');
    const aiTop = row(ai);
    node(aiTop, 'strong', '当前歌曲');
    const aiSong = node(aiTop, 'span', '', { className: 'dim' });
    aiSong.dataset.aiSong = '';
    button(aiTop, 'aiConfig', '配置 API');
    const aiActions = row(ai);
    button(aiActions, 'aiRun', '联网查资料', true);
    button(aiActions, 'aiCatalog', '多源查版本');
    button(aiActions, 'aiListen', '听当前歌对轴');
    button(aiActions, 'aiAudio', '本地音频对轴');
    button(aiActions, 'aiTranslate', 'AI 译当前原词');
    button(aiActions, 'aiComments', '热评参考');
    button(aiActions, 'aiSameSong', '搜站内同曲');
    const aiCtxRow = row(ai);
    const aiHint = node(aiCtxRow, 'input', '', { type: 'search', className: 'aiHint', placeholder: '可选：风格、语气或专有名词说明（如：口语化、保留专有名词）' });
    aiHint.dataset.aiHint = '';
    const aiCommentsOpt = node(aiCtxRow, 'label', '', { className: 'aiOpt' });
    const aiUseComments = node(aiCommentsOpt, 'input', '', { type: 'checkbox' });
    aiUseComments.dataset.aiComments = '';
    aiCommentsOpt.append('翻译/听歌参考热评');
    node(ai, 'div', '多源查版本、热评参考、搜站内同曲均免密钥；其余功能使用自配的兼容接口，不自动提交。', { className: 'dim' });
    const aiMessage = node(ai, 'div', '', { className: 'dim' });
    aiMessage.setAttribute('role', 'status');
    const aiFields = node(ai, 'div', '', { className: 'aiFields' });
    const aiApply = row(ai);
    button(aiApply, 'aiApply', '填入所选项', true);
    button(aiApply, 'aiDownload', '下载 LRC 草稿');
    button(aiApply, 'aiCancel', '放弃建议');
    aiApply.hidden = true;
    const settings = drawer('更多工具', 'more');
    const options = row(settings);
    const encoding = select(options, '编码', { auto: '自动', 'utf-8': 'UTF-8', gb18030: 'GBK / GB18030', 'utf-16le': 'UTF-16 LE', 'utf-16be': 'UTF-16 BE', big5: 'Big5' });
    const lines = select(options, '多行', { auto: '自动分辨', mono: '合并为单语', bi: '首行原文，其余译文' });
    const order = select(options, '双文件', { auto: '按文件名判断', normal: '原文在前', reverse: '译文在前' });
    const time = row(timing);
    const delta = node(node(time, 'label', '平移（秒） '), 'input', '', { type: 'number', step: '0.01', value: '0' });
    button(time, 'shift', '平移');
    const ratio = node(node(time, 'label', '时间倍率 '), 'input', '', { type: 'number', step: '0.001', min: '0.001', value: '1' });
    button(time, 'scale', '缩放');
    node(time, 'span', '正数延后，负数提前。只调整可编辑栏。', { className: 'dim' });
    const more = row(settings);
    button(more, 'copy', '复制原文');
    button(more, 'lrc', '导出 LRC');
    button(more, 'srt', '导出 SRT');
    button(more, 'notice', '定位发布须知');
    button(more, 'agree', '已阅读，勾选须知');
    const lookup = row(settings);
    const id = node(lookup, 'input', '', { type: 'text', inputMode: 'text', placeholder: '原曲 ID 或网易云链接' });
    id.setAttribute('aria-label', '原曲数字 ID');
    button(lookup, 'fetch', '读取站内歌词');
    node(lookup, 'span', '支持直接粘贴歌曲链接或数字 ID，只在点击时请求网易云。', { className: 'dim' });
    const columns = node(box, 'div', '', { className: 'columns' });
    const heads = ['原文歌词', '歌词译文'].map((name, i) => {
      const col = node(columns, 'div', '', { className: 'col' });
      const main = node(col, 'div', '', { className: 'colMain' });
      node(main, 'strong', name);
      const stats = node(main, 'span', '', { className: 'stats' });
      const mode = node(main, 'span', '', { className: 'mode' });
      button(col, i ? 'trans' : 'orig', '导入' + labels[i]);
      if (!i) button(col, 'add', '＋ 添加译文栏');
      return { col, stats, mode };
    });
    const pageStyle = node(document.head, 'style', PAGE_CSS);
    target.dataset.ncmEditors = 'on';
    target.before(bar);
    return { bar, root, box, buttons, state, status, preview, sample, file, accept, lines, encoding, order, delta, ratio, id, meta, report, tags,
      pageStyle, columns, heads, hint, ai, aiBadge, aiSong, aiHint, aiUseComments, aiFields, aiMessage, aiApply, pureAlert, pureText };
  }


  function routeOf(url) {
    const parsed = new URL(url);
    // g_iframe 形如 /wiki/song?songId=…&type=2#/st/wiki/song，ID 在真实查询串里。
    const loc = parsed.hash.startsWith('#/') && !parsed.hash.startsWith('#/st/wiki/song')
      ? new URL(parsed.hash.slice(1), parsed.origin) : parsed;
    const path = loc.pathname.replace(/\/$/, '');
    const wiki = path === '/wiki/song';
    const id = loc.searchParams.get(wiki ? 'songId' : 'id');
    return (wiki || path === '/song') && /^\d+$/.test(id || '') ? { wiki, id } : null;
  }

  function route() {
    const local = routeOf(location.href);
    if (window === window.top) return document.getElementById('g_iframe') ? null : local;
    try {
      if (window.frameElement?.id !== 'g_iframe') return null;
      const outer = routeOf(window.top.location.href);
      if (local && outer && (local.id !== outer.id || local.wiki !== outer.wiki)) return null;
      return local || outer;
    } catch { return null; }
  }

  function download(text, name) {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: name });
    try { a.click(); } finally { setTimeout(() => URL.revokeObjectURL(url), 5000); }
  }

  function extractSongId(raw) {
    const s = String(raw || '').trim();
    if (/^\d{1,19}$/.test(s)) return s;
    const m = s.match(/[?&#](?:id|songId)=(\d{1,19})(?:&|#|$)/i);
    return m ? m[1] : '';
  }

  async function lookupSong(rawId, parentSignal) {
    const id = extractSongId(rawId);
    if (!id) fail('请输入完整的数字歌曲 ID');
    const controller = new AbortController();
    const cancel = () => controller.abort();
    parentSignal.addEventListener('abort', cancel, { once: true });
    const timer = setTimeout(cancel, 12000);
    try {
      const res = await fetch(`/api/song/lyric?id=${id}&lv=1&tv=1`, { signal: controller.signal, mode: 'same-origin', redirect: 'error' });
      if (!res.ok) fail('站内请求失败 HTTP ' + res.status);
      const data = await res.json();
      if (data.code != null && data.code !== 200) fail('网易云未返回可用数据，代码 ' + data.code);
      const read = value => typeof value === 'string' && value.trim() ? normalized(value).trim() : null;
      const original = read(data.lrc?.lyric), translated = read(data.tlyric?.lyric);
      if (!original && !translated) fail('这首歌没有可读取的歌词');
      if ((original?.length || 0) + (translated?.length || 0) > limit) fail('站内歌词过大');
      return { original, translated, notes: ['请核对来源歌曲 ID ' + id + ' 和版本'] };
    } catch (e) {
      if (controller.signal.aborted) fail('请求超时或已取消');
      throw e;
    } finally {
      clearTimeout(timer);
      parentSignal.removeEventListener('abort', cancel);
    }
  }

  function mount(target, songId, key, locationKey) {
    const ui = panel(target);
    const cleanup = new Set();
    const controller = new AbortController();
    const { signal } = controller;
    let busy = false, undo = null, pending = null, picker = null, previous = [], retry = null;
    const waiting = '原文锁定且为空，可能正在审核或加载，暂时无法核对译文，请等待原文可见';
    const noTemplate = f => f?.locked && !f.el.textContent.trim() && !f.read().trim();
    const say = (message, level = '') => {
      ui.status.textContent = message;
      ui.status.dataset.level = level;
      ui.report.hidden = !ui.report.textContent || message.includes(ui.report.textContent);
    };

    function get() {
      if (signal.aborted || !target.isConnected || !ui.bar.isConnected || key !== locationKey() ||
          document.querySelector('.lyricEdits')?.closest('.editors-wrapper') !== target) fail('已切歌或页面已重建，本次操作取消');
      const els = [...target.querySelectorAll('.lyricEdits .ql-editor')];
      if (els.length > 2) fail('检测到多组编辑器，暂不写入');
      return els.map(field);
    }

    function clearPreview() {
      pending = null;
      ui.preview.hidden = true;
      ui.sample.textContent = '';
    }

    function songInfo() {
      const name = document.getElementById('songName')?.value?.trim() || '';
      const names = id => [...(document.getElementById(id)?.closest('.ant-select')?.querySelectorAll('.ant-select-selection-item') || [])]
        .map(el => el.textContent.trim()).filter(Boolean).join('、');
      const artist = names('artistSimpleVos');
      return {
        name, artist,
        query: [artist, name.replace(/\s*[(（\[].*$/, '')].filter(Boolean).join(' ').slice(0,600),
        song: ['网易云 ID ' + songId, name, artist, names('language')].filter(Boolean).join(' · ').slice(0,600)
      };
    }
    let aiRequest, aiTimer, suggestions;
    const aiDetails = ui.ai.closest('details');
    function identify() {
      const info = songInfo();
      ui.aiSong.textContent = info.song;
      ui.aiSong.dataset.query = info.query;
      ui.aiSong.dataset.songId = songId;
      try {
        const leftText = target.querySelector('.lyricEdits .ql-editor')?.textContent || '';
        const leftField = target.querySelector('.lyricEdits .ql-editor');
        const rawText = leftField ? field(leftField).read() : leftText;
        const rows = rawText ? timeline(rawText, new Set()).filter(r => r.text).map(({ ms, text }) => ({ ms, text })) : [];
        ui.aiSong.dataset.origLines = JSON.stringify(rows.slice(0, 1000));
      } catch { ui.aiSong.dataset.origLines = '[]'; }
    }
    aiDetails.addEventListener('toggle', () => {
      if (aiDetails.open && !aiRequest && !suggestions) identify();
    }, { signal });
    function resetAI(message = '') {
      clearTimeout(aiTimer);
      aiRequest = suggestions = null;
      ui.aiFields.replaceChildren();
      ui.aiFields.classList.remove('results');
      ui.aiApply.hidden = true;
      ui.aiMessage.textContent = message;
      ui.buttons.aiApply.hidden = false;
      ui.buttons.aiApply.textContent = '填入所选项';
      ui.buttons.aiDownload.hidden = true;
      identify();
    }
    const aiTasks = {
      aiConfig: '打开设置…',
      aiRun: '正在联网/多源检索并核对出处…',
      aiCatalog: '正在联查 Apple / MusicBrainz / Wikipedia…',
      aiListen: '正在拉取当前歌曲音频并转写翻译，请稍候…',
      aiAudio: '选择本地音频后将分段转写和翻译，请稍候…',
      aiTranslate: '正在按原时间轴逐句直译当前原文，请稍候…',
      aiComments: '正在读取网易云热评…',
      aiSameSong: '正在搜索网易云同曲其他版本…'
    };
    function requestAI(action) {
      if (aiRequest) return;
      if (!document.documentElement.hasAttribute('data-ncm-wiki-ai')) {
        ui.aiMessage.textContent = '未连接 AI 模块。油猴用户请确认已允许 GM_xmlhttpRequest，扩展用户请重新加载扩展并刷新页面。';
        return;
      }
      const song = ui.aiSong.textContent;
      resetAI();
      const needsBefore = action === 'aiAudio' || action === 'aiListen' || action === 'aiTranslate';
      aiRequest = { action, song, before: needsBefore ? freeze(get()) : null };
      ui.aiMessage.textContent = aiTasks[action];
      aiTimer = setTimeout(() => {
        resetAI('没有收到 AI 模块响应。请重新加载扩展或刷新页面后重试。');
        refresh();
      }, action === 'aiConfig' ? 5000 : (action === 'aiAudio' || action === 'aiListen') ? 480000 : 120000);
    }
    function sourceLink(parent, text, raw) {
      let url;
      try { url = new URL(raw); } catch { return; }
      if (!/^https?:$/.test(url.protocol) || url.username || url.password) return;
      node(parent, 'a', text || url.hostname, { href: url.href, target: '_blank', rel: 'noopener noreferrer', title: url.href });
    }
    function showCatalog(releases, netease) {
      const { name, artist, song } = songInfo();
      const norm = str => String(str || '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
      const exact = r => norm(r.title) === norm(name) && (!r.artist || norm(r.artist) === norm(artist));
      const ordered = releases.slice(0,60).sort((a,b) => Number(exact(b)) - Number(exact(a)));
      ui.aiFields.classList.add('results');
      for (const r of ordered) {
        const line = node(ui.aiFields, 'div');
        const use = node(line, 'button', '预览资料', { type: 'button' });
        use.addEventListener('click', () => {
          if (songInfo().song !== song) return resetAI('当前歌曲已变化，请重新查询。');
          resetAI();
          const data = { source: r.url, remark: [r.provider, r.artist, r.title, r.album].filter(Boolean).join(' · ') };
          if (r.artist) data.artists = [r.artist];
          if (r.company) data.company = r.company;
          if (exact(r) && /^\d{4}-\d{2}-\d{2}$/.test(r.date)) data.publishTime = r.date;
          showSuggestions({ song }, { data, evidence: { artists: r.url, company: r.url, remark: r.url, publishTime: r.url } });
          if (!exact(r)) {
            for (const c of suggestions.choices) c.selected.checked = false;
            ui.aiMessage.textContent = '与当前曲名或艺人不完全一致，已取消全部勾选。请先核对版本。';
          }
        });
        const badge = r.provider ? '[' + r.provider + '] ' : '';
        sourceLink(line, badge + [r.artist, r.title].filter(Boolean).join(' · '), r.url);
        const dur = r.durationMs ? Math.floor(r.durationMs / 60000) + ':' + String(Math.floor((r.durationMs % 60000) / 1000)).padStart(2, '0') : '';
        node(line, 'span', [r.album, r.date, dur].filter(Boolean).join(' · '), { className: 'dim' });
      }
      const neTip = netease?.durationMs ? '（本曲时长 ' + Math.floor(netease.durationMs / 60000) + ':' + String(Math.floor((netease.durationMs % 60000) / 1000)).padStart(2, '0') + (netease.company ? ' · ' + netease.company : '') + '）' : '';
      ui.aiMessage.textContent = '多源曲库返回 ' + ordered.length + ' 条' + neTip + '，高匹配 ' + ordered.filter(exact).length + ' 条。点击标题核对版本，不自动填写。';
    }
    function showAudio(request, result) {
      if (!Array.isArray(result.rows) || !result.rows.length || result.rows.length > 1000) fail('没有可用的时间片段');
      const bilingual = !result.warning;
      const transOnly = !!result.transOnly;
      const rows = result.rows.map((r, i, a) => {
        if (!Number.isSafeInteger(r.ms) || r.ms < 0 || (i && r.ms <= a[i-1].ms)) fail('转写时间异常');
        const safe = text => {
          if (typeof text !== 'string' || !text.trim() || /[\n\r\0]/.test(text) || prefix.test(text.trim())) fail('转写内容异常');
          return text.trim();
        };
        return { ms: validMs(r.ms), text: safe(r.text), translation: bilingual ? safe(r.translation) : null };
      });
      const lrc = rows.flatMap(r => transOnly ? [stamp(r.ms) + r.translation] : [stamp(r.ms) + r.text, ...(bilingual ? [stamp(r.ms) + r.translation] : [])]).join('\n');
      suggestions = { ...request, lrc, rows, bilingual, transOnly };
      ui.aiFields.classList.add('results');
      node(ui.aiFields, 'pre', lrc);
      const [orig, trans] = get();
      const locked = !orig || noTemplate(orig) || (transOnly ? !!trans?.locked : (orig.locked && (!bilingual || trans?.locked)) || (bilingual && trans?.locked));
      ui.aiMessage.textContent = transOnly
        ? '已按左栏原时间轴生成 ' + rows.length + ' 句中文译文草稿，请核对后导入。' + (locked ? '当前译文栏不可写，可下载草稿。' : '')
        : (result.warning || '已生成 ' + rows.length + ' 段双语草稿。') + ' 片段起点来自转写服务，请逐句听校。' + (locked ? '当前不可写，可下载草稿。' : '');
      ui.buttons.aiDownload.hidden = false;
      ui.buttons.aiApply.hidden = locked;
      ui.buttons.aiApply.textContent = (transOnly || orig?.locked) ? '预览导入译文' : '预览导入歌词';
      ui.aiApply.hidden = false;
    }
    function showSuggestions(request, result) {
      const values = parseWiki(JSON.stringify(result.data), songId);
      const choices = [];
      const names = { ...Object.fromEntries(Object.entries(textFields).map(([k, v]) => [k, v[0]])),
        coverType: '原/翻唱', ...tagFields };
      for (const [key, label] of Object.entries(names)) {
        const value = values[key];
        if (!value?.length) continue;
        const line = node(ui.aiFields, 'label');
        const selected = node(line, 'input', '', { type: 'checkbox', checked: true });
        node(line, 'b', label + (tagFields[key] ? '标签' : ''));
        const content = node(line, 'span', Array.isArray(value) ? value.join('、') : value);
        if (result.evidence?.[key]) sourceLink(content, '', result.evidence[key]);
        choices.push({ key, value, selected });
      }
      if (!choices.length) fail('未找到可核对的建议。');
      suggestions = { ...request, choices };
      ui.aiApply.hidden = false;
      ui.aiMessage.textContent = '请点出处核对版本。已有值和只读项会跳过，联想项仅生成复制标签。';
    }
    function showComments(comments) {
      if (!Array.isArray(comments) || !comments.length) fail('当前歌曲暂无可参考的热评');
      ui.aiFields.classList.add('results');
      for (const c of comments) {
        const line = node(ui.aiFields, 'div');
        const cite = node(line, 'button', '引用到提示', { type: 'button' });
        cite.addEventListener('click', () => {
          const prev = ui.aiHint.value.trim();
          const add = c.content.slice(0, 120);
          ui.aiHint.value = (prev ? prev + '；' + add : add).slice(0, 300);
          ui.aiMessage.textContent = '已将该条热评加入风格/背景提示（仅作翻译参考）。';
        });
        node(line, 'b', (c.relevant ? '[相关] ' : '') + (c.user || '热评') + ' · ' + c.likes + '赞 ');
        node(line, 'span', c.content);
      }
      ui.aiMessage.textContent = '已读取 ' + comments.length + ' 条热评（含歌词/翻译线索已置顶），可点“引用到提示”或勾选“翻译/听歌参考热评”。';
    }
    function showSameSongs(songs) {
      if (!Array.isArray(songs) || !songs.length) fail('未找到其他同名或重制版本');
      ui.aiFields.classList.add('results');
      for (const s of songs) {
        const line = node(ui.aiFields, 'div');
        const pull = node(line, 'button', '读取该版歌词', { type: 'button' });
        pull.addEventListener('click', () => {
          ui.id.value = s.id;
          aiDetails.open = false;
          run(() => act('fetch'));
        });
        const dur = s.durationMs ? Math.floor(s.durationMs / 60000) + ':' + String(Math.floor((s.durationMs % 60000) / 1000)).padStart(2, '0') : '';
        node(line, 'b', [s.name, s.artist].filter(Boolean).join(' · ') + ' ');
        node(line, 'span', ['ID ' + s.id, s.album, dur].filter(Boolean).join(' · '), { className: 'dim' });
      }
      ui.aiMessage.textContent = '找到 ' + songs.length + ' 个站内同曲版本（适合重制版/精选集快速对照旧版歌词，导入前会自动预览）。';
    }
    for (const action of Object.keys(aiTasks)) {
      ui.buttons[action].addEventListener('ncm-ai-result', e => {
        if (action !== aiRequest?.action) return;
        const request = aiRequest;
        try {
          get();
          const result = JSON.parse(e.detail);
          resetAI();
          if (result.error || result.status) { ui.aiMessage.textContent = result.error || result.status; return; }
          if (request.song !== songInfo().song) fail('曲目资料有变化，请重新查询');
          if (action === 'aiCatalog') return showCatalog(result.releases, result.netease);
          if (action === 'aiComments') return showComments(result.comments);
          if (action === 'aiSameSong') return showSameSongs(result.songs);
          if (action === 'aiAudio' || action === 'aiListen' || action === 'aiTranslate') return showAudio(request, result);
          showSuggestions(request, result);
        } catch (err) { resetAI(err.message); }
        finally { refresh(); }
      }, { signal });
    }


    function decorate(el, name, value) {
      if (!el || el.hasAttribute(name)) return;
      el.setAttribute(name, value);
      cleanup.add(() => { if (el.getAttribute(name) === value) el.removeAttribute(name); });
    }
    // 网易云给删除按钮预留右内边距。按比例计算中线，缩放时无须等待下一次尺寸观察回调。
    function sizeColumns() {
      const editor = target.querySelector('.lyricEdits');
      if (!editor) return;
      const pad = parseFloat(getComputedStyle(editor).paddingRight);
      if (Number.isFinite(pad)) ui.columns.style.setProperty('--gutter', Math.max(0, (pad - 1) / 2) + 'px');
    }
    function describe(fields, checkText) {
      const dual = fields.length === 2;
      if (dual !== ui.columns.classList.contains('dual')) {
        ui.columns.classList.toggle('dual', dual);
        if (dual) sizeColumns();
      }
      ui.heads[1].col.hidden = dual === false;
      const b = ui.buttons;
      if (!dual && b.trans.parentElement !== ui.heads[0].col) b.add.before(b.trans);
      if (dual && b.trans.parentElement !== ui.heads[1].col) ui.heads[1].col.append(b.trans);
      b.add.hidden = dual || !target.querySelector('.tLyricBtn,.tLyric [role="button"]');
      decorate(target.querySelector('.tLyricDelete'), 'title', '删除译文栏');
      const langBox = document.getElementById('language')?.closest('.ant-select');
      const itemLabel = el => (el.querySelector('.ant-select-selection-item-content') || el).textContent.trim();
      const langItems = [...(langBox?.querySelectorAll('.ant-select-selection-item') || [])].map(itemLabel);
      const language = langItems[0] || '';
      const isPure = langItems.some(t => t === '纯音乐' || t.startsWith('纯音乐'));
      const isMandarin = langItems.some(t => t === '国语');
      const canRemoveLang = !langBox?.classList.contains('ant-select-disabled') && !!langBox?.querySelector('.ant-select-selection-item-remove');
      const oText = fields[0]?.read()?.trim() || '';
      const tText = fields[1]?.read()?.trim() || '';
      const oBody = oText.split('\n').map(s => s.replace(prefix, '').trim()).filter(s => s && !credit.test(s) && !/^\[(?:by|ti|ar|al|offset):/i.test(s)).join('\n');
      const foreignChars = (oBody.match(/[A-Za-z\u00C0-\u024F\u0400-\u052F\u3040-\u30FF\uAC00-\uD7AF]/g) || []).length;
      const hanChars = (oBody.match(/[\u4E00-\u9FFF]/g) || []).length;
      const isWrongMandarin = !isPure && isMandarin && !!fields[1]?.locked && foreignChars >= 16 && hanChars * 5 < foreignChars;
      const garbageTrans = !!fields[1]?.locked && /^[=\-_.。?？!！]{1,3}$/.test(tText);
      const allLocked = !!(fields[0]?.locked && fields[1]?.locked);
      if (isPure) {
        ui.pureAlert.hidden = false;
        ui.buttons.unpure.textContent = '取消纯音乐标记';
        ui.buttons.unpure.hidden = !canRemoveLang;
        const oLines = oText ? oText.split('\n').filter(s => s.replace(prefix, '').trim()).length : 0;
        const tLines = tText ? tText.split('\n').filter(s => s.replace(prefix, '').trim()).length : 0;
        ui.pureText.textContent = oLines
          ? `检测到误标“纯音乐”：库内已隐藏 ${oLines} 行原文 / ${tLines} 行译文，点右侧取消纯音乐并改选正确语种即可恢复显示。`
          : '当前语种标为“纯音乐”导致歌词栏锁定；若该曲实际有人声，请先取消纯音乐再改选正确语种。';
      } else if (isWrongMandarin) {
        ui.pureAlert.hidden = false;
        ui.buttons.unpure.textContent = '取消国语误标';
        ui.buttons.unpure.hidden = !canRemoveLang;
        ui.pureText.textContent = '检测到非中文歌词被误标为“国语”导致译文栏锁定；点右侧取消“国语”并改选实际语种后提交，审核通过即可解锁译文。';
      } else if (garbageTrans || allLocked) {
        ui.pureAlert.hidden = false;
        ui.buttons.unpure.hidden = true;
        ui.pureText.textContent = garbageTrans
          ? '检测到译文栏被无效占位符占用并锁定，请复制报错模板后前往歌词报错页提交修正。'
          : '原文与译文栏均已锁定，如需纠错或补译可复制报错模板并前往歌词报错页提交。';
      } else {
        ui.pureAlert.hidden = true;
      }
      const hasAi = document.documentElement.hasAttribute('data-ncm-wiki-ai');
      const aiModel = document.documentElement.getAttribute('data-ncm-wiki-ai-model') || '';
      const badgeText = !hasAi ? '未连接' : aiModel ? aiModel.slice(0, 18) : '免密可用';
      if (ui.aiBadge.textContent !== badgeText) ui.aiBadge.textContent = badgeText;
      ui.aiBadge.classList.toggle('ok', hasAi && !!aiModel);
      const hint = fields[0]?.locked && fields[1]?.locked ? '两栏只读，可校对或导出已有歌词。' :
        noTemplate(fields[0]) ? '等待原文时间轴。' : fields[0]?.locked ? '保留原文时间，导入对应译文。' :
        fields[1]?.locked ? '译文只读，可编辑左侧原文。' : dual ? '左栏写原文，右栏写译文。每行对应一句，时间标签保持一致。' :
        '拖入 LRC、SRT 等文件，双语自动分栏。也可直接在下方逐行填写。';
      if (ui.hint.textContent !== hint) ui.hint.textContent = hint;
      fields.forEach((f, i) => {
        const { col, stats, mode } = ui.heads[i];
        const active = !f.locked && document.activeElement === f.el;
        const container = f.el.closest('.ql-container');
        decorate(container, 'role', 'group');
        decorate(container, 'aria-label', i ? '歌词译文，每行对应一句原文' : '原文歌词，每行一句');
        col.classList.toggle('active', active);
        col.classList.toggle('locked', f.locked);
        const state = f.locked ? '只读' : active ? '正在编辑' : '';
        if (mode.textContent !== state) {
          mode.textContent = state;
          if (f.locked) icon(mode, 'lock');
        }
        if (checkText) {
          const rows = f.read().split('\n').filter(s => s.replace(prefix, '').trim() && !/^\[(?:by|ti|ar|al|offset):/i.test(s));
          const info = [!i && language, rows.length + ' 行'].filter(Boolean).join(' · ');
          if (stats.textContent !== info) stats.textContent = info;
        }
      });
      if (!fields.length) ui.heads[0].stats.textContent = '';
    }

    function refresh(checkText = true) {
      if (signal.aborted) return;
      let fields;
      try { fields = get(); }
      catch (e) { say(e.message, 'error'); return; }
      if (previous.length !== fields.length || previous.some((f, i) => !sameField(f, fields[i]))) {
        if (pending || undo) say('编辑器或锁定状态已变化，上一步预览与撤销已失效', 'warn');
        clearPreview();
        undo = null;
        previous = fields;
      }
      const [o, t] = fields;
      describe(fields, checkText);
      const empty = noTemplate(o);
      const blocked = !o || empty || !!(o.locked && t?.locked);
      const lockText = !o ? '等待编辑器' : o.locked && t?.locked ? '原文与译文均已锁定' : empty ? waiting :
        o.locked ? '原文已锁定 · 仅导译文' : t?.locked ? '译文已锁定' : t ? '双栏可编辑' : '原文可编辑 · 可添加双语';
      const state = !blocked && fields.some(f => !f.locked && !f.q) ? '等待 Quill · 请检查页面环境' : lockText;
      if (ui.state.textContent !== state) ui.state.textContent = state;
      if (ui.state.dataset.alert !== String(blocked)) ui.state.dataset.alert = String(blocked);
      if (checkText && !busy && undo && undo.after.some((f, i) => f.text !== fields[i]?.read())) {
        const reverted = undo.job && undo.after.every((f, i) => {
          const current = fields[i]?.read();
          return current === f.text || current === undo.restore[i];
        });
        if (reverted) retry = undo.job;
        undo = null;
        say('回读后文字已变化，可能是手动修改或页面回滚。请勿提交，请重新校对，撤销已停用', 'error');
      }
      ui.buttons.retry.hidden = !retry;
      for (const [name, b] of Object.entries(ui.buttons)) {
        const readOnly = ['copy', 'lrc', 'srt', 'check', 'notice', 'agree', 'wiki', 'unpure', 'copyReport', 'reportPage'].includes(name) || name.startsWith('ai');
        const disabled = busy || (!!aiRequest && name.startsWith('ai')) || (blocked && !readOnly && name !== 'cancel') ||
          (name === 'orig' && !!o?.locked) || (name === 'trans' && !!t?.locked) || (name === 'undo' && !undo);
        if (b.disabled !== disabled) b.disabled = disabled;
      }
    }

    async function run(action) {
      if (busy || signal.aborted) return;
      const focus = ui.root.activeElement;
      busy = true;
      refresh();
      try { await action(); }
      catch (e) { if (!signal.aborted) say(e.message || String(e), 'error'); }
      finally {
        busy = false;
        refresh();
        // 禁用进行中的按钮会使 Edge 丢失键盘焦点。用户已移到别处时不要抢回。
        if (focus?.isConnected && document.activeElement === document.body && !focus.disabled && !focus.hidden) {
          focus.focus({ preventScroll: true });
        }
      }
    }

    async function bilingual(before) {
      if (before.length === 2) return before;
      const controls = [...target.querySelectorAll('.tLyricBtn, .tLyric button, .tLyric a, .tLyric [role="button"]')];
      if (!controls.length) controls.push(...target.querySelectorAll('.tLyric'));
      const button = controls.find(el => {
        const label = (el.textContent + (el.title || '') + (el.getAttribute('aria-label') || '')).trim();
        if (el.matches(':disabled,[aria-disabled=true],.tLyricDelete') || /删除|移除/.test(label)) return false;
        return /添加双语|添加翻译|添加译文/.test(label) || (!label && el.matches('.tLyricBtn'));
      });
      if (!button) fail('未找到可用的“添加双语”，请手动添加后再试');
      button.click();
      say('等待网易云创建译文栏…');
      for (let n = 0; n < 100; n++) {
        await pause(80);
        const now = get();
        unchanged(before, now, true);
        if (now[1] && (now[1].q || now[1].locked)) {
          writable(now[1], 1);
          return freeze(now);
        }
      }
      fail('译文栏加载超时，请检查页面或脚本管理器，原文未写入');
    }

    async function metadata(data) {
      const verify = fillWiki(data, get);
      await pause(120);
      get();
      const report = verify();
      ui.report.textContent = report.join(' · ');
      ui.tags.replaceChildren();
      for (const [key, label] of Object.entries(tagFields)) {
        if (!data[key]?.length) continue;
        const group = node(ui.tags, 'div', '', { className: 'row' });
        node(group, 'span', label);
        for (const value of data[key]) {
          const tag = node(group, 'button', value, { type: 'button', title: '复制' + label });
          tag.dataset.copy = label;
        }
      }
      const warning = report.some(line => /未|不符|跳过|手动/.test(line));
      const message = report.join(' · ') || (ui.tags.childElementCount ? '展开元信息可复制标签' : '没有可用的元信息');
      say([ui.status.textContent, '百科元信息 · ' + message].filter(Boolean).join('\n'), warning ? 'warn' : ui.status.dataset.level);
    }

    async function apply(before, result, job) {
      unchanged(before, get());
      if (job?.wiki && result.text.every((s, i) => s === null || before[i].text === s)) {
        say('歌词与当前内容相同，未修改');
        return;
      }
      const snapshot = await commit(get, before, result.text);
      undo = { ...snapshot, job };
      const names = snapshot.indexes.map(i => labels[i]).join('、');
      say(`已写入${names}并回读 · ${result.summary}${result.notes.length ? '\n' + result.notes.join('\n') : ''}`,
        result.notes.length ? 'warn' : '');
    }

    async function prepare(before, input, job) {
      unchanged(before, get());
      if (!before.length) fail('编辑器尚未就绪');
      if (noTemplate(before[0])) fail(waiting);
      if (input.original !== null) writable(before[0], 0);
      if (input.translated !== null) {
        before = await bilingual(before);
        refresh();
        writable(before[1], 1);
      }
      const result = plan(input, before.map(f => f.text));
      const editing = result.text.some((s, i) => s !== null && before[i]?.text.trim() && before[i].text !== s);
      if (editing && !input.adjust) result.notes.unshift('将覆盖已有内容，请确认目标栏和文字');
      const info = job?.info || '';
      const confirmed = job?.confirmed;
      const alreadyReviewed = confirmed && before.length === confirmed.before.length && confirmed.text.every((s, i) =>
        result.text[i] === s && sameField(confirmed.before[i], before[i]) &&
        (confirmed.before[i]?.text === before[i]?.text || s === before[i]?.text));
      if (result.notes.length && !alreadyReviewed) {
        pending = { before, result, job };
        ui.buttons.align.hidden = !result.realigned;
        say([info, result.summary, ...result.notes].filter(Boolean).join('\n'), 'warn');
        ui.sample.textContent = result.text.map((s, i) => s === null ? labels[i] + '保持不变' : labels[i] + ' · ' + count(s) + ' 行\n' + s).join('\n\n');
        ui.preview.hidden = false;
      } else {
        await apply(before, result, job);
        if (info) say(ui.status.textContent + ' · ' + info);
      }
    }

    // 只缓存本次已解析的文件内容，重试时仍校验当前路由、锁、目标与覆盖风险。
    async function importJob(job, before, reviewed) {
      retry = null;
      try {
        if (reviewed) {
          job.confirmed = { before, text: reviewed.text };
          await apply(before, reviewed, job);
        } else await prepare(before, job.input, job);
      } catch (e) {
        if (!signal.aborted && job.input.translated !== null && !/文字与当前内容相同/.test(e.message)) {
          retry = job;
          say(e.message + '。请勿提交，检查两栏后可一键重试', 'error');
          return;
        }
        throw e;
      }
      if (!pending && job.wiki) await metadata(job.wiki);
    }

    function load(files, mode, before) {
      if (!files.length) return;
      run(async () => {
        clearPreview();
        const extras = files.filter(f => wikiName.test(f.name));
        const lyrics = files.filter(f => !wikiName.test(f.name));
        if (extras.length > 1) fail('每次只允许一份 .wiki.json');
        if (lyrics.length > 2) fail('最多导入两个歌词文件，不会忽略多选的文件');
        if (mode === 'wiki' && lyrics.length) fail('此入口只接受 .wiki.json');
        if (files.some(f => f.size > limit)) fail('单文件上限为 2 MiB');
        const wiki = extras.length ? parseWiki(decode(await extras[0].arrayBuffer(), 'utf-8').text, songId) : null;
        unchanged(before, get());
        if (!lyrics.length) {
          say('');
          return metadata(wiki);
        }
        retry = null;
        if (wiki?.importMode === 'trans_only') {
          if (mode === 'orig' || lyrics.length !== 1) fail('元信息指定仅导译文，请选择一份对应译文');
          if (wiki.lyricFile && wiki.lyricFile !== lyrics[0].name) fail('元信息指定的译文文件名与所选文件不符');
          mode = 'trans';
        }
        if (!before.length || (before[0].locked && before[1]?.locked)) {
          fail('无可写入的编辑器，未导入歌词' + (wiki ? '或元信息。可单独拖入 .wiki.json 仅填空项' : ''));
        }
        if (noTemplate(before[0])) fail(waiting);
        const encoding = ui.encoding.value, lines = ui.lines.value, order = ui.order.value;
        say('正在解析文件…');
        const parsed = await Promise.all(lyrics.map(async f => {
          const decoded = decode(await f.arrayBuffer(), encoding);
          const result = parse(f.name, decoded.text, lines);
          if (decoded.encoding !== 'utf-8') result.notes.push('检测到 ' + decoded.encoding.toUpperCase() + '，请检查是否乱码');
          return { ...result, name: f.name, encoding: decoded.encoding };
        }));
        const input = arrange(parsed, mode, before[0].locked, order);
        const info = parsed.map(p => p.name + ' · ' + p.encoding.toUpperCase()).join(' / ');
        await importJob({ input, info, wiki }, before);
      });
    }

    function check(fields) {
      const [orig = '', trans = ''] = fields.map(f => f.read());
      if (!orig && !trans) fail('暂无可校对的内容');
      const warnings = [...review(orig, '原文'), ...review(trans, '译文')];
      let summary = `原文 ${count(orig)} 行 · 译文 ${count(trans)} 行`;
      if (timedText(orig) || timedText(trans)) {
        const result = diff(orig, trans);
        summary = result.summary;
        if (fields.length > 1) warnings.push(...result.issues);
      } else if (count(orig) !== count(trans) && fields.length > 1) warnings.push('纯文本行数不同');
      else warnings.push('纯文本没有时间轴，无法比较时间');
      say(summary + '\n' + (warnings.join('\n') || (fields.length > 1 ? '原译时间一致' : '仅原文，时间标签可解析')), warnings.length ? 'warn' : '');
    }

    async function act(name) {
      const fields = get();
      if (Object.hasOwn(aiTasks, name)) return requestAI(name);
      if (name === 'aiCancel') return resetAI('已放弃建议，未修改表单。');
      if (name === 'aiDownload' && suggestions?.lrc) return download(suggestions.lrc + '\n', 'netease_' + songId + '_草稿.lrc');
      if (name === 'aiApply') {
        if (!suggestions || songInfo().song !== suggestions.song) return resetAI('曲目已变化，请重新查询。');
        if (suggestions.rows) {
          const { before, rows, bilingual } = suggestions;
          unchanged(before, fields);
          const input = {
            original: (suggestions.transOnly || fields[0].locked) ? null : lrcText(rows),
            translated: bilingual ? lrcText(rows.map(r => ({ ms: r.ms, text: r.translation }))) : null,
            notes: [suggestions.transOnly ? 'AI 译文草稿（沿用左栏原时间轴），请核对后再确认。' : '音频转写草稿，请核对时间和文字后再确认。']
          };
          if (!input.original && !input.translated) fail('当前没有可写入的内容');
          clearPreview();
          aiDetails.open = false;
          return importJob({ input, info: suggestions.transOnly ? 'AI 译当前原词' : '听歌对轴' }, before);
        }
        const picked = suggestions.choices.filter(v => v.selected.checked);
        if (!picked.length) { ui.aiMessage.textContent = '请至少勾选一项。'; return; }
        const values = Object.fromEntries(picked.map(v => [v.key, v.value]));
        resetAI();
        say('');
        await metadata(values);
        ui.meta.closest('details').open = true;
        return;
      }
      if (name === 'unpure') {
        const inp = document.getElementById('language');
        const sel = inp?.closest('.ant-select');
        const items = [...(sel?.querySelectorAll('.ant-select-selection-item') || [])];
        const tagText = el => (el.querySelector('.ant-select-selection-item-content') || el).textContent.trim();
        const targetItem = items.find(el => {
          const txt = tagText(el);
          return txt === '纯音乐' || txt.startsWith('纯音乐');
        }) || items.find(el => tagText(el) === '国语');
        const removedLabel = targetItem ? tagText(targetItem) : '误标语种';
        const rem = targetItem?.querySelector('.ant-select-selection-item-remove');
        if (!rem || sel.classList.contains('ant-select-disabled')) fail(`当前无法移除“${removedLabel}”标记，请手动检查语种栏`);
        rem.click();
        await pause(200);
        inp.focus();
        inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', keyCode: 40, bubbles: true }));
        return say(`已取消“${removedLabel}”标记，请在语种栏改选实际语种后提交审核。`);
      }
      if (name === 'reportPage') {
        window.open(`https://music.163.com/#/lyric/report?id=${songId}`, '_blank', 'noopener,noreferrer');
        return say('已打开歌词报错页（若浏览器拦截弹窗，请允许本站弹窗）。');
      }
      if (name === 'copyReport') {
        const info = songInfo();
        const o = fields[0]?.read()?.trim() || '';
        const t = fields[1]?.read()?.trim() || '';
        const draft = suggestions?.lrc || pending?.result?.text?.filter(Boolean).join('\n\n') || '';
        const body = [
          `歌曲：${info.name || songId}${info.artist ? ' - ' + info.artist : ''}（ID: ${songId}）`,
          `问题说明：${ui.pureText.textContent || '歌词/译文已锁定，申请修正或补充。'}`,
          draft ? '\n待补充歌词/译文：\n' + draft : (o ? '\n当前原文：\n' + o : ''),
          !draft && t && t.length > 3 ? '\n当前译文：\n' + t : ''
        ].filter(Boolean).join('\n');
        try { await navigator.clipboard.writeText(body); }
        catch { fail('剪贴板不可用，请手动复制'); }
        return say('已复制报错模板到剪贴板，可直接前往歌词报错页粘贴提交。');
      }
      if (name === 'add') {
        if (fields.length !== 1) return;
        const both = await bilingual(freeze(fields));
        if (!both[1].locked) both[1].el.focus({ preventScroll: true });
        return say('');
      }
      if (name === 'align' && pending?.result.realigned) {
        const { before, result, job } = pending;
        clearPreview();
        const input = { original: result.text[0], translated: result.realigned,
          notes: ['已按有效原文时间顺序重排译文，请核对逐句对应关系后再确认'] };
        return job ? importJob({ ...job, input, confirmed: null }, before) : prepare(before, input);
      }
      if (name === 'confirm') {
        const preview = pending;
        clearPreview();
        if (!preview) fail('预览已过期，请重新导入');
        const { before, result, job } = preview;
        return job ? importJob(job, before, result) : apply(before, result);
      }
      clearPreview();
      if (name === 'retry' && retry) return importJob(retry, freeze(fields));
      if (name === 'cancel') return say('已取消，未写入文字');
      if (name === 'notice' || name === 'agree') {
        const anchor = [...document.querySelectorAll('a,label,button,span')].find(el => /内容发布[需须]知/.test(el.textContent) && el.textContent.length < 90);
        if (!anchor) fail('未找到发布须知，请在页面底部核对');
        anchor.scrollIntoView({ block: 'center' });
        if (name === 'agree') {
          const label = anchor.closest('label');
          const cb = label?.control;
          if (!cb || cb.type !== 'checkbox' || cb.disabled || label.querySelectorAll('input').length > 1) {
            fail('无法唯一识别发布须知复选框，请手动勾选');
          }
          if (!cb.checked) cb.click();
          if (!cb.checked) fail('未勾选成功，请手动勾选');
          return say('已勾选发布须知，未提交');
        }
        return say('请阅读发布须知并自行勾选');
      }
      if (!fields.length) fail('请等待编辑器加载');
      if (name === 'check') return check(fields);
      if (name === 'undo') {
        if (!undo) fail('没有可撤销的改动');
        const last = undo;
        unchanged(last.after, fields);
        await commit(get, last.after, last.restore);
        undo = null;
        return say('已恢复上一步文字。新增的译文栏仍保留');
      }
      if (name === 'copy') {
        const text = fields[0].read();
        if (!text) fail('原文为空');
        try { await navigator.clipboard.writeText(text); }
        catch { fail('剪贴板不可用，请手动复制'); }
        return say('已复制原文');
      }
      if (name === 'lrc' || name === 'srt') {
        const output = exportText(fields[0].read(), fields[1]?.read() || '', name);
        download(output, `netease_${songId}.${name}`);
        return say('已生成 ' + name.toUpperCase() + '，请检查浏览器下载');
      }
      const before = freeze(fields);
      if (name === 'fetch') {
        say('正在读取站内歌词…');
        const input = await lookupSong(ui.id.value.trim(), signal);
        if (before[0].locked) {
          if (!input.translated) fail('原文已锁定且来源无译文');
          input.original = null;
        }
        return prepare(before, input);
      }
      if (name === 'shift' || name === 'scale') {
        const shift = name === 'shift';
        const n = (shift ? ui.delta : ui.ratio).valueAsNumber;
        if (!Number.isFinite(n) || (!shift && n <= 0)) fail('请输入有限数值，倍率须大于零');
        const values = before.map(f => f.locked || !f.text ? null : transform(f.text, t => shift ? t + n * 1000 : t * n));
        if (!values.some((v, i) => v != null && v !== before[i].text)) fail('没有可调整的时间，或时间未改变');
        return prepare(before, { original: values[0], translated: values[1] ?? null, notes: [], adjust: true });
      }
    }

    ui.root.addEventListener('click', e => {
      const clicked = e.target.closest('button');
      if (clicked?.dataset.copy) return run(async () => {
        get();
        try { await navigator.clipboard.writeText(clicked.textContent); }
        catch { fail('剪贴板不可用，请手动复制标签文字'); }
        say('已复制' + clicked.dataset.copy + ' · ' + clicked.textContent);
      });
      const action = clicked?.dataset.action;
      if (!action || busy) return;
      if (['auto', 'orig', 'trans', 'wiki'].includes(action)) {
        try {
          picker = { mode: action, before: freeze(get()) };
          ui.file.accept = action === 'wiki' ? '.wiki.json' : ui.accept;
          ui.file.multiple = action !== 'wiki';
          ui.file.click();
        } catch (err) { say(err.message, 'error'); }
      } else run(() => act(action));
    }, { signal });
    ui.file.addEventListener('change', () => {
      const files = [...ui.file.files];
      ui.file.value = '';
      if (picker) load(files, picker.mode, picker.before);
      picker = null;
    }, { signal });
    ui.box.addEventListener('dragover', e => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
      ui.box.classList.add('drag');
    }, { signal });
    ui.box.addEventListener('dragleave', e => {
      if (!ui.box.contains(e.relatedTarget)) ui.box.classList.remove('drag');
    }, { signal });
    ui.box.addEventListener('drop', e => {
      e.preventDefault();
      e.stopPropagation();
      ui.box.classList.remove('drag');
      if (busy) return;
      try { load([...e.dataTransfer.files], 'auto', freeze(get())); }
      catch (err) { say(err.message, 'error'); }
    }, { signal });
    target.addEventListener('focusin', () => refresh(false), { signal });
    target.addEventListener('focusout', () => refresh(false), { signal });
    let recheck;
    const local = new MutationObserver(changes => {
      if (changes.some(c => c.type === 'attributes' || (c.type === 'childList' && !c.target.closest?.('.ql-editor')))) schedule();
      clearTimeout(recheck);
      recheck = setTimeout(refresh, 180);
    });
    local.observe(target, { subtree: true, childList: true, characterData: true, attributes: true,
      attributeFilter: ['class', 'contenteditable', 'aria-disabled', 'inert', 'disabled'] });
    refresh();
    return {
      target, bar: ui.bar, refresh,
      destroy() {
        controller.abort();
        clearTimeout(aiTimer);
        suggestions = aiRequest = null;
        clearTimeout(recheck);
        local.disconnect();
        ui.columns.style.removeProperty('--gutter');
        cleanup.forEach(fn => fn());
        delete target.dataset.ncmEditors;
        ui.pageStyle.remove();
        clearPreview();
        undo = picker = retry = null;
        ui.bar.remove();
      }
    };
  }

  // 同一文档只初始化一次。外壳不代写 iframe，路由与编辑器身份均参与操作校验。
  const locationKey = () => {
    try { return location.href + '\n' + window.top.location.href; }
    catch { return location.href; }
  };
  let session, shortcut, currentKey, scheduled = 0, watchdog = 0, observer, activeRoute = false;
  const selector = '.lyricEdits,.editors-wrapper,#g_iframe,#content-operation,.m-info .cnt,#' + BAR + ',#' + LINK;
  function dispose() {
    session?.destroy();
    session = null;
    shortcut?.remove();
    shortcut = null;
  }

  function reconcile() {
    scheduled = 0;
    const key = locationKey();
    if (currentKey !== key) { dispose(); currentKey = key; }
    const page = route();
    activeRoute = !!page;
    if (!page) { dispose(); return; }
    if (page.wiki) {
      const target = document.querySelector('.lyricEdits')?.closest('.editors-wrapper');
      if (session && (target !== session.target || !session.bar.isConnected)) dispose();
      if (target && !session && !document.getElementById(BAR)) session = mount(target, page.id, key, locationKey);
      if (session) {
        if (session.bar.nextElementSibling !== target) target.before(session.bar);
        session.refresh();
      }
    } else {
      const anchor = document.querySelector('#content-operation') || document.querySelector('.m-info .cnt');
      if (anchor && !shortcut?.isConnected && !document.getElementById(LINK)) {
        shortcut = document.createElement('a');
        Object.assign(shortcut, { id: LINK, href: `https://music.163.com/#/wiki/song?songId=${page.id}&type=2`,
          target: '_top', textContent: '编辑百科歌词', className: 's-fc7' });
        shortcut.style.cssText = 'display:inline-block;margin:6px 0 0 6px;padding:2px 9px;border-radius:6px;border:1px solid #d9dce2;background:#f8f9fb;color:#2c3442;font-weight:500;text-decoration:none';
        anchor.after(shortcut);
      }
    }
  }

  function schedule() {
    if (!scheduled) scheduled = setTimeout(reconcile, 45);
  }

  function start() {
    if (observer) return;
    observer = new MutationObserver(records => {
      if (scheduled) return;
      if (locationKey() !== currentKey || (session && (!session.target.isConnected || !session.bar.isConnected)) ||
          (shortcut && !shortcut.isConnected) || (activeRoute && window === window.top && document.getElementById('g_iframe'))) return schedule();
      if (!activeRoute) return;
      for (const r of records) {
        if (r.target.closest?.('.ql-editor')) continue;
        for (const el of r.addedNodes) {
          if (el.nodeType === 1 && (el.matches(selector) || el.querySelector(selector))) return schedule();
        }
      }
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    // 兼容仅调用 pushState 的旧浏览器和只更换 Quill 实例的异步更新。
    watchdog = setInterval(() => {
      if (locationKey() !== currentKey) schedule();
      else if (session && !document.hidden) session.refresh(false);
      else if (activeRoute && !session && !shortcut && !document.hidden) schedule();
    }, 1000);
    reconcile();
  }

  function stop() {
    observer?.disconnect();
    observer = null;
    clearTimeout(scheduled);
    scheduled = 0;
    clearInterval(watchdog);
    dispose();
  }

  function boot() {
    const root = document.documentElement;
    if (root.hasAttribute('data-ncm-subtitle-importer')) return;
    if (window !== window.top && window.frameElement?.id !== 'g_iframe') return;
    root.setAttribute('data-ncm-subtitle-importer', '1.0.0');
    window.addEventListener('hashchange', schedule);
    window.addEventListener('popstate', schedule);
    window.addEventListener('pagehide', stop);
    window.addEventListener('pageshow', start);
    window.navigation?.addEventListener('currententrychange', schedule);
    start();
  }

  boot();
})();
