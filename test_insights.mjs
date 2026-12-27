import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('./insights.js', import.meta.url), 'utf8');
const { rankVersions, lyricInsights } = vm.runInNewContext(
  '(function(){"use strict";\n' + source + '\nreturn { rankVersions, lyricInsights };})()'
);
const reference = { id:'8', name:'North Pier', artist:'Port Guide', album:'Harbor Loop', durationMs:175000 };
const track = (id, extra = {}) => ({ ...reference, id:String(id), ...extra });
const ids = items => Array.from(items, s => s.id);

test('同曲 · 不改写输入，排除自身、合并重复 ID 和无 ID 项，分数相同时保持原次序', () => {
  const data = Object.freeze([
    reference, track(3, { artist:'' }), track(2), track(3, { customField:'保留' }), track(4),
    track(''), track('', { name:'ＮＯＲＴＨ ＰＩＥＲ' }), null, {}
  ].map(Object.freeze));
  const ranked = rankVersions(Object.freeze(reference), data);
  assert.deepEqual(ids(ranked), ['3','2','4','']);
  assert.equal(ranked[0].customField, '保留');
  assert.equal(data[3].score, undefined);
  for (const x of ranked) {
    assert.ok(Number.isInteger(x.score) && x.score >= 0 && x.score <= 100);
    assert.equal(x.deltaMs, 0);
    assert.match(x.kind, /同名/);
    assert.ok(x.reasons.includes('艺人相同'));
    assert.match(x.cautions.join(''), /无法确认同一录音/);
  }
});

test('同曲 · 同名同长度的现场、翻唱、混音、伴奏、重制、变速与外语版不能混为一谈', () => {
  const items = ['(Live at Hall)', '（翻唱）', '(2020 Remaster)', '- Club Mix', '(Off Vocal)', '(Slowed)', '(Japanese Ver.)', '(Acoustic)'];
  const result = rankVersions(reference, [...items.map((part,i) => track(i, {name:'North Pier ' + part})), track(11)]);
  assert.equal(result[0].id, '11');
  const labels = ['现场','翻唱','重制','混音','伴奏','变速','语种','改编'];
  for (const [i, expected] of labels.entries()) {
    const r = result.find(x => x.id === String(i));
    assert.ok(r.kind.includes(expected), r.kind);
    assert.ok(r.score < result[0].score);
    assert.ok(r.cautions.some(m => m.includes('版本')));
  }
  assert.ok(result.find(r => r.id==='2').score > result.find(r => r.id==='4').score);
  const reverse = rankVersions({ ...reference, name:'North Pier (Live)' }, [track(5), track(6, {name:'North Pier (Live)'})]);
  assert.deepEqual(ids(reverse), ['6','5']);
  assert.match(reverse[1].cautions.join(''), /参考曲标注现场/);
});

test('同曲 · 括号异名、艺术家顺序、专辑曲序与分曲编号分别处理', () => {
  const ref = { ...reference, name:'01. 北港 (North Port)', artist:'Harbor Guide、Dock A' };
  const out = rankVersions(ref, [
    track(1, { name:'North Port', artist:'Dock A & Harbor Guide' }),
    track(2, { name:'03. 北港', artist:'Dock A、Harbor Guide' }),
    track(3, { name:'北港', artist:'Other' }),
    track(4, { name:'北港', artist:'Harbor Guide' })
  ]);
  assert.deepEqual(ids(out), ['2','1','4','3']);
  assert.equal(out[1].kind, '异名候选');
  assert.match(out[0].cautions.join(''), /序号/);
  assert.match(out[2].cautions.join(''), /部分艺人/);
  assert.match(out[3].cautions.join(''), /同名作品/);
  const pair = rankVersions({ ...reference, name:'Interlude Ⅱ' }, [
    track(1, {name:'Interlude I'}), track(2, {name:'Interlude 2'}), track(3, {name:'Interlude'})
  ]);
  assert.equal(pair[0].id, '2');
  assert.ok(pair.slice(1).every(x => x.kind === '曲序不同' && x.score < 30));
});

test('同曲 · 近名同长与只有时长的参考均不应高分，曲长差有正负号', () => {
  const result = rankVersions(reference, [
    track(1, {name:'North Pier Road'}), track(2, {name:'North Pear'}), track(3, {name:'Old City'}),
    track(4, {durationMs:195000}), track(5, {durationMs:174500}), track(6, {durationMs:0})
  ]);
  assert.equal(result[0].id, '5');
  assert.equal(result[0].deltaMs, -500);
  assert.ok(result.filter(x=>+x.id<=3).every(x=>x.score<=34));
  assert.equal(result.find(x=>x.id==='4').deltaMs, 20000);
  assert.match(result.find(x=>x.id==='4').cautions.join(''), /时长差/);
  assert.equal(result.find(x=>x.id==='6').deltaMs, null);
  assert.ok(rankVersions({ durationMs:175000 }, [track(1)])[0].score<35);
  assert.equal(rankVersions(null, null).length, 0);
});

test('同曲 · 没有时长和专辑时仍将异版排在原版之后，识别中文后缀与专辑标注', () => {
  const ref = { name:'北港', artist:'甲' };
  const versions = rankVersions(ref, [
    { ...ref, id:'1', name:'北港重制版' },
    { ...ref, id:'2', album:'Live at West Station' },
    { ...ref, id:'3', name:'北港粤语版' },
    { ...ref, id:'4' }
  ]);
  assert.equal(versions[0].id, '4');
  assert.ok(versions.slice(1).every(x => x.score < versions[0].score));
  assert.equal(versions.find(x=>x.id==='1').kind, '重制版');
  assert.equal(versions.find(x=>x.id==='2').kind, '现场版');
  assert.match(versions.find(x=>x.id==='3').kind, /语种/);
});

test('体检 · 时间错误不阻断其余行，定位编辑器行号，区分同刻重复和跨段副歌', () => {
  const source = '[ti:Harbor]\n[00:00.00]作曲：示例\n[00:01.00]Pier\n[00:61.30]Gate\n[00:01]Pier\n[00:09.0]Pier\n错行';
  const issues = lyricInsights(source, '');
  assert.deepEqual(Array.from(issues, r=>[r.kind,r.side,r.line,r.ms,r.severity]), [
    ['tag',0,4,null,'error'], ['duplicate',0,5,1000,'error'], ['tag',0,7,null,'error']
  ]);
  assert.equal(lyricInsights('[00:01.00][01:30.00]Harbor gate\n[00:08.00]\n[00:12.00]La la la', '').length, 0);
});

test('体检 · 按毫秒识别疑似错行、缺译和占位，不对空轴和署名报缺译', () => {
  const source = '[00:00]作词：甲\n[00:01.20]Gate\n[00:02.00]\n[00:03.00]Pier\n[00:05.00]Beacon\n[00:07.00]Tower';
  const trans = '[00:01.210]大门\n[00:05.000]=\n[00:07.000]塔楼';
  const issues = lyricInsights(source, trans);
  assert.deepEqual(Array.from(issues, r=>[r.kind,r.side,r.line,r.ms]).sort(), [
    ['shift',1,1,1210], ['placeholder',1,2,5000], ['missing',0,4,3000]
  ].sort());
  assert.match(issues.find(x=>x.kind==='shift').message, /第 2 行.*10 毫秒/);
  assert.equal(lyricInsights('[00:02]Dock', '').length, 0);
  assert.equal(lyricInsights('[00:02]Dock', '', {expectTranslation:true})[0].kind, 'missing');
});

test('体检 · 中文译栏的未译、外语长句和邻行误贴，豁免短专名与拟声', () => {
  const source = ['The station is closed', 'Pier entrance', 'South station', 'North station', 'Tokyo', 'Oh oh'];
  const translation = ['The station is closed!', 'Please check the gate', 'North station', '北站', 'Tokyo', 'Oh oh'];
  const issues = lyricInsights(source.join('\n'), translation.join('\n'), {targetLanguage:'zh'});
  assert.deepEqual(Array.from(issues, r=>[r.kind,r.line]).sort(), [['language',2],['shift',3],['untranslated',1]].sort());
  assert.ok(issues.every(r=>r.side===1 && r.ms===null && r.message));
  assert.equal(lyricInsights('站台一\n站台二', 'Platform number one\nPlatform number two').length, 0);
});

test('体检 · 时间偏移、过密、重复、长行和超出曲长，严重错误排在提示前', () => {
  const source = ['[offset:+100]', '[00:01.000]North Gate', '[00:01.100]Harbor', '[00:02.00]North Pier',
    '[00:02.300]North Pier', '[00:04.00]' + '海港候船厅'.repeat(12), '[00:06.00]Final stop', '[00:08.00]'].join('\n');
  const issues = lyricInsights(source, '', {durationMs:6050});
  assert.deepEqual(Array.from(issues, r=>r.kind).sort(), ['dense','duration','long','repeat']);
  assert.equal(issues.find(x=>x.kind==='duration').ms, 6100);
  assert.equal(lyricInsights(source + '\n[00:80.2]X', '', {maxIssues:1})[0].severity, 'error');
});

test('体检 · 拟声与缩写不误判，中文占多数时才自动提示长外语片段', () => {
  assert.equal(lyricInsights('Harbor Station\nFerry service', 'Harbor Station\nNYC METRO').length, 0);
  const rows = lyricInsights('A\nB\nC\nD\nE', '东站\n西站\n北门\nWest side entrance\n哦哦哦');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, 'language');
  assert.equal(rows[0].line, 4);
  assert.equal(lyricInsights('m'.repeat(1000) + 'x', '')[0].kind, 'long');
});
