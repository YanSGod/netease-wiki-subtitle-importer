// 只使用当前曲目与候选元信息。分数用于比较候选顺序，不表示同一录音的概率。
function rankVersions(reference, candidates) {
  const clean = s => String(s ?? '').slice(0, 500).normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
  const key = s => clean(s).normalize('NFD').replace(/(\p{Script=Latin})\p{M}+/gu, '$1')
    .normalize('NFC').replace(/[^\p{L}\p{N}\p{M}+#≠]/gu, '');
  const script = s => /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(s) ? 'kana'
    : /\p{Script=Han}/u.test(s) ? 'han' : /\p{Script=Hangul}/u.test(s) ? 'hangul'
    : /\p{Script=Cyrillic}/u.test(s) ? 'cyrillic' : /\p{Script=Latin}/u.test(s) ? 'latin' : '';
  const duration = v => Number.isSafeInteger(v) && v > 0 ? v : null;
  const editionTypes = [
    ['伴奏', /伴奏|纯音乐|純音樂|カラオケ|オフボーカル|\b(?:instrumental|karaoke|backing track|off[ -]?vocal|inst)\b/, 31],
    ['翻唱', /翻唱|翻奏|カバー|\bcover(?:ed by)?\b/, 48],
    ['现场', /[现現]場|现场|演唱[会會]|ライブ|\b(?:live|concert|unplugged)\b/, 56],
    ['混音', /混音|リミックス|\b(?:[a-z0-9]+mix|mix|mashup|[a-z0-9]*rmx)\b/, 52],
    ['变速', /变速|變速|加速|降速|慢速|\b(?:slowed|sped[ -]?up|nightcore|speed[ -]?up)\b/, 46],
    ['其他语种', /(?:国[语語]|國語|粤[语語]|粵語|中文|[英韩韓日法俄德西][语語文]|日本語|普通话|普通話)(?:版|版本)?$|\b(?:english|japanese|korean|chinese|mandarin|cantonese|spanish|russian|french|german)(?: (?:ver\.?|version|edition))?$/, 55],
    ['改编', /改[编編]|重[录錄]|不插电|原声版|\b(?:acoustic|piano|orchestral|re[ -]?recorded|demo|reprise|alternate take)\b/, 57],
    ['剪辑', /剪[辑輯]|加长|完整版|电影版|\b(?:edit|short ver|extended|single version|radio version|album version|tv size)\b/, 60],
    ['重制', /重制|重製|修复|リマスタ|\b(?:re[ -]?master(?:ed|ing)?|digital remaster)\b/, 84]
  ];
  function describe(input) {
    const name = clean(input.name ?? input.title);
    const artist = clean(input.artist), album = clean(input.album);
    const artists = [...new Set(artist.split(/[,、;|&/]+| (?:feat(?:uring)?\.?|ft\.?|and|x) /).map(key).filter(Boolean))].sort();
    const types = new Set(), qualifiers = [], aliases = [];
    const prefix = name.match(/^(?:track\s*)?(\d{1,3})(?:[.)、:]\s+(?=\S)|\s*[-–—]\s+|[.)、](?=[^\d\s]))/);
    let base = name.slice(prefix?.[0].length || 0);
    function edition(part) {
      const found = editionTypes.filter(([, re]) => re.test(part));
      if (!found.length) return false;
      for (const [type] of found) types.add(type);
      qualifiers.push(key(part));
      return true;
    }
    // 只拆出明确的版本注记或跨文字的括注，保留原题中的数字、曲序与副标题。
    const additions = [];
    base = base.replace(/\(([^()]*)\)|\[([^\[\]]*)\]|【([^【】]*)】/g, (all, a, b, c) => {
      const part = (a || b || c || '').trim();
      if (!edition(part)) additions.push(part);
      return ' ';
    }).trim();
    const suffix = base.match(/^(.*?)\s+[-–—]\s+(.+)$/);
    if (suffix && edition(suffix[2])) base = suffix[1].trim();
    const tail = base.match(/^(.+?)\s+((?:\d{4} )?(?:(?:digitally )?re[ -]?master(?:ed)?(?: \d{4})?|live|acoustic|cover|instrumental|off[ -]?vocal|demo|remix|radio edit|slowed|sped up|现场版|伴奏版|重制版))$/);
    if (tail && edition(tail[2])) base = tail[1];
    const localized = base.match(/^(.+?)(现场版|現場版|伴奏版|翻唱版|混音版|重制版|重製版|[国粤英日][语語]版|中文版)$/);
    if (localized && edition(localized[2])) base = localized[1];
    // 曲名可能省略现场、伴奏等信息，专辑名仅采纳有明确版别标注的情况。
    if (!types.size && /\blive (?:at|in|from)\b|\b(?:instrumental|karaoke) (?:album|version)\b|演唱[会會]|(?:现场|現場|伴奏)版/.test(album)) {
      edition(album);
    }
    const split = base.split(/\s*[／/|]\s*/);
    if (split.length === 2 && split.every(script) && script(split[0]) !== script(split[1])) {
      base = split[0];
      aliases.push(key(split[1]));
    }
    for (const part of additions) {
      if (script(base) && script(part) && script(base) !== script(part) &&
          !/^(?:pt|part|vol|no|act|movement|chapter|track)\b|^[ivx]+$/i.test(part)) aliases.push(key(part));
      else base += ' ' + part;
    }
    const title = key(base) || key(name);
    const number = base.match(/(?:^|[\s.:#_-])(?:(?:part|pt|vol|act|movement|chapter|no)\.?\s*)?(\d{1,3}|[ivx]{1,6})$/i);
    const roman = ['','i','ii','iii','iv','v','vi','vii','viii','ix','x','xi','xii'];
    const part = number ? (roman.indexOf(number[1]) > 0 ? String(roman.indexOf(number[1])) : number[1]) : '';
    const stem = number ? key(base.slice(0, number.index)) : title;
    return { title, aliases: aliases.filter(Boolean), script: script(base), part, stem, types,
      position: prefix?.[1], edition: qualifiers.sort().join('/'), album: key(input.album),
      artist: key(artist), artists, ms: duration(input.durationMs) };
  }
  function similarity(a, b) {
    if (Math.min(a.length, b.length) < 4) return 0;
    const grams = s => Array.from(s).reduce((set, ch, i, chars) => i ? set.add(chars[i - 1] + ch) : set, new Set());
    const A = grams(a), B = grams(b);
    let common = 0;
    for (const g of A) if (B.has(g)) common++;
    return 2 * common / (A.size + B.size);
  }
  const ref = describe(reference || {});
  const byId = new Map();
  for (const song of Array.isArray(candidates) ? candidates : []) {
    if (!song || typeof song !== 'object' || Array.isArray(song)) continue;
    const id = String(song.id ?? '').trim();
    if (id && id === String(reference?.id ?? '').trim()) continue;
    const c = describe(song);
    if (!c.title) continue;
    const reasons = [], cautions = [];
    const deltaMs = ref.ms && c.ms ? c.ms - ref.ms : null;
    const sameArtist = ref.artist && (ref.artist === c.artist ||
      (ref.artists.length && ref.artists.join('|') === c.artists.join('|')));
    const overlap = c.artists.some(a => ref.artists.includes(a));
    const missingArtist = !ref.artist || !c.artist;
    const numbered = !!ref.stem && ref.stem === c.stem && !!(ref.part || c.part);
    const partMismatch = numbered && ref.part !== c.part;
    const equal = c.title === ref.title || numbered && !partMismatch;
    const alias = !equal && [ref.title, ...ref.aliases].some(t => t && (t === c.title || c.aliases.includes(t)));
    let score = 0, cap = 100, kind = '信息不足';
    if (partMismatch) {
      cap = 19;
      kind = '曲序不同';
      cautions.push('标题中的分曲或乐章编号不同');
    } else if (equal || alias) {
      score = alias ? 43 : 55;
      reasons.push(alias ? '曲名与跨语言别名相符' : '主标题相同');
      kind = alias ? '异名候选' : '同名候选';
    } else if (!ref.title) {
      cap = 30;
      cautions.push('缺少参考曲名');
    } else if (sameArtist && ref.script && c.script && ref.script !== c.script) {
      cap = 42;
      kind = '异名待核';
      cautions.push('曲名文字不同，尚无明确别名对应');
    } else {
      const close = similarity(ref.title, c.title) >= 0.6 || ref.title.startsWith(c.title) || c.title.startsWith(ref.title);
      cap = close ? 34 : 17;
      kind = close ? '近名待核' : '曲名不同';
      cautions.push(close ? '仅名称相近，请核对完整曲名' : '曲名不匹配');
    }
    if (sameArtist) {
      score += 28;
      reasons.push('艺人相同');
    } else if (overlap) {
      score += 13;
      cap = Math.min(cap, 73);
      cautions.push('仅部分艺人相同');
    } else if (missingArtist) {
      cap = Math.min(cap, 64);
      cautions.push('艺人资料不全');
    } else {
      cap = Math.min(cap, 43);
      if (equal || alias) kind = '同名异人';
      cautions.push('艺人不同，可能是翻唱或同名作品');
    }
    if (ref.album && ref.album === c.album) {
      score += 7;
      reasons.push('专辑相同');
    }
    if (ref.position && c.position && +ref.position !== +c.position) cautions.push('专辑中的曲目序号不同');
    const variants = editionTypes.filter(([k]) => c.types.has(k));
    if (variants.length && (equal || alias) && !partMismatch) kind = variants[0][0] + '版';
    if (variants.length) reasons.push('标注' + variants.map(([type]) => type).join('、'));
    if (ref.edition !== c.edition) {
      score -= 7;
      for (const [type,, max] of editionTypes) {
        if (!ref.types.has(type) && !c.types.has(type)) continue;
        cap = Math.min(cap, max);
        if (!c.types.has(type)) cautions.push('参考曲标注' + type + '，候选未标注');
      }
      cautions.push('版本标注不同，需试听核对段落和起点');
      if (equal && !variants.length && sameArtist) kind = '同名异版';
    }
    if (deltaMs === null) cautions.push('时长资料不全');
    else {
      const gap = Math.abs(deltaMs);
      if (gap <= Math.min(1500, ref.ms * 0.025)) {
        score += 9;
        reasons.push('时长接近');
        cautions.push('仅凭时长无法确认同一录音');
      } else if (gap > Math.min(12000, ref.ms * 0.08)) {
        cap = Math.min(cap, 54);
        score -= 10;
        cautions.push('时长差较大，可能有剪辑或段落变化');
      } else cautions.push('曲长有差异，请核对前奏和尾奏');
    }
    if (kind === '同名候选' && sameArtist) kind = '同名同艺人';
    if (c.types.has('伴奏')) cautions.push('伴奏可能没有演唱内容');
    const item = { ...song, score: Math.max(0, Math.min(score, cap)), kind, reasons, cautions, deltaMs };
    const uid = id ? 'id:' + id : JSON.stringify([c.title, c.edition, c.artist, c.album, c.ms]);
    if (!byId.has(uid) || byId.get(uid).score < item.score) byId.set(uid, item);
  }
  return [...byId.values()].sort((a, b) => b.score - a.score);
}

// 逐行容错，保留编辑器中的实际行号。只给出待核位置，不改动或返回正文。
function lyricInsights(original, translated, options = {}) {
  const limit = Number.isInteger(options.maxIssues) ? Math.min(500, Math.max(1, options.maxIssues)) : 160;
  const duration = Number.isFinite(options.durationMs) && options.durationMs > 0 ? options.durationMs : null;
  const wantTranslation = options.expectTranslation ?? !!String(translated || '').trim();
  const findings = { error: [], warn: [], info: [] };
  function flag(kind, r, message, severity = 'warn') {
    const list = findings[severity];
    if (list.length < limit) list.push({ kind, side: r.side, line: r.line, ms: r.ms, message, severity });
  }
  const credit = /^(?:作[词詞曲]|编曲|編曲|[词詞]曲?|曲|翻[译譯]|[译譯]者|制作人|录音|混音|演唱|歌手|歌词制作|lyric(?:s|ist)?|music|written by|composer|arranger|translated by|vocal)\s*[:：]/i;
  const meta = /^\[(?:ar|ti|al|au|by|re|ve|length|language|id|tool|kana|source):[^\]]*\]$/i;
  const token = /\[(\d{1,4}):([0-5]\d)(?:[.:](\d{1,3}))?\]\s*/y;
  const wordTag = /<\d+:\d{2}(?:[.:]\d{1,3})?>/g;
  const normalize = s => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu, '');
  const isFiller = text => /^(?:la|na|ha|oh|ooh|ah|yo|hey|yeah|um|woo|mm|[啊哦嗯啦哈哎呜噢喔])+$/i
    .test(text.replace(/[\s,.!，。！~～-]+/g, ''));
  function parseSide(text, side) {
    const raw = String(text ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    const lines = raw.split('\n', 20001), rows = [], index = new Map();
    const timed = lines.some(l => /^\s*(?:\[|【|［)\s*\d+\s*[:：]/.test(l));
    let offset = 0, offsetLine = 0;
    for (let i = 0; i < lines.length; i++) {
      const match = lines[i].trim().match(/^\[offset:\s*([+-]?\d{1,9})\s*\]$/i);
      if (!match) continue;
      if (offsetLine) flag('tag', { side, line:i+1, ms:null }, '出现多个 offset，请先明确统一偏移量。', 'error');
      else { offsetLine = i + 1; offset = Number(match[1]); }
    }
    let previous = null, expanded = 0;
    for (let i = 0; i < lines.length; i++) {
      const p = { side, line:i + 1, ms:null };
      if (i >= 20000 || rows.length >= 20000) {
        flag('tag', p, '行数过多，后续内容未检查。', 'error');
        break;
      }
      const value = lines[i].trim();
      if (!value || meta.test(value) || /^\[offset:\s*[+-]?\d{1,9}\s*\]$/i.test(value)) continue;
      if (value.length > 65536) {
        flag('long', p, '单行过长，请分段后重新检查。', 'error');
        continue;
      }
      const times = [];
      let start = 0;
      while (start < value.length) {
        token.lastIndex = start;
        const m = token.exec(value);
        if (!m) break;
        start = token.lastIndex;
        times.push((Number(m[1]) * 60 + Number(m[2])) * 1000 + Number((m[3] || '').padEnd(3, '0')) + offset);
      }
      const body = value.slice(start).replace(wordTag, '').trim();
      if (/^(?:\[|【|［)\s*(?:[+-]?\d+\s*[:：]|offset:)/i.test(body) || /^[<]\d+[:：]/.test(body)) {
        flag('tag', p, '时间标签有误，请检查括号、分秒和小数位。', 'error');
        continue;
      }
      if (credit.test(body)) continue;
      if (timed && !times.length) {
        flag('tag', p, '这一行缺少开始时间，检查是否意外换行。', 'error');
        continue;
      }
      if (!timed) times.push(null);
      expanded += times.length * (body.length + 16);
      if (expanded > 4194304 || rows.length + times.length > 20000) {
        flag('tag', p, '多时间标签展开量过大，后续内容未检查。', 'error');
        break;
      }
      const norm = normalize(body);
      const filler = !norm || /^\d+$/.test(norm) || isFiller(body);
      const placeholder = /^(?:[=_.…?？。\-]{1,6}|待[译譯补補]|未翻[译譯]|暂无翻译|翻译中|tbd|todo)$/i.test(body);
      for (const ms of times) {
        const r = { ...p, ms, text:body, norm, filler, placeholder, key:ms ?? p.line };
        if (ms !== null && (ms < 0 || ms > 599999999)) {
          flag('tag', r, '叠加偏移后时间超出有效范围。', 'error');
          continue;
        }
        if (ms !== null && duration && ms >= duration && body) flag('duration', r, '开始时间已到达或超过标注曲长，请核对版本和偏移。');
        const prior = index.get(r.key);
        if (prior) {
          flag('duplicate', r, '与本栏第 ' + prior.line + ' 行共用时间，请核对是否要合并。', 'error');
          if (!prior.text && body) index.set(r.key, r);
          continue;
        }
        index.set(r.key, r);
        rows.push(r);
        if (placeholder && (side || /待[译譯补補]|tbd|todo/i.test(body))) flag('placeholder', r, '疑似占位符，提交前请核对。');
        if (filler) continue;
        if (body.length + (body.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu) || []).length > 100) {
          flag('long', r, '单行内容较长，检查是否把多句合在同一时间。', 'info');
        }
        if (ms !== null && previous && previous.line !== r.line) {
          const gap = ms - previous.ms;
          if (gap > 0 && gap < 1000 && previous.norm === norm && norm.length >= 6) {
            flag('repeat', r, '与上一句几乎同时重复，核对是否重复粘贴。');
          } else if (gap > 0 && (gap < 260 && previous.norm.length >= 3 || gap < 700 && previous.norm.length >= 16)) {
            flag('dense', r, '与上一句仅相隔 ' + gap + ' 毫秒，建议听校切句。', 'info');
          }
        }
        previous = r;
      }
    }
    return { rows, index, timed };
  }
  const left = parseSide(original, 0), right = parseSide(translated, 1);
  const han = /\p{Script=Han}/u;
  const other = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
  const validRight = right.rows.filter(r => !r.filler && !r.placeholder);
  const chineseCount = validRight.filter(r => han.test(r.text) && !other.test(r.text)).length;
  const chinese = options.targetLanguage ? /^(?:zh(?:[-_].+)?|中文|汉语|漢語)$/i.test(options.targetLanguage)
    : chineseCount >= 2 && chineseCount >= validRight.length * 0.6;
  const meaningful = r => !!r && !r.filler && !r.placeholder;
  if (left.timed !== right.timed && left.rows.length && right.rows.length) {
    const plain = left.timed ? right : left;
    flag('tag', plain.rows[0], '只有一栏带时间，无法逐时核对。', 'error');
  } else {
    const sources = left.rows.filter(meaningful).sort((a,b) => a.key - b.key);
    const extras = right.rows.filter(r => meaningful(r) && !left.index.has(r.key)).sort((a,b) => a.key - b.key);
    let cursor = 0;
    for (const [i, a] of sources.entries()) {
      const b = right.index.get(a.key);
      if (!meaningful(b)) {
        if (!wantTranslation || b?.text) continue;
        if (a.ms !== null && !b) {
          // 只把唯一、相邻且两边都没配上的时间视为可能错位，不自动移动文本。
          const radius = Math.min(750, (a.ms - (sources[i-1]?.ms ?? -Infinity)) / 2,
            ((sources[i+1]?.ms ?? Infinity) - a.ms) / 2);
          while (cursor < extras.length && extras[cursor].ms < a.ms - radius) cursor++;
          const suspect = extras[cursor];
          if (suspect && suspect.ms <= a.ms + radius && !(extras[cursor+1]?.ms <= a.ms + radius)) {
            flag('shift', suspect, '疑似对应原文第 ' + a.line + ' 行，相差 ' + Math.abs(suspect.ms - a.ms) + ' 毫秒。');
            cursor++;
            continue;
          }
        }
        flag('missing', a, '未找到对应译文，请确认是否需要补译。');
        continue;
      }
      if (b.norm.length >= 6 && b.norm !== a.norm) {
        const neighbor = [sources[i-1], sources[i+1]].find(r => r?.norm === b.norm);
        if (neighbor) {
          flag('shift', b, '与相邻原文第 ' + neighbor.line + ' 行相同，可能粘贴错行。');
          continue;
        }
      }
      const words = b.text.match(/\p{L}+/gu) || [];
      const namesOnly = words.length <= 3 && words.every(w => /^(?:[A-Z][a-z]*|[A-Z]{1,6})$/.test(w));
      const phrase = words.length >= 2 && b.norm.length >= 8 && !namesOnly;
      if (a.norm === b.norm && (phrase || other.test(b.text) && b.norm.length >= 7)) {
        flag('untranslated', b, '原译内容相同，核对是否漏译或有意保留原文。');
      } else if (chinese && (phrase || other.test(b.text) && b.norm.length >= 5)) {
        const foreign = b.text.match(/[\p{Script=Latin}\p{Script=Cyrillic}]+/gu) || [];
        if (!han.test(b.text) || other.test(b.text) || foreign.length >= 3 && foreign.join('').length >= 12) {
          flag('language', b, '译文中出现较长的其他语种内容，核对是否需要保留。', 'info');
        }
      }
    }
  }
  return [...findings.error, ...findings.warn, ...findings.info].slice(0, limit);
}
