// 仅供离线测试。源码包不需要本地歌词文件，NCM_SYNTHETIC=1 可强制全用内存样例。
// 成对输入按组选择，禁止把本地字幕和合成时间轴拼在一起。格式错误和读取错误照常报错。
import fs from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

function directory(relative) {
  if (process.env.NCM_SYNTHETIC === '1') return [];
  const path = fileURLToPath(new URL(relative, import.meta.url));
  try {
    return fs.readdirSync(path).map(name => ({ name, path: join(path, name) }));
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

const local = directory('./test-songs/');
const extra = directory('./shortparis-iliada/');

function group(dir, prefix, id, fallback, suffixes = ['.lrc']) {
  const matches = suffixes.map(suffix => {
    const files = dir.filter(f => f.name.startsWith(prefix) && f.name.endsWith(suffix));
    if (files.length > 1) throw new Error('本地测试文件重复：' + prefix + '…' + suffix);
    return files[0];
  });
  return matches.every(Boolean)
    ? { id, label: '本地夹具 · ' + prefix.trim(), files: matches, local: true }
    : { id: fallback.id, label: '合成夹具 · ' + fallback.name, files: fallback.files, local: false };
}

// 不调用待测解析器或导出器，分别生成 LRC 和 SRT 的参考输入。
function numbered(id, name, count, original, translated, srt = false) {
  const rows = [], blocks = [];
  const time = ms => new Date(ms).toISOString().slice(11, 23);
  for (let i = 0; i < count; i++) {
    const ms = 2300 + i * 2750;
    const number = String(i + 1).padStart(2, '0');
    const left = original + number, right = translated + number;
    const tag = '[' + time(ms).slice(3) + ']';
    rows.push(tag + left, tag + right);
    const span = [ms, ms + 2100].map(v => time(v).replace('.', ',')).join(' --> ');
    if (srt) blocks.push([i + 1, span, left, right].join('\r\n'));
  }
  const files = [{ name: name + '.lrc', text: rows.join('\n') + '\n' }];
  if (srt) files.push({ name: name + '.srt', text: blocks.join('\r\n\r\n') + '\r\n' });
  return { id, name, files };
}

const transfer = {
  id: '000005', name: '换乘说明',
  files: [
    { name: '换乘说明.wiki.json', text: JSON.stringify({
      songId: '000005', importMode: 'trans_only', lyricFile: '换乘说明_译文.lrc',
      transName: '港口换乘', language: '英语', artists: ['播报员甲'],
      lyricists: ['编辑乙'], composers: ['编辑丙'], arrangers: ['编辑丁']
    }) },
    { name: '换乘说明_译文.lrc', text: '[00:00.500]海港东站\n[00:04.750]换乘二号线\n[00:08.200]下一站为西码头\n' }
  ]
};

export const samples = {
  route: group(local, 'Hush ', '410383173',
    numbered('000047', '港区车站', 47, 'Harbor stop ', '港区车站 ', true), ['.lrc', '.srt']),
  platform: group(local, 'Dembildey', '1882038907',
    numbered('000028', '站台编号', 28, 'Платформа № ', '站台编号 ')),
  gate: group(local, 'Chandmani ', '28324903',
    numbered('000008', '出口编号', 8, 'Гарц № ', '出口编号 ')),
  marker: group(local, 'MERCENARY', '2014671379', {
    id: '000001', name: '占位提示', files: [{ name: '占位提示.lrc', text: '[00:00.000]纯音乐，请欣赏\n' }]
  }),
  transfer: group(extra, 'Прощальная', '3445739794', transfer, ['.wiki.json', '_译文.lrc'])
};

export function readFixture(key, ext = 'lrc') {
  const group = samples[key];
  const entry = group?.files.find(f => f.name.endsWith('.' + ext));
  if (!entry) throw new Error('没有测试输入 ' + key + '.' + ext);
  return { name: entry.name, bytes: group.local ? fs.readFileSync(entry.path) : Buffer.from(entry.text, 'utf8') };
}
