import test from 'node:test';
import assert from 'node:assert/strict';
import { page, file, waitFor, delay, wiki } from './editor-fixture.mjs';

// 通过已构建的脚本、真实 Quill 和工具栏事件验证。输入均为合成样例，不连接站内或 AI 服务。
const draft = (p, name) => p.root().querySelector('[data-draft="' + name + '"]');
const history = p => p.root().querySelector('.ncm-drafts select');
const previewVisible = p => !p.root().querySelector('.preview').hidden;
const setPair = (p, a, b) => {
  p.editors[0].setText(a, 'user');
  p.editors[1].setText(b, 'user');
};
async function click(p, key) {
  assert.equal(p.button(key).disabled, false, key + ' 不应禁用 · ' + p.status());
  p.click(key);
  await p.ready();
}
async function switchSong(p, id) {
  const old = p.root();
  p.w.location.hash = '#/' + wiki(id);
  await waitFor(() => !old.host.isConnected, '切换歌曲 ' + id);
  await p.ready();
}

test('统一标签按毫秒匹配原文，补齐间奏，未翻的句子仍缺译', async t=>{
  const p=page(t,{quick:false});
  const a='[00:01.10]A\n[00:02.00]\n[00:03.020]B\n[00:04.50]C';
  const b='[00:04.500]丙\n[00:01.100]甲';
  setPair(p,a,b);
  await click(p,'check');
  assert.match(p.status(),/顺序倒退/);
  assert.equal(p.button('normalize').hidden,false);
  await click(p,'normalize');
  assert.match(p.status(),/缺译/);
  assert.deepEqual(p.storage,[a,b]);
  await click(p,'confirm');
  assert.deepEqual(p.storage,[a,'[00:01.10]甲\n[00:02.00]\n[00:04.50]丙']);
  await click(p,'undo');
  assert.deepEqual(p.storage,[a,b]);
});

test('导入预览能看到相差 80 ms，点击校对不丢预览，未确认不平移',async t=>{
  const p=page(t,{quick:false});
  p.drop(file('o_orig.lrc','[00:01.00]A'),file('t_trans.lrc','[00:01.08]甲'));
  await p.ready();
  assert.match(p.root().querySelector('.stateLabel').textContent,/\+80 ms/);
  await click(p,'check');
  await click(p,'shift');
  assert.ok(previewVisible(p));
  assert.deepEqual(p.storage,['','']);
  await click(p,'align');
  await click(p,'confirm');
  assert.deepEqual(p.storage,['[00:01.00]A','[00:01.00]甲']);
});

test('未完成的草稿保留不完整时间标签，经全文预览后原样恢复',async t=>{
  const p=page(t);
  const text='[00:01.00]A\n[00:02.';
  setPair(p,text,'[00:01.00]甲');
  draft(p,'save').click();
  p.editors[0].setText('','user');
  draft(p,'preview').click();
  await p.ready();
  assert.equal(p.root().querySelector('.source').open,true);
  assert.equal(p.storage[0],'');
  await click(p,'confirm');
  assert.equal(p.storage[0],text);
});

test('先导歌词再单独补备注，撤销先清资料，下一次撤销才恢复歌词', async t => {
  const p = page(t, { quick: false });
  const notes = p.doc.createElement('textarea');
  notes.id = 'notes';
  p.doc.body.append(notes);
  p.drop(file('a.lrc', '[00:01.000]A'));
  await p.ready();
  assert.ok(previewVisible(p));
  await click(p, 'confirm');
  assert.deepEqual(p.storage, ['[00:01.000]A', '']);
  p.drop(file('a.wiki.json', JSON.stringify({ songId: '100', remark: '待复核' })));
  await p.ready();
  assert.equal(notes.value, '待复核');
  assert.match(p.button('undo').textContent, /资料/);
  await click(p, 'undo');
  assert.equal(notes.value, '');
  assert.deepEqual(p.storage, ['[00:01.000]A', '']);
  assert.match(p.button('undo').textContent, /歌词/);
  await click(p, 'undo');
  assert.deepEqual(p.storage, ['', '']);
  assert.ok(p.button('undo').disabled);
});

test('撤销百科资料逐项检查，保留手改备注，只撤回未改的资料来源', async t => {
  const p = page(t);
  const [notes, source] = ['notes', 'source'].map(id => {
    const input = p.doc.createElement('textarea');
    input.id = id;
    p.doc.body.append(input);
    return input;
  });
  p.drop(file('b.wiki.json', JSON.stringify({ remark: '初稿', source: '测试资料' })));
  await p.ready();
  assert.deepEqual([notes.value, source.value], ['初稿', '测试资料']);
  notes.value = '人工更正';
  notes.dispatchEvent(new p.w.Event('input', { bubbles: true }));
  await click(p, 'undo');
  assert.deepEqual([notes.value, source.value], ['人工更正', '']);
  assert.match(p.status(), /保留/);
  assert.equal(p.events.length, 0);
});

test('草稿先比较、再预览，确认前手改不覆盖，重新预览确认后两栏都可撤销', async t => {
  const p = page(t);
  const saved = ['[00:01.20]旧原文', '[00:01.20]旧译文'];
  const edited = ['[00:01.20]新原文', '[00:01.20]新译文'];
  setPair(p, ...saved);
  draft(p, 'save').click();
  assert.equal(history(p).options.length, 1);
  setPair(p, ...edited);
  draft(p, 'compare').click();
  assert.match(p.root().querySelector('.ncm-drafts .diff').textContent, /旧译文/);
  draft(p, 'preview').click();
  await p.ready();
  assert.ok(previewVisible(p));
  assert.deepEqual(p.storage, edited);
  edited[1] = '[00:01.20]确认前手改';
  p.editors[1].setText(edited[1], 'user');
  await click(p, 'confirm');
  assert.deepEqual(p.storage, edited);
  assert.match(p.status(), /变化|过期/);
  draft(p, 'preview').click();
  await p.ready();
  assert.ok(previewVisible(p));
  await click(p, 'confirm');
  assert.deepEqual(p.storage, saved);
  await click(p, 'undo');
  assert.deepEqual(p.storage, edited);
});

test('草稿跳过锁定原文，两栏锁定时不写，切歌后旧预览、按钮与历史隔离', async t => {
  const p = page(t);
  setPair(p, '[00:01.00]初稿', '[00:01.00]初译');
  draft(p, 'save').click();
  setPair(p, '[00:01.00]定稿', '[00:01.00]复译');
  p.editors[0].disable();
  await waitFor(() => p.button('orig').disabled, '锁定原文');
  draft(p, 'preview').click();
  await p.ready();
  assert.ok(previewVisible(p));
  await click(p, 'confirm');
  assert.deepEqual(p.storage, ['[00:01.00]定稿', '[00:01.00]初译']);
  p.editors[1].setText('[00:01.00]人工译文', 'user');
  p.editors[1].disable();
  await waitFor(() => p.button('trans').disabled, '锁定译文');
  const oldPreview = draft(p, 'preview');
  oldPreview.click();
  await p.ready();
  assert.equal(previewVisible(p), false);
  assert.match(p.status(), /可写栏|锁定/);
  p.editors[1].enable();
  await waitFor(() => !p.button('trans').disabled, '解除译文锁定');
  oldPreview.click();
  await p.ready();
  assert.ok(previewVisible(p));
  const oldConfirm = p.button('confirm');
  await switchSong(p, '202');
  oldPreview.click();
  oldConfirm.click();
  assert.equal(history(p).options.length, 0);
  assert.equal(previewVisible(p), false);
  assert.deepEqual(p.storage, ['[00:01.00]定稿', '[00:01.00]人工译文']);
  await switchSong(p, '100');
  assert.equal(history(p).options.length, 1);
});

test('自动保存默认关闭，开启后只保存完整的双栏回读，关闭后保留旧稿', async t => {
  const p = page(t);
  const toggle = p.root().querySelector('.ncm-drafts input[type=checkbox]');
  assert.equal(toggle.checked, false);
  toggle.click();
  assert.equal(history(p).options.length, 0);
  p.drop(file('pair.lrc', '[00:01.000]A\n[00:01.000]甲'));
  await p.ready();
  assert.deepEqual(p.storage, ['[00:01.000]A', '[00:01.000]甲']);
  await waitFor(() => history(p).options.length === 1, '自动保存双栏稿', 4000);
  const stored = () => JSON.parse(p.w.localStorage.getItem('ncm-wiki:drafts:v2:100'));
  assert.deepEqual(stored()[0].text, p.storage);
  assert.equal(stored()[0].auto, true);
  toggle.click();
  p.editors[0].setText('[00:01.000]B', 'user');
  p.editors[0].root.dispatchEvent(new p.w.Event('input', { bubbles: true }));
  await delay(30);
  await switchSong(p, '202'); // 若有等待写入的旧稿，切歌时也会触发保存。
  assert.equal(p.root().querySelector('.ncm-drafts input').checked, false);
  assert.deepEqual(stored()[0].text, ['[00:01.000]A', '[00:01.000]甲']);
  assert.equal(history(p).options.length, 0);
});

async function openAI(p) {
  p.doc.documentElement.dataset.ncmWikiAi = '1';
  p.button('aiTranslate').closest('details').open = true;
  await waitFor(() => p.root().querySelector('[data-ai-song]').textContent, '展开 AI 面板');
}
function scope(p, mode, ranges = '') {
  const select = p.root().querySelector('[data-scope]');
  select.value = mode;
  select.dispatchEvent(new p.w.Event('change', { bubbles: true }));
  const input = p.root().querySelector('[data-ranges]');
  assert.equal(input.hidden, mode !== 'selected');
  input.value = ranges;
}
const prepare = p => p.button('aiTranslate').dispatchEvent(new p.w.CustomEvent('ncm-ai-prepare', { cancelable: true }));
const aiMessage = p => p.button('aiTranslate').closest('details').querySelector('[role=status]').textContent;
async function request(p) {
  assert.ok(prepare(p), aiMessage(p));
  const data = p.root().querySelector('[data-ai-song]').dataset;
  const rows = JSON.parse(data.origLines);
  await click(p, 'aiTranslate');
  assert.equal(data.origLines, undefined);
  return rows;
}
function reply(p, rows, button = p.button('aiTranslate')) {
  const translated = rows.map(r => ({ ...r, translation: '译' + r.text }));
  button.dispatchEvent(new p.w.CustomEvent('ncm-ai-result', { detail: JSON.stringify({ rows: translated, transOnly: true }) }));
}
async function confirmAI(p, expected) {
  const before = [...p.storage];
  assert.equal(p.root().querySelector('.aiFields pre')?.textContent, expected, aiMessage(p));
  assert.equal(p.button('aiApply').closest('[hidden]'), null);
  await click(p, 'aiApply');
  assert.ok(previewVisible(p));
  assert.deepEqual(p.storage, before);
  await click(p, 'confirm');
  assert.deepEqual(p.storage, [before[0], expected]);
}

test('只补缺译只发送缺失的有效原词，保留人工译文、混合精度和间奏', async t => {
  const p = page(t);
  setPair(p, '[00:01.10]A\n[00:02.125]B\n[00:03.00]\n[00:04.010]D',
    '[00:01.10]人工甲\n[00:02.125]\n[00:04.010]人工丁');
  p.editors[0].disable();
  await waitFor(() => p.button('orig').disabled, '锁定原文');
  await openAI(p);
  assert.equal(p.root().querySelector('[data-scope]').value, 'missing');
  const rows = await request(p);
  assert.deepEqual(rows, [{ ms: 2125, text: 'B' }]);
  reply(p, rows);
  await confirmAI(p, '[00:01.10]人工甲\n[00:02.125]译B\n[00:03.00]\n[00:04.010]人工丁');
  assert.equal(prepare(p), false);
  assert.match(aiMessage(p), /没有缺译/);
});

test('指定行重译按实际行号取最新快照，排除空轴和重复行，保留未选行', async t => {
  const p = page(t);
  setPair(p, '[00:01.00]A\n[00:02.000]\n[00:03.00]C\n[00:04.00]D',
    '[00:01.00]甲\n[00:02.000]\n[00:03.00]手改丙\n[00:04.00]丁');
  await openAI(p);
  scope(p, 'selected', '9');
  assert.equal(prepare(p), false);
  assert.match(aiMessage(p), /范围/);
  scope(p, 'selected', '1-2，4,4');
  p.editors[0].setText('[00:01.00]A\n[00:02.000]\n[00:03.00]C\n[00:04.00]D2', 'user');
  const rows = await request(p);
  assert.deepEqual(rows, [{ ms: 1000, text: 'A' }, { ms: 4000, text: 'D2' }]);
  reply(p, rows);
  await confirmAI(p, '[00:01.00]译A\n[00:02.000]\n[00:03.00]手改丙\n[00:04.00]译D2');
});

test('全文重译时拒绝错轴返回和请求期间已手改的旧结果', async t => {
  const p = page(t);
  setPair(p, '[00:01.000]A\n[00:02.000]B', '[00:01.000]人工');
  await openAI(p);
  scope(p, 'all');
  const rows = await request(p);
  assert.deepEqual(rows, [{ ms: 1000, text: 'A' }, { ms: 2000, text: 'B' }]);
  reply(p, [{ ...rows[0], ms: 900 }, rows[1]]);
  assert.match(aiMessage(p), /不符/);
  assert.equal(p.root().querySelector('.aiFields pre'), null);
  const again = await request(p);
  p.editors[1].setText('[00:01.000]人工更正', 'user');
  reply(p, again);
  assert.match(aiMessage(p), /变化/);
  assert.equal(p.root().querySelector('.aiFields pre'), null);
  assert.ok(p.button('aiApply').closest('[hidden]'));
  assert.equal(previewVisible(p), false);
  assert.equal(p.storage[1], '[00:01.000]人工更正');
});

test('切歌后上一首的延迟结果不能进入当前曲目的翻译草稿', async t => {
  const p = page(t);
  setPair(p, '[00:01.000]A', '');
  await openAI(p);
  const old = p.button('aiTranslate');
  const stale = await request(p);
  await switchSong(p, '202');
  setPair(p, '[00:01.000]B', '');
  await openAI(p);
  const fresh = await request(p);
  reply(p, stale, old);
  assert.equal(p.root().querySelector('.aiFields pre'), null);
  reply(p, fresh);
  await confirmAI(p, '[00:01.000]译B');
});

test('外部 AI 按当前范围复制，转义围栏，拖回仅预览并合并所选译文', async t => {
  const p = page(t,{quick:true});
  const orig='[00:01.00]North Pier\n[00:02.00]Ticket office\n[00:03.00]Last ferry';
  setPair(p,orig,'[00:01.00]北码头\n[00:02.00]售票处');
  const root=p.root(), scope=root.querySelector('[data-scope]');
  const sent=[];
  Object.defineProperty(p.w.navigator,'clipboard',{value:{writeText:async s=>sent.push(s)}});
  assert.equal(p.button('aiCopyPrompt').closest('details').open,false);
  root.querySelector('[data-ai-hint]').value='```请核对用词';
  await click(p,'aiCopyPrompt');
  assert.match(sent[0],/Last ferry/);
  assert.doesNotMatch(sent[0],/North Pier|Ticket office|售票处/);
  assert.equal(sent[0].split('```').length,3);
  scope.value='selected';
  scope.dispatchEvent(new p.w.Event('change'));
  root.querySelector('[data-ranges]').value='2';
  await click(p,'aiCopyPrompt');
  assert.match(sent[1],/100_ai_patch\.lrc/);
  assert.match(sent[1],/Ticket office/);
  assert.doesNotMatch(sent[1],/North Pier|Last ferry|售票处/);
  const pair='[00:02.000]Ticket office\n[00:02.000]售票窗口';
  for (const [name,raw] of [['101_ai_patch.lrc',pair],['100_ai_patch.lrc',pair.replace('Ticket office','Wrong')],['100_ai_patch.lrc',pair.replaceAll('00:02','00:01')],['100_ai_patch.lrc',pair.split('\n')[0]]]) {
    p.drop(file(name,raw));await p.ready();
    assert.equal(previewVisible(p),false,p.status());
    assert.match(p.status(),/本曲|不符|成对/);
  }
  p.drop(file('100_ai_patch.lrc',pair));await p.ready();
  assert.equal(previewVisible(p),true,p.status());
  assert.match(p.storage[1],/售票处/);
  await click(p,'confirm');
  assert.deepEqual(p.storage,[orig,'[00:01.00]北码头\n[00:02.00]售票窗口']);
});

test('外部任务单在无原文时提示提供录音，指定行无效时不复制', async t => {
  const p=page(t);
  const sent=[];
  Object.defineProperty(p.w.navigator,'clipboard',{value:{writeText:async s=>sent.push(s)}});
  await click(p,'aiCopyPrompt');
  assert.match(sent[0],/100_bilingual\.lrc/);
  assert.match(sent[0],/明确提供的音频/);
  p.root().querySelector('[data-scope]').value='selected';
  await click(p,'aiCopyPrompt');
  assert.equal(sent.length,1);
  assert.match(p.status(),/填写/);
});
