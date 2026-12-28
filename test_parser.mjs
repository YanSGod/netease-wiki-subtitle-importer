import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';
import { readFixture, samples } from './fixtures.mjs';

const code = fs.readFileSync(new URL('./netease-wiki-subtitle-importer.user.js', import.meta.url), 'utf8');
const dom = new JSDOM('');
const sandbox = { DOMParser: dom.window.DOMParser, TextDecoder, URL };
assert.ok(code.includes('\n  boot();'));
vm.runInNewContext(code.replace('\n  boot();', '\n  globalThis.api = {parse,decode,align,transform,arrange,plan,exportText,diff,stamp,clock,lrcText,routeOf,review,extractSongId};'), sandbox);
const { parse, decode, align, transform, arrange, plan, exportText, diff, stamp, clock, lrcText, routeOf, review, extractSongId } = sandbox.api;
const lrc = (s, mode) => parse('test.lrc', s, mode);
const join = p => [lrcText(p.orig), lrcText(p.trans)];
const named = (name, text) => ({ ...parse(name, text), name });

test('LRC · 多标签、增强逐字、无 BOM、晚到的全局 offset 和署名', () => {
  const p = lrc('\ufeff[by:demo]\r作词：A\r[00:00.10]作曲：B\r[00:05.75][01:05:7]<00:05.75>I <00:06.10>know, you know\r[00:05.75]我清楚，你也清楚\r[offset:+100]');
  assert.equal(p.orig[0].text, '作曲：B');
  assert.equal(p.orig[1].text, 'I know, you know');
  assert.equal(p.orig[1].ms, 5850);
  assert.equal(p.trans[0].ms, 5850);
  assert.equal(p.orig[2].ms, 65800);
  assert.equal(p.trans.length, 1);
  assert.match(p.notes.join(' '), /署名/);
  assert.equal(lrc('[00:01]x\n[offset:-10]').orig[0].ms, 990);
});

test('LRC · 15ms 相邻不合并、同刻三行拒绝猜测、可显式合并同时间', () => {
  assert.equal(lrc('[00:01.000]a\n[00:01.015]b').orig.length, 2);
  assert.equal(lrc('[00:01.000]a\n[00:01.015]b').trans.length, 0);
  assert.throws(() => lrc('[00:01]a\n[00:01]b\n[00:01]c'), /三条/);
  assert.equal(lrc('[00:01]a\n[00:01]b', 'mono').orig[0].text, 'a b');
  assert.throws(() => lrc('[00:60.01]a'), /格式/);
  assert.throws(() => lrc('[00:01]a\n[offset:-1500]'), /负时间/);
  assert.throws(() => lrc('[00:01]a\n[00:02.5555]b'), /第 2 行/);
  assert.throws(() => lrc('[00:01]\n[by:demo]'), /有效歌词/);
});

test('SRT / WebVTT · 小时、样式、实体、同语折行、多行双语、跳过 NOTE 和 STYLE', () => {
  const s = '1\r\n01:00:05,750 --> 01:00:08,900\r\n<i>I know</i> &amp; <b>you</b>\r\nwe know\r\n我清楚\r\n你也清楚';
  const p = parse('a.srt', s);
  assert.equal(lrcText(p.orig), '[60:05.750]I know & you we know');
  assert.equal(p.trans[0].text, '我清楚 你也清楚');
  const v = parse('a.vtt', 'WEBVTT\n\nNOTE ignore\n00:00 --> 00:01\nx\n\nSTYLE\n::cue { color:red }\n\ncue-a\n01:01.2 --> 01:03.000 align:start\n<c.fg>First</c>\nSecond &#x26; Third');
  assert.equal(lrcText(v.orig), '[01:01.200]First Second & Third');
  assert.equal(v.trans.length, 0);
  assert.equal(parse('a.vtt', '00:01 --> 00:02\nA\nB', 'bi').trans[0].text, 'B');
  assert.throws(() => parse('a.srt', 'bad file'), /字幕块/);
  assert.throws(() => parse('a.srt', '00:02 --> 00:01\nX'), /结束时间/);
  assert.throws(() => parse('a.srt', '00:01 --> 00:02\na\n00:02 --> 00:03\nb'), /分隔/);
});

test('多行字幕 · 译文在上时合并折行的原文，单行仍留在原文栏', () => {
  const captions = '00:01.010 --> 00:03.500\n<b>东门</b><br>East\nGate\n\n00:04.800 --> 00:05.900\nExit';
  for (const name of ['port.srt', 'port.vtt', 'port.txt']) {
    const p = parse(name, captions, 'transFirst');
    assert.deepEqual(join(p), ['[00:01.010]East Gate\n[00:04.800]Exit', '[00:01.010]东门']);
    assert.equal(p.ambiguous.length, 0);
    assert.equal(p.hasMultiline, true);
  }
  const ass = 'Dialogue: 0,0:00:01.01,0:00:03.50,Default,,0,0,0,,东门\\NEast\\nGate';
  assert.deepEqual(join(parse('port.ass', ass, 'transFirst')), ['[00:01.010]East Gate', '[00:01.010]东门']);
  assert.equal(parse('port.srt', '00:00 --> 00:03\nExit', 'transFirst').hasMultiline, false);
  assert.deepEqual(join(lrc('[00:01]East Gate\n[00:01]东门', 'transFirst')), ['[00:01.000]East Gate', '[00:01.000]东门']);
});

test('示例文件 · 两种顺序的 SRT 和同名 LRC 都得到七组相同的原译及时间', () => {
  const sample = (name, mode) => {
    const parsed = parse(name, fs.readFileSync(new URL('./examples/' + name, import.meta.url), 'utf8'), mode);
    return [parsed.orig, parsed.trans].map(rows => Array.from(rows, r => [r.ms, r.text]));
  };
  const expected = sample('harbor.lrc');
  assert.deepEqual(expected.map(rows => rows.length), [7, 7]);
  assert.deepEqual(sample('harbor.srt'), expected);
  assert.deepEqual(sample('harbor-zh-first.srt', 'transFirst'), expected);
});

test('SRT · 文字中的标签、实体和箭头导出再导入仍是原样', () => {
  const pair = ['[00:01.200]<Gate> &amp; Hall --> Pier', '[00:01.200]标记 <br> & <a>'];
  const raw = exportText(...pair, 'srt');
  assert.match(raw, /&lt;Gate&gt; &amp;amp; Hall --&gt; Pier/);
  assert.deepEqual(join(parse('roundtrip.srt', raw, 'bi')), pair);
});

test('ASS / SSA · 默认列和自定义 Format、特效、逗号、换行', () => {
  const p = parse('a.ass', 'Dialogue: 0,0:00:05.75,0:00:08.95,Default,,0,0,0,,{\\k20}I know\\, you know, me too\\N我清楚');
  assert.equal(p.orig[0].text, 'I know, you know, me too');
  assert.equal(p.trans[0].text, '我清楚');
  const q = parse('a.ssa', '[Events]\nFormat: End,Start,Text\nDialogue: 0:00:03.00,0:00:01.25,{\\pos(1,2)}a\\hb\\nc');
  assert.equal(lrcText(q.orig), '[00:01.250]a b c');
  assert.throws(() => parse('a.ass', 'Dialogue: broken'), /字段/);
});

test('AMLL / TTML · 命名空间、嵌套逐字翻译、罗马音、起点继承和 br', () => {
  const xml = '<t:tt xmlns:t="http://www.w3.org/ns/ttml" xmlns:m="urn:meta"><t:body begin="1s"><t:p begin="00:01.500"><t:span begin="0s">你</t:span>好<t:br/>世界<t:span m:role="x-roman">ni hao</t:span><t:span m:role="x-translation">hello <t:span>world</t:span><t:span m:role="x-roman">skip</t:span></t:span></t:p><t:p><t:span begin="2600ms">下句</t:span></t:p></t:body></t:tt>';
  const p = parse('tt.ttml', xml);
  assert.equal(lrcText(p.orig), '[00:02.500]你好 世界\n[00:03.600]下句');
  assert.equal(lrcText(p.trans), '[00:02.500]hello world');
  assert.throws(() => parse('a.xml', '<tt><p></tt>'), /解析/);
  assert.throws(() => parse('a.xml', '<!DOCTYPE tt><tt/>'), /DTD/);
  assert.throws(() => parse('a.xml', '<tt><p begin="foo">x</p></tt>'), /时间/);
});

test('TXT · 只允许等长对齐，空时间模板和多标签展开', () => {
  const p = parse('trans.txt', '第一句翻译\n第二句翻译\n');
  assert.equal(align(p.plain, '[00:00.144]\n[00:02.495]\n'), '[00:00.144]第一句翻译\n[00:02.495]第二句翻译');
  assert.equal(align(p.plain, '[00:01][00:03]a'), '[00:01.000]第一句翻译\n[00:03.000]第二句翻译');
  assert.equal(align(p.plain, '[00:01]a\n[00:02]\n[00:03]b'), '[00:01.000]第一句翻译\n[00:03.000]第二句翻译');
  assert.equal(diff('[00:01]\n[00:02]', '[00:01]甲\n[00:02]乙').issues.length, 0);
  assert.throws(() => exportText('[00:01]\n[00:02]', '[00:01]甲\n[00:02]乙','lrc'), /没有可导出/);
  assert.throws(() => align(['a','b'], '[00:01]'), /未截断/);
  assert.throws(() => align(['a'], '[00:01]\n[00:02]'), /行数不同/);
  assert.throws(() => parse('demo.lrc','坏文件'), /缺少有效/);
  assert.throws(() => parse('demo.bin','abc'), /不支持/);
});

test('严格解码 · UTF-8、GBK、UTF-16 LE/BE 含或不含 BOM、截断和二进制', () => {
  const text = '[00:01]中文';
  const le = Buffer.from(text,'utf16le'), be = Buffer.from(le).swap16();
  for (const input of [Buffer.from(text), Buffer.from('\ufeff' + text), le, be, Buffer.concat([Buffer.from([255,254]),le]), Buffer.concat([Buffer.from([254,255]),be])]) {
    assert.equal(decode(input).text, text);
  }
  assert.equal(decode(Buffer.from([0xd6,0xd0,0xce,0xc4])).text, '中文');
  assert.throws(() => decode(Buffer.from([255])), /解码/);
  assert.throws(() => decode(Buffer.alloc(23)), /异常/);
  assert.throws(() => decode(Buffer.alloc(2 * 1024 * 1024 + 1)), /2 MiB/);
});

test('双文件 · 不用 CJK 猜语种、按显式文件名定序、原文锁定时使用页面时间', () => {
  const a = named('a.lrc', '[00:01]a'), b = named('b.txt','译');
  assert.equal(arrange([a,b], 'auto', false, 'auto').original, '[00:01.000]a');
  assert.equal(arrange([b,a], 'auto', false, 'reverse').original, '[00:01.000]a');
  b.name = 'song_trans.txt';
  const locked = arrange([b,a], 'auto', true, 'auto');
  assert.equal(locked.original, null);
  assert.equal(plan(locked, ['[00:05]o', '[00:01]old']).text[1], '[00:05.000]译');
  assert.throws(() => arrange([b], 'orig', true, 'auto'), /锁定/);
  assert.throws(() => arrange([a,named('b.lrc','[00:01]a\n[00:01]b')], 'auto', false, 'auto'), /单语/);
});

test('核对与导出 · 缺译不会导致后续译文前移，同数错位也报告', () => {
  const o = '[00:01]A\n[00:02]B\n[00:03]C';
  const t = '[00:01]甲\n[00:02]\n[00:03]丙';
  const d = diff(o, t);
  assert.match(d.issues.join(''), /第 2 行 \[00:02\.000\]/);
  assert.equal(diff(o, t.replace('[00:02]', '[00:02.001]错')).issues.length, 2);
  assert.equal(exportText(o,t,'lrc').trim().split('\n')[3], '[00:03.000]C');
  assert.equal(parse('a.srt',exportText(o,t,'srt')).trans[1].ms, 3000);
  assert.throws(() => exportText(o,'[00:04]多','lrc'), /找不到原文/);
  assert.equal(stamp(clock('1:02:03.4'),true), '01:02:03,400');
});

test('平移和倍率 · 全部标签、负数、舍入碰撞', () => {
  assert.equal(transform('[00:05.750]Hello', ms => ms - 300), '[00:05.450]Hello');
  assert.equal(transform('[00:01][00:03]x', ms => ms * 1.5), '[00:01.500][00:04.500]x');
  assert.throws(() => transform('[00:00.2]x', ms => ms - 300), /负时间/);
  assert.throws(() => transform('[00:00.1][00:00.101]x', ms => ms / 4), /重叠/);
  assert.throws(() => transform('[00:01]x', () => Infinity), /超出范围/);
});

test('单曲和百科 URL · 仅识别正确的数字 ID', () => {
  assert.equal(routeOf('https://music.163.com/#/song?id=123').id, '123');
  assert.ok(routeOf('https://music.163.com/wiki/song?type=2&songId=123').wiki);
  assert.equal(routeOf('https://music.163.com/wiki/song?songId=123&type=2#/st/wiki/song').id, '123');
  assert.equal(routeOf('https://music.163.com/#/song?id=12x'), null);
  assert.equal(routeOf('https://music.163.com/#/playlist?id=123'), null);
});

test(samples.route.label + ' · LRC 和 SRT 对齐且往返导出等价', () => {
  assert.equal(samples.route.files.length, 2);
  const [a,b] = ['lrc', 'srt'].map(ext => {
    const { name, bytes } = readFixture('route', ext);
    return parse(name, decode(bytes).text);
  });
  assert.deepEqual(join(a), join(b));
  assert.equal(a.orig.length, 47);
  assert.equal(a.trans.length, 47);
  for (const ext of ['srt','lrc']) assert.deepEqual(join(parse('result.' + ext, exportText(...join(a),ext))), join(a));
});

test('URL 提 ID 与垃圾译文占位符检出', () => {
  assert.equal(extractSongId('22813580'), '22813580');
  assert.equal(extractSongId('https://music.163.com/#/song?id=22813580&uct2=abc'), '22813580');
  assert.equal(extractSongId('https://y.music.163.com/m/song?id=5202520&app_version=9'), '5202520');
  assert.equal(extractSongId('not-a-song'), '');
  assert.ok(review('=', '译文').some(w => /无效占位字符/.test(w)));
});

test('单文件 · 明确译文标记在自动模式选右栏，用户显式指定栏优先', () => {
  const text = '[00:01.20]甲';
  for (const name of ['测试_译文.lrc', 'test_trans.lrc', 'test.zh-CN.lrc', '曲名【翻譯】.lrc']) {
    const f = named(name, text);
    const auto = arrange([f], 'auto', false, 'auto');
    assert.equal(auto.original, null);
    assert.equal(auto.translated, text);
    assert.match(auto.notes.join(''), /译文栏/);
    const manual = arrange([f], 'orig', false, 'auto');
    assert.equal(manual.original, text);
    assert.equal(manual.translated, null);
    assert.equal(manual.notes.length, 0);
  }
  assert.equal(arrange([named('transition.lrc', text)], 'auto', false, 'auto').original, text);
  const both = arrange([named('测试_译文.lrc', '[00:01.20]A\n' + text)], 'auto', false, 'auto');
  assert.equal(both.original, '[00:01.20]A');
  assert.equal(both.translated, text);
  assert.match(both.notes.join(''), /双语/);
});

test('原文已锁定 · 错选原文或与原文明显重复时先警告，不静默写入译文', () => {
  const original = '[00:02.00]A\n[00:02.90]\n[00:03.50]B';
  const f = named('测试_原文.lrc', '[00:02.000]A\n[00:03.500]B');
  const auto = arrange([f], 'auto', true, 'auto');
  assert.equal(auto.original, null);
  assert.match(auto.notes.join(''), /原文栏已锁定/);
  const explicit = arrange([f], 'trans', true, 'auto');
  assert.equal(explicit.notes.length, 0);
  const result = plan(explicit, [original, '']);
  assert.equal(result.text[0], null);
  assert.equal(result.text[1], original);
  assert.match(result.notes.join(''), /重复导入/);
  const plain = plan(arrange([named('a.txt', 'A\nB')], 'auto', true, 'auto'), [original, '']);
  assert.match(plain.notes.join(''), /重复导入/);
});

test('校对 · 对比原始标签、空轴、同栏倒序并给出未排序前的准确行号', () => {
  const orig = '[00:01.20]A\n[00:02.00]\n[00:03.50]B';
  const trans = '[00:03.500]乙\n[00:01.200]甲\n[00:04.000]';
  const result = diff(orig, trans);
  assert.equal(result.orig.length, 2);
  assert.equal(result.origAll.length, 3);
  assert.equal(result.transAll.length, 3);
  assert.deepEqual(Array.from(result.details, d => [d.kind, d.side, d.line, d.ms]), [
    ['missingEmpty', 0, 2, 2000], ['extraEmpty', 1, 3, 4000],
    ['format', 1, 2, 1200], ['format', 1, 1, 3500], ['order', 1, 2, 1200]
  ]);
  assert.match(result.issues.join(''), /00:01\.200.*00:01\.20\]/);
  assert.equal(diff('[00:01]A', '[00:01.000]甲').details[0].kind, 'format');
  assert.equal(diff('[00:03.50]B\n[00:01.20]A', '[00:01.20]甲\n[00:03.50]乙').details[0].side, 0);
  assert.equal(diff(orig, '[00:01.20]甲\n[00:02.00]\n[00:03.50]乙').issues.length, 0);
  const left = plan({ original: orig, translated: null, notes: [] }, ['', trans]);
  assert.equal(left.text[1], null);
  assert.equal(left.details.length, result.details.length);
  assert.equal(left.realigned, null);
});

test('导入 · 原译同时写入也沿用原词精度和间奏，原文单独写入不改已有译文', () => {
  const orig = '[00:01.20]A\n[00:02.00]\n[00:03.500]B';
  const trans = '[00:01.20]甲\n[00:02.00]\n[00:03.500]乙';
  const files = [named('o_orig.lrc', orig), named('t_trans.lrc', '[00:01.200]甲\n[00:03.50]乙')];
  const result = plan(arrange(files, 'auto', false, 'auto'), ['', '']);
  assert.deepEqual(Array.from(result.text), [orig, trans]);
  assert.equal(result.details.length, 0);
  assert.match(result.notes.join(''), /补齐原词中的 1 行空时间轴/);
  const single = plan(arrange([files[0]], 'orig', false, 'auto'), ['', '[00:01.200]甲']);
  assert.equal(single.text[1], null);
  assert.ok(single.details.some(d => d.kind === 'format'));
  assert.ok(single.details.some(d => d.kind === 'missingEmpty'));
  const txt = plan(arrange([named('t.txt', '甲\n乙')], 'trans', true, 'auto'), [orig, '']);
  assert.equal(txt.text[1], trans);
  assert.equal(txt.details.length, 0);
});

test('LRC · 空标签不抢占同刻原文，保留间奏、混合精度，偏移和倍率不损失毫秒', () => {
  const orig = '[00:01.20]A\n[00:02.0]\n[00:03.505]B';
  const trans = '[00:01.20]甲\n[00:02.0]\n[00:03.505]乙';
  const exported = exportText(orig, trans, 'lrc');
  assert.equal(exported, '[00:01.20]A\n[00:01.20]甲\n[00:02.0]\n[00:03.505]B\n[00:03.505]乙\n');
  const imported = named('both.lrc', '[00:01.20]\n' + exported);
  assert.deepEqual(Array.from(plan(arrange([imported], 'auto', false, 'auto'), ['', '']).text), [orig, trans]);
  const srt = exportText(orig, trans, 'srt');
  assert.match(srt, /00:00:01,200 --> 00:00:02,000/);
  assert.equal(parse('back.srt', srt).orig.length, 2);
  assert.equal(lrcText(lrc('[00:01.20]X\n[offset:+10]').orig), '[00:01.21]X');
  assert.equal(lrcText(lrc('[00:01.20]X\n[offset:+5]').orig), '[00:01.205]X');
  assert.equal(transform('[00:01.20]A\n[00:01.21]B', ms => ms / 2), '[00:00.60]A\n[00:00.605]B');
});

test('日中双语 SRT · 含全汉字的歧义行逐时标明，切到首行原文可完整拆分', () => {
  const raw = exportText('[00:01.20]東京\n[00:03.50]続き', '[00:01.20]东京\n[00:03.50]下文', 'srt');
  const auto = named('mixed.srt', raw);
  assert.deepEqual(Array.from(auto.ambiguous), [1200]);
  assert.match(auto.notes.join(''), /00:01\.200.*首行原文/);
  const partial = plan(arrange([auto], 'auto', true, 'auto'), ['[00:01.20]東京\n[00:03.50]続き', '']);
  assert.ok(partial.details.some(d => d.kind === 'missing' && d.ms === 1200));
  const bi = parse('mixed.srt', raw, 'bi');
  assert.equal(bi.ambiguous.length, 0);
  assert.deepEqual(Array.from(bi.trans, r => r.text), ['东京', '下文']);
});
