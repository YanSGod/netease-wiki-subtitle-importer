// 只在用户点翻译时解析。保留真实行号和时间，避免把缺行后的所有译文前移。
function selectTranslation(before, scope, ranges) {
  const raw = before[0]?.text || '';
  const original = uniqueRows(raw, true);
  const sung = original.filter(r => r.text);
  if (!sung.length) fail('请先在原文栏填写带时间轴的歌词。');
  const trans = before[1]?.text || '';
  const existing = trans.trim() ? uniqueRows(trans, true) : [];
  const byTime = new Map(existing.map(r => [r.ms, r]));
  const times = new Set(original.map(r => r.ms));
  if (existing.some(r => !times.has(r.ms))) fail('译文中有无法对应的时间，请先校对两栏。');
  // 合并时只替换指定行。带文件头、逐字轴等复杂格式先走文件导入，避免隐式删减。
  const rawLines = trans.split('\n');
  if (trans.trim() && (existing.some(r => r.reversed || rawLines[r.line - 1] !== r.raw + r.text) ||
      rawLines.filter(line => line.trim()).length !== existing.length)) {
    fail('译文含多标签、注记或非标准格式，请先校对或重新导入译文。');
  }
  let selected;
  if (scope === 'selected') {
    const wanted = new Set();
    const last = count(raw);
    for (const item of ranges.trim().split(/[,，、]+/)) {
      const range = item.trim().match(/^(\d+)(?:\s*[-–—~至]\s*(\d+))?$/);
      if (!range) fail('请输入原文行号或范围，例如 2-5, 8。');
      const start = Number(range[1]), end = Number(range[2] || range[1]);
      if (!start || end < start || end > last) fail('指定的原文行号超出范围或顺序有误。');
      if (end - start > MAX_LINES) fail('行号范围过大。');
      for (let line = start; line <= end; line++) wanted.add(line);
    }
    selected = sung.filter(r => wanted.has(r.line));
    if (!selected.length) fail('所选行没有可翻译的原词。');
  } else if (scope === 'all') selected = sung;
  else selected = sung.filter(r => !byTime.get(r.ms)?.text);
  if (!selected.length) fail('没有缺译。若要改译，请选择“指定行重译”或“全文重译”。');
  if (selected.length > 1000) fail('本次超过 1000 句，请用“指定行重译”分段处理。');
  const lines = selected.map(({ms, text}) => ({ ms, text }));
  return { lines, original, byTime, overwrite: selected.filter(r => byTime.get(r.ms)?.text).length };
}

function mergeTranslation(selection, rows) {
  const { lines, original, byTime } = selection;
  if (rows.length !== lines.length || rows.some((r, i) =>
    r.ms !== lines[i].ms || compact(r.text) !== compact(lines[i].text) || !r.translation)) {
    fail('译文与本次选中的原词或时间不符，已放弃这份结果。');
  }
  const edits = new Map(rows.map(r => [r.ms, r.translation]));
  return original.flatMap(r => {
    const old = byTime.get(r.ms);
    if (edits.has(r.ms)) return [r.raw + edits.get(r.ms)];
    if (old) return [old.raw + old.text];
    return r.text ? [] : [r.raw];
  }).join('\n');
}
