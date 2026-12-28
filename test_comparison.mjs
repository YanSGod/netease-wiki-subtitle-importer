import test from 'node:test';
import assert from 'node:assert/strict';
import { page, file, waitFor } from './editor-fixture.mjs';

// 始终通过真实按钮、输入和拖放事件操作。校对和重新预览均不应提前写入 Quill。
function comparison(t) {
  const p = page(t, { quick: false });
  const find = selector => p.root().querySelector('.preview ' + selector);
  const row = ms => {
    const r = find('.pair[data-time="' + ms + '"]');
    assert.ok(r, '缺少对照行 ' + ms + ' ms，当前提示为 ' + p.status());
    return r;
  };
  const cell = (ms, side) => row(ms).querySelector('textarea[data-side="' + side + '"]');
  const pair = ms => [cell(ms, 0).value, cell(ms, 1).value];
  const label = ms => row(ms).querySelector('.stateLabel').textContent;
  const visible = () => Array.from(p.root().querySelectorAll('.pair[data-time]'), el => +el.dataset.time);
  function edit(ms, side, text) {
    const el = cell(ms, side);
    assert.equal(el.readOnly, false);
    el.value = text;
    el.dispatchEvent(new p.w.Event('input', { bubbles: true }));
  }
  async function act(key) {
    const b = p.button(key);
    assert.ok(!b.hidden && !b.disabled, '操作不可用 ' + key + '，当前提示为 ' + p.status());
    b.click();
    await p.ready();
  }
  async function drop(...files) {
    p.drop(...files);
    await p.ready();
    assert.equal(p.root().querySelector('.preview').hidden, false, p.status());
  }
  async function recheck() {
    const b = find('[data-recheck]');
    assert.equal(b.hidden, false);
    b.click();
    await p.ready();
  }
  return { p, find, row, cell, pair, label, visible, edit, act, drop, recheck };
}

test('逐行校对 · 按时间合并，标出精度、间奏、缺译和重复句异译，可定位和筛选', async t => {
  const { p, find, row, pair, label, visible, act } = comparison(t);
  const a = '[00:01.20]Gate\n[00:02.00]\n[00:03.50]Pier\n[00:04.00]Market\n[00:05.00]Pier\n[00:06.00]Tower';
  const b = '[00:01.200]大门\n[00:03.50]码头\n[00:05.00]栈桥\n[00:06.00]塔楼';
  p.editors[0].setText(a, 'user');
  p.editors[1].setText(b, 'user');
  await act('check');
  assert.equal(p.button('confirm').hidden, true);
  assert.deepEqual(visible(), [1200, 2000, 3500, 4000, 5000, 6000]);
  assert.match(label(1200), /标签不同/);
  assert.match(row(1200).querySelector('.mark').textContent, /00:01\.20\s+00:01\.200/);
  assert.match(label(2000), /缺空轴/);
  assert.match(label(4000), /缺译/);
  assert.deepEqual(pair(4000), ['Market', '']);
  assert.deepEqual(pair(5000), ['Pier', '栈桥']);
  for (const ms of [3500, 5000]) assert.match(label(ms), /重复句异译/);
  assert.equal(label(6000), '已对齐');
  const located = [];
  p.editors.forEach((q, i) => Array.from(q.root.children).forEach((el, j) => {
    el.scrollIntoView = () => located.push([i, j + 1]);
  }));
  row(5000).querySelector('.mark button').click();
  assert.deepEqual(located, [[0, 5], [1, 3]]);
  find('[data-issues]').click();
  assert.deepEqual(visible(), [1200, 2000, 3500, 4000, 5000]);
  await act('cancel');
  assert.deepEqual(p.storage, [a, b]);
});

test('单文件 · 明确译文默认选右栏，切换两次仅在确认后沿用原文标签写右栏', async t => {
  const { p, pair, cell, act, drop } = comparison(t);
  const source = '[00:01.20]Gate';
  p.editors[0].setText(source, 'user');
  await drop(file('港口_译文.lrc', '[00:01.200]大门'));
  assert.match(p.button('confirm').textContent, /写入译文/);
  assert.deepEqual(pair(1200), ['Gate', '大门']);
  assert.equal(cell(1200, 0).readOnly, true);
  assert.equal(p.button('asTrans').hidden, true);
  await act('asOrig');
  assert.match(p.button('confirm').textContent, /写入原文/);
  assert.deepEqual(pair(1200), ['大门', '']);
  assert.equal(cell(1200, 1).readOnly, true);
  await act('asTrans');
  assert.deepEqual(pair(1200), ['Gate', '大门']);
  assert.deepEqual(p.storage, [source, '']);
  await act('confirm');
  assert.deepEqual(p.storage, [source, '[00:01.20]大门']);
});

test('双文件 · 从文件名识别出的原译顺序开始互换，两次交换可还原，单行交换单独生效', async t => {
  const { p, row, pair, act, drop, recheck } = comparison(t);
  await drop(file('port_trans.lrc', '[00:01.00]码头\n[00:03.00]灯塔'),
             file('port_orig.lrc', '[00:01.00]Pier\n[00:03.00]Beacon'));
  assert.deepEqual(pair(1000), ['Pier', '码头']);
  assert.equal(p.button('asTrans').hidden, true);
  await act('swapFiles');
  assert.deepEqual(pair(1000), ['码头', 'Pier']);
  assert.deepEqual(pair(3000), ['灯塔', 'Beacon']);
  await act('swapFiles');
  assert.deepEqual(pair(3000), ['Beacon', '灯塔']);
  row(3000).querySelector('.swap').click();
  assert.deepEqual(pair(1000), ['Pier', '码头']);
  assert.deepEqual(pair(3000), ['灯塔', 'Beacon']);
  assert.equal(p.button('swapFiles').disabled, true);
  assert.equal(p.button('confirm').disabled, true);
  await recheck();
  assert.deepEqual(p.storage, ['', '']);
  await act('confirm');
  assert.deepEqual(p.storage, ['[00:01.00]Pier\n[00:03.00]灯塔', '[00:01.00]码头\n[00:03.00]Beacon']);
});

test('SRT · 全汉字日文标出分栏待定，反复切换单语和首行拆分仍从原文件重算', async t => {
  const { p, pair, label, act, drop } = comparison(t);
  await drop(file('stations.srt', '1\n00:00:01,200 --> 00:00:03,500\n東京\n东京\n\n2\n00:00:03,500 --> 00:00:05,000\n次の駅\n下一站'));
  assert.match(label(1200), /分栏待定/);
  assert.deepEqual(pair(3500), ['次の駅', '下一站']);
  await act('asBi');
  assert.deepEqual(pair(1200), ['東京', '东京']);
  assert.equal(label(1200), '已对齐');
  await act('asMono');
  assert.deepEqual(pair(1200), ['東京 东京', '']);
  assert.deepEqual(pair(3500), ['次の駅 下一站', '']);
  await act('asBi');
  assert.deepEqual(p.storage, ['', '']);
  await act('confirm');
  assert.deepEqual(p.storage, ['[00:01.200]東京\n[00:03.500]次の駅', '[00:01.200]东京\n[00:03.500]下一站']);
});

test('SRT · 反向分栏后可以恢复自动识别，保留编码和曲目提醒，不覆盖表内修改', async t => {
  const { p, pair, act, drop, edit, recheck } = comparison(t);
  const source = '\ufeff1\n00:00:01,200 --> 00:00:03,500\n东门\nEast\nGate';
  await drop(file('12345_port.srt', Buffer.from(source, 'utf16le')));
  assert.equal(p.button('asAutoLines').hidden, true);
  assert.deepEqual(pair(1200), ['东门 East Gate', '']);
  await act('asTransFirst');
  assert.match(p.status(), /其他歌曲 ID/);
  assert.match(p.status(), /UTF-16LE/);
  assert.deepEqual(pair(1200), ['East Gate', '东门']);
  await act('asAutoLines');
  assert.deepEqual(pair(1200), ['东门 East Gate', '']);
  await act('asTransFirst');
  edit(1200, 1, '东侧入口');
  for (const key of ['asAutoLines', 'asBi', 'asMono', 'confirm']) assert.equal(p.button(key).disabled, true);
  assert.deepEqual(p.storage, ['', '']);
  await recheck();
  await act('confirm');
  assert.deepEqual(p.storage, ['[00:01.200]East Gate', '[00:01.200]东侧入口']);
  await act('undo');
  assert.deepEqual(p.storage, ['', '']);
});

test('SRT · 改分行方式保留仅导译文的选择，锁定原文后仍只写右栏', async t => {
  const { p, pair, act, drop } = comparison(t);
  const source = '[00:01.20]East gate';
  p.editors[0].setText(source, 'user');
  const sample = file('port.srt', '00:01.200 --> 00:03.500\n东门\nEast Gate');
  await drop(sample);
  await act('asTrans');
  await act('asTransFirst');
  assert.deepEqual(pair(1200), ['East gate', '东门']);
  assert.equal(p.button('confirm').textContent, '确认写入译文');
  await act('cancel');
  p.editors[0].disable();
  await waitFor(() => p.button('orig').disabled, '原文锁定');
  await drop(sample);
  await act('asTransFirst');
  assert.equal(p.button('asBoth').hidden, true);
  await act('confirm');
  assert.deepEqual(p.storage, [source, '[00:01.20]东门']);
});

test('跨页修改 · 筛选从首个异常开始，恢复列表与翻页不丢修改，重审后缺译消除', async t => {
  const { p, find, pair, label, visible, edit, act, recheck } = comparison(t);
  const tags = Array.from({length: 75}, (_, i) => '[00:' + String(Math.floor(i / 2)).padStart(2, '0') + (i % 2 ? '.50]' : '.00]'));
  const originals = tags.map((tag, i) => tag + 'Stop ' + (i + 1));
  const translations = tags.map((tag, i) => tag + '第' + (i + 1) + '站');
  const old = translations.filter((_, i) => ![1, 40, 74].includes(i)).join('\n');
  p.editors[0].setText(originals.join('\n'), 'user');
  p.editors[1].setText(old, 'user');
  await act('check');
  const pager = find('.pairPager');
  const [prev, next] = pager.querySelectorAll('button');
  assert.equal(pager.hidden, false);
  assert.equal(prev.disabled, true);
  assert.equal(visible().length, 36);
  next.click();
  assert.match(label(20000), /缺译/);
  edit(20000, 1, '第41站');
  next.click();
  assert.equal(next.disabled, true);
  assert.deepEqual(visible(), [36000, 36500, 37000]);
  find('[data-issues]').click();
  assert.equal(pager.hidden, true);
  assert.deepEqual(visible(), [500, 20000, 37000]);
  assert.deepEqual(pair(20000), ['Stop 41', '第41站']);
  edit(500, 1, '第2站');
  edit(37000, 1, '第75站');
  find('[data-issues]').click();
  assert.equal(prev.disabled, true);
  assert.deepEqual(pair(500), ['Stop 2', '第2站']);
  await recheck();
  assert.equal(find('[data-issues]').disabled, true);
  assert.deepEqual(p.storage, [originals.join('\n'), old]);
  await act('confirm');
  assert.deepEqual(p.storage, [originals.join('\n'), translations.join('\n')]);
});

test('表内修改 · 重审前不能确认、换栏或用新文件覆盖，确认后仍可整体撤销', async t => {
  const { p, find, pair, edit, act, drop, recheck } = comparison(t);
  await drop(file('ports.lrc','[00:01.50]Gate\n[00:01.50]入口\n[00:02.50]Office\n[00:02.50]办公室'));
  edit(1500, 1, '北门');
  assert.equal(p.button('confirm').disabled, true);
  assert.equal(p.button('asOrig').disabled, true);
  assert.equal(find('.source').hidden, true);
  p.drop(file('other.lrc', '[00:01.50]Other'));
  assert.match(p.status(), /还有修改/);
  assert.deepEqual(pair(1500), ['Gate', '北门']);
  await recheck();
  assert.equal(find('.source').hidden, false);
  assert.match(find('.source pre').textContent, /北门/);
  assert.deepEqual(p.storage, ['', '']);
  await act('confirm');
  assert.deepEqual(p.storage, ['[00:01.50]Gate\n[00:02.50]Office', '[00:01.50]北门\n[00:02.50]办公室']);
  await act('undo');
  assert.deepEqual(p.storage, ['', '']);
});

test('原文锁定 · 左栏和交换受限，编辑区另有改动时拒绝用旧对照表重新预览', async t => {
  const { p, row, cell, edit, drop, recheck } = comparison(t);
  const source = '[00:01.00]Gate';
  p.editors[0].setText(source, 'user');
  p.editors[0].disable();
  await waitFor(() => p.button('orig').disabled, '左栏锁定');
  await drop(file('port_原文.lrc', source));
  assert.match(p.status(), /原文栏已锁定/);
  assert.match(p.status(), /重复导入/);
  assert.equal(p.button('asOrig').hidden, true);
  assert.equal(cell(1000, 0).readOnly, true);
  assert.equal(row(1000).querySelector('.swap').disabled, true);
  edit(1000, 1, '入口');
  p.editors[1].setText('[00:01.00]后来手改', 'user');
  await recheck();
  assert.match(p.status(), /变化/);
  assert.deepEqual(p.storage, [source, '[00:01.00]后来手改']);
  assert.equal(p.button('confirm').disabled, true);
});
