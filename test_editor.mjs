import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
import { page, waitFor, delay, file, script, fixture, wiki, base } from './editor-fixture.mjs';
import { samples } from './fixtures.mjs';

test(samples.route.label + ' · iframe 只挂一次、延迟 850 ms 添加双语、失焦、撤销与平移', async t => {
  const p = page(t, { id: samples.route.id, frame: true, second: false, delayAdd: 850 });
  p.w.eval(script);
  assert.equal(p.dom.window.document.querySelector('#ncm-subtitle-importer-bar'), null);
  assert.equal(p.doc.querySelectorAll('#ncm-subtitle-importer-bar').length, 1);
  assert.equal(p.wrapper.previousElementSibling.id, 'ncm-subtitle-importer-bar');
  assert.equal(p.doc.querySelector('.tLyric').parentElement, p.wrapper);
  p.drop(fixture('route', 'srt'));
  await p.ready();
  assert.match(p.status(), /已写入原文、译文/);
  assert.deepEqual(p.storage.map(s => s.split('\n').length), [47,47]);
  assert.ok(p.events.every(e => e.source === 'user'));
  const saved = p.storage.slice();
  for (const [i,q] of p.editors.entries()) {
    q.root.dispatchEvent(new p.w.Event('blur'));
    assert.equal(q.getText(), saved[i] + '\n');
  }
  assert.equal(p.button('undo').disabled,false);
  p.root().querySelector('input[type=number]').value = '-0.3';
  p.click('shift');
  await p.ready();
  for (const text of p.storage) assert.match(text, samples.route.local ? /^\[00:18\.200\]/ : /^\[00:02\.000\]/);
  p.click('undo');
  await p.ready();
  assert.deepEqual(p.storage, saved);
  assert.equal(p.button('undo').disabled, true);
  p.drop(fixture('route'));
  await p.ready();
  assert.match(p.status(), /相同/);
  assert.deepEqual(p.storage, saved);
});

test(samples.platform.label + ' · 28 组双语、保留西里尔字符与无损撤销', async t => {
  const p = page(t, { id: samples.platform.id, frame: true, fiber: true });
  const source = fixture('platform');
  p.drop(source);
  await p.ready();
  assert.deepEqual(p.storage.map(s => s.split('\n').length), [28,28]);
  assert.match(p.storage[0], /\p{Script=Cyrillic}/u);
  const rows = (await source.arrayBuffer()).toString('utf8').trim().split(/\r?\n/);
  for (const i of [0,1]) assert.equal(p.storage[i], rows.filter((_,j) => j % 2 === i).join('\n'));
  assert.ok(p.events.every(e => e.source === 'user'));
  p.click('check');
  await p.ready();
  assert.doesNotMatch(p.status(), /错位|缺译|段落注记/);
  p.click('undo');
  await p.ready();
  assert.deepEqual(p.storage, ['','']);
});

test(samples.gate.label + ' · 8 组双语，双锁定不得写入，解除锁定后可撤销', async t => {
  const p = page(t, { id: samples.gate.id, frame: true });
  p.editors.forEach(q => q.disable());
  await waitFor(() => p.button('auto').disabled,'双锁定');
  const source = fixture('gate');
  p.drop(source);
  await p.ready();
  assert.deepEqual(p.storage, ['', '']);
  assert.equal(p.events.length, 0);
  p.editors[1].enable();
  await waitFor(() => p.root().querySelector('.state').textContent.includes('锁定且为空'),'审核中');
  p.drop(source);
  await p.ready();
  assert.match(p.status(), /审核或加载/);
  assert.equal(p.events.length, 0);
  p.editors[0].enable();
  await waitFor(() => !p.button('auto').disabled, '原词解锁');
  p.drop(source);
  await p.ready();
  assert.deepEqual(p.storage.map(s => s.split('\n').length), [8,8]);
  const rows = (await source.arrayBuffer()).toString('utf8').trim().split(/\r?\n/);
  for (const i of [0,1]) assert.equal(p.storage[i], rows.filter((_,j) => j % 2 === i).join('\n'));
  p.click('check');
  await p.ready();
  assert.doesNotMatch(p.status(), /错位|缺译|段落注记/);
  p.click('undo');
  await p.ready();
  assert.deepEqual(p.storage, ['','']);
});

test('段落注记预警 · 含括号占位行强制先预览，确认后仍可检出注记提醒', async t => {
  const p = page(t, { id: '1882038907', frame: true, fiber: true });
  const sample = file('note.lrc', '[00:10.000](Verse 1)\n[00:10.000]（第一段占位）\n[00:20.000]Line two\n[00:20.000]第二句\n');
  p.drop(sample);
  await p.ready();
  assert.deepEqual(p.storage, ['', '']);
  assert.match(p.status(), /段落注记/);
  p.click('confirm');
  await p.ready();
  assert.deepEqual(p.storage.map(s => s.split('\n').length), [2,2]);
  p.click('check');
  await p.ready();
  assert.match(p.status(), /段落注记/);
});

test(samples.marker.label + ' · 纯音乐占位标识先提示，取消不写入', async t => {
  const p = page(t, {id:samples.marker.id,frame:true,second:false});
  p.drop(fixture('marker'));
  await p.ready();
  assert.match(p.status(),/纯音乐占位/);
  assert.equal(p.root().querySelector('.preview').hidden,false);
  p.click('cancel');
  await p.ready();
  assert.deepEqual(p.storage,['']);
  assert.equal(p.events.length,0);
});

test('单栏锁定 · 延迟更新、Fiber、对齐诊断和撤销不触碰原文', async t => {
  const p = page(t, { fiber: true });
  const o = '[00:01]a\n[00:02]b';
  p.editors[0].setText(o,'user');
  await delay(680);
  p.editors[0].disable();
  await waitFor(() => p.button('orig').disabled, '原文锁定');
  assert.match(p.root().querySelector('.state').textContent,/仅导译文/);
  p.drop(file('t.lrc','[00:01]甲\n[00:02.010]乙'));
  await p.ready();
  assert.match(p.status(),/第 2 行 \[00:02.000\]/);
  assert.match(p.status(),/错位.*00:02.010/);
  assert.equal(p.storage[1],'');
  assert.equal(p.button('align').hidden,false);
  p.click('align');
  await p.ready();
  assert.equal(p.button('align').hidden,true);
  assert.match(p.root().querySelector('pre').textContent, /00:02.000\]乙/);
  assert.equal(p.storage[1],'');
  p.click('cancel');
  await p.ready();
  p.drop(file('t.txt','一\n二'));
  await p.ready();
  assert.deepEqual(p.storage,[o,'[00:01.000]一\n[00:02.000]二']);
  p.click('undo');
  await p.ready();
  assert.deepEqual(p.storage,[o,'']);
  p.editors[1].disable();
  await waitFor(() => p.button('auto').disabled, '双锁定');
  p.drop(file('t.txt','译文'));
  await p.ready();
  assert.match(p.status(), /无可写/);
  assert.deepEqual(p.storage,[o,'']);
  assert.equal(p.button('lrc').disabled,false);
  p.editors[1].enable();
  await waitFor(() => !p.button('auto').disabled, '译文重新开放');
});

test('锁定与编辑器缺失 · 不使用 execCommand，DOM 禁用优先于 isEnabled', async t => {
  const p = page(t);
  delete p.editors[1].container.__quill;
  p.drop(file('x.lrc','[00:01]a\n[00:01]甲'));
  await p.ready();
  assert.match(p.status(), /Quill/);
  assert.deepEqual(p.storage,['','']);
  p.editors[1].container.__quill = p.editors[1];
  p.editors[0].container.classList.add('editorWrapperDisabled');
  await waitFor(() => p.button('orig').disabled, 'DOM 锁定');
  p.drop(file('t.txt','一'));
  await p.ready();
  assert.match(p.status(),/审核或加载/);
});

test('二次写入失败 · 恢复第一栏，未报告成功', async t => {
  const p = page(t);
  const original = p.editors[1].setText;
  p.editors[1].setText = () => {};
  const input = file('x.lrc','[00:01]a\n[00:01]甲');
  p.drop(input);
  await p.ready();
  assert.match(p.status(), /回读不一致.*已核对并恢复/);
  assert.deepEqual(p.storage,['','']);
  assert.equal(p.button('undo').disabled,true);
  assert.equal(p.button('retry').hidden,false);
  input.arrayBuffer = () => assert.fail('不应重读原文件');
  p.editors[1].setText = original;
  p.click('retry');
  await p.ready();
  assert.equal(p.button('retry').hidden,true);
  assert.deepEqual(p.storage,['[00:01.000]a','[00:01.000]甲']);
  p.editors[1].setText('','user');
  await waitFor(() => !p.button('retry').hidden,'异步回滚后显示重试');
  p.editors[0].setText('手改','user');
  p.click('retry');
  await p.ready();
  assert.match(p.status(),/覆盖/);
  assert.deepEqual(p.storage,['手改','']);
  p.click('cancel');
  await p.ready();
  assert.equal(p.button('retry').hidden,true);
});

const metaFile = obj => file('song.wiki.json', JSON.stringify(obj));
function wikiForm(p) {
  p.doc.body.insertAdjacentHTML('beforeend',
    '<form><label>翻译名<input id="translated"></label><label>副标题<input value="保留"></label>' +
    '<label>发行公司<input readonly></label><label>语种<input role="combobox"></label>' +
    '<div><span>原/翻唱</span><label><input name="cover" type="radio">原唱</label><label><input name="cover" type="radio">翻唱</label></div>' +
    '<label for="src">* 资料来源：</label><textarea id="src"></textarea><label>补充备注<textarea></textarea></label>' +
    '<button>提交审核</button></form>');
  const form = p.doc.querySelector('form');
  form.onsubmit = () => assert.fail('不得提交');
  return form;
}
test('元信息 · 错歌、错误 JSON、重复文件在创建译文栏之前拦截', async t => {
  const p = page(t, { second:false, frame:true });
  const form = wikiForm(p);
  for (const batch of [[metaFile({ songId:101, source:'错误' })], [file('x.wiki.json','{')], [metaFile({}),metaFile({})]]) {
    p.drop(fixture('route'), ...batch);
    await p.ready();
    assert.match(p.status(), /songId|JSON|只允许一份/);
    assert.equal(form.querySelector('textarea').value,'');
    assert.equal(p.editors.length,1);
    assert.equal(p.events.length,0);
  }
});
test('元信息 · 独立拖入、仅填空值、单选精确匹配、标签复制与安全文本', async t => {
  const p = page(t);
  const form = wikiForm(p);
  const changed = [];
  for (const type of ['input','change']) form.addEventListener(type, e => changed.push([type,e.target.id]));
  const data = { songId:100, transName:'译名', subTitle:'勿改', company:'只读', coverType:'原唱',
    source:'第一行\n第二行', remark:'备注测试', language:'俄语', lyricists:['<img src=x>','乙'], composers:['丙'], arrangers:['丁'] };
  p.editors.forEach(q => q.disable());
  p.drop(metaFile(data));
  await p.ready();
  const [name,sub,company,lang,first,second] = form.querySelectorAll('input');
  assert.deepEqual([name.value, sub.value, company.value, lang.value, first.checked, second.checked], ['译名','保留','','',true,false]);
  assert.deepEqual([...form.querySelectorAll('textarea')].map(e => e.value),[data.source,data.remark]);
  assert.deepEqual(changed.slice(0,2),[['input','translated'],['change','translated']]);
  assert.equal(p.root().querySelector('img'),null);
  const tags = p.root().querySelectorAll('button[data-copy]');
  assert.equal(tags.length,5);
  assert.equal(tags[0].closest('details').open,false);
  let copy;
  p.w.navigator.clipboard = { writeText: async s => {copy=s;} };
  tags[1].click();
  await p.ready();
  assert.equal(copy,'<img src=x>');
  p.drop(metaFile({ transName:'别的名字', coverType:'翻唱' }));
  await p.ready();
  assert.equal(first.checked,true);
  assert.equal(name.value,'译名');
  assert.equal(p.events.length,0);
});
test('站内表单 · 只读日期、禁用公司、下拉副标题均跳过，备注用页面 notes 字段', async t => {
  const p = page(t,{frame:true});
  p.doc.body.insertAdjacentHTML('beforeend','<form><input type="text" id="transName">' +
    '<input id="publishTime" readonly value="2020-01-01"><input id="company" type="text" disabled>' +
    '<input id="songSubTitle" type="search" role="combobox"><textarea id="notes"></textarea>' +
    '<div id="originalCover"><label><input type="radio" name="r">原唱</label><label><input type="radio" name="r">翻唱</label></div></form>');
  p.drop(metaFile({transName:'测试',publishTime:'2026-01-01',company:'公司',subTitle:'关联词',remark:'空项',coverType:'原唱'}));
  await p.ready();
  assert.match(p.status(), /副标题需手动选择.*发行公司只读或禁用.*发行时间已有值/);
  const values=[...p.doc.querySelectorAll('form input:not([type=radio]),form textarea')].map(n=>n.value);
  assert.deepEqual(values,['测试','2020-01-01','','','空项']);
  assert.equal(p.doc.querySelector('#originalCover input').checked,true);
});

test('SRT 与元信息 · 确认后写入失败，重试才填写来源，切歌清理快照', async t => {
  const p = page(t);
  const form = wikiForm(p);
  const q = p.editors[1], set = q.setText;
  p.editors[0].setText('旧稿','user');
  q.setText = () => {};
  p.drop(fixture('route','srt'),metaFile({songId:'100',source:'资料'}));
  await p.ready();
  assert.equal(form.querySelector('textarea').value,'');
  p.click('confirm');
  await p.ready();
  assert.equal(form.querySelector('textarea').value,'');
  assert.equal(p.button('retry').hidden,false);
  q.setText = set;
  p.click('retry');
  await p.ready();
  assert.deepEqual(p.storage.map(s => s.split('\n').length),[47,47]);
  assert.equal(form.querySelector('textarea').value,'资料');
  q.setText('','user');
  await waitFor(() => !p.button('retry').hidden,'重试入口');
  const old = p.root();
  p.w.location.hash = '#/' + wiki('200');
  await waitFor(() => !old.host.isConnected,'切歌');
  assert.equal(p.button('retry').hidden,true);
});
test(samples.transfer.label + ' · 文件选择器同选，trans_only 保持左栏，不自动代选语种', async t => {
  const p = page(t, {id:samples.transfer.id, frame:true});
  const form = wikiForm(p);
  const files = [fixture('transfer','wiki.json'), fixture('transfer')];
  const pick = p.root().querySelector('input[type=file]');
  p.click('auto');
  Object.defineProperty(pick,'files',{ value:files });
  pick.dispatchEvent(new p.w.Event('change',{ bubbles:true }));
  await p.ready();
  assert.equal(p.storage[0],'');
  assert.match(p.status(),/缺少原文/);
  assert.equal(form.querySelector('input').value,'');
  p.click('confirm');
  await p.ready();
  assert.equal(p.storage[0],'');
  assert.ok(p.storage[1].length>0);
  assert.equal(form.querySelector('input').value, samples.transfer.local ? '告别曲' : '港口换乘');
  assert.equal(form.querySelector('[role=combobox]').value,'');
  assert.equal(p.root().querySelectorAll('button[data-copy]').length,5);
});

test('旧文件读完前 pushState 切歌 · 不跨歌写入，预览、撤销与观察器隔离', async t => {
  const p = page(t);
  let complete;
  const bytes = new Promise(resolve => { complete = resolve; });
  const first = p.root();
  p.drop({ name: 'x.lrc', size: 20, arrayBuffer: () => bytes });
  p.w.history.pushState({},'',base + '#/' + wiki('200'));
  complete(Buffer.from('[00:01]old'));
  await delay(140);
  assert.deepEqual(p.storage,['','']);
  await waitFor(() => first.host.isConnected === false,'清理旧工具条');
  assert.equal(p.button('undo').disabled,true);
  p.doc.querySelector('main').append(...Array.from({length: 500}, () => p.doc.createElement('em')));
  await delay(100);
  assert.equal(p.doc.querySelectorAll('#ncm-subtitle-importer-bar').length,1);
  assert.equal(p.root().host.nextElementSibling,p.wrapper);
  p.w.dispatchEvent(new p.w.Event('pagehide'));
  assert.equal(p.doc.querySelector('#ncm-subtitle-importer-bar'),null);
  p.w.dispatchEvent(new p.w.Event('pageshow'));
  assert.equal(p.doc.querySelectorAll('#ncm-subtitle-importer-bar').length,1);
});

test('译文删除并重建、撤销前手改保护、倍率非法、目标栏锁变', async t => {
  const p = page(t);
  p.drop(file('x.lrc','[00:01]a\n[00:01]甲'));
  await p.ready();
  p.editors[0].setText('[00:01]manual','user');
  p.click('undo');
  await p.ready();
  assert.match(p.status(),/文字已变化/);
  assert.equal(p.storage[0],'[00:01]manual');
  p.editors[1].container.remove();
  await waitFor(() => p.button('undo').disabled, '删除译文清除撤销');
  p.addEditor();
  await waitFor(() => p.root().querySelector('.state').textContent.includes('双栏'), '重建译文栏');
  p.root().querySelectorAll('input[type=number]')[1].value = '-1';
  p.click('scale');
  await p.ready();
  assert.match(p.status(), /倍率须大于零/);
  p.drop(file('x.lrc','[00:01]b\n[00:01]乙'));
  await p.ready();
  assert.equal(p.root().querySelector('.preview').hidden, false);
  p.editors[0].disable();
  p.click('confirm');
  await p.ready();
  assert.equal(p.storage[0],'[00:01]manual');
});

test('站内读取 · 拦截错误 ID，模拟无译文、HTTP 失败、确认前不写', async t => {
  const p = page(t);
  const id = p.root().querySelector('input[type=text]');
  const urls = [];
  p.w.fetch = async (url, { mode, redirect }) => {
    urls.push(url);
    assert.equal(mode,'same-origin');
    assert.equal(redirect,'error');
    return urls.length === 1 ? {ok:false,status:429} :
      { ok:true,json:async () => ({code:200, lrc:{lyric:'[00:01]sample'}}) };
  };
  id.value = 'abc12';
  p.click('fetch');
  await p.ready();
  assert.equal(urls.length,0);
  id.value = '1234';
  p.click('fetch');
  await p.ready();
  assert.match(p.status(),/HTTP 429/);
  p.click('fetch');
  await p.ready();
  assert.equal(urls[1],'/api/song/lyric?id=1234&lv=1&tv=1');
  assert.equal(p.storage[0],'');
  p.click('confirm');
  await p.ready();
  assert.equal(p.storage[0],'[00:01]sample');
  p.editors[0].disable();
  await waitFor(() => p.button('orig').disabled,'锁定');
  p.click('fetch');
  await p.ready();
  assert.match(p.status(), /来源无译文/);
  assert.equal(p.storage[1],'');
});

test('发布须知 · 只在点击专用按钮且唯一定位复选框时勾选，不碰末尾其他选项', async t => {
  const p = page(t);
  p.doc.body.insertAdjacentHTML('beforeend','<label><input type="checkbox"><a>网易云音乐内容发布需知</a></label><input type="checkbox">');
  const [agree, other] = p.doc.querySelectorAll('input');
  p.w.HTMLElement.prototype.scrollIntoView = () => {};
  p.click('notice');
  await p.ready();
  assert.equal(agree.checked,false);
  p.click('agree');
  await p.ready();
  assert.equal(agree.checked,true);
  assert.equal(other.checked,false);
});

test('异步回滚 · 延迟覆盖已写文字后撤销失效，不能误报成功', async t => {
  const p = page(t);
  p.drop(file('demo.lrc','[00:01]new'));
  await p.ready();
  assert.equal(p.button('undo').disabled,false);
  p.editors[0].setText('', 'api');
  await waitFor(() => p.button('undo').disabled,'等待撤销失效');
  assert.match(p.status(), /回滚/);
  assert.equal(p.editors[0].getText(),'\n');
});

test('双文件 · 确认前不填，预览中不执行 HTML，超量选择不丢文件', async t => {
  const p = page(t);
  const files = [file('a_orig.lrc','[00:01]<img src=x>'),file('b_trans.txt','中文')];
  p.drop(...files);
  await p.ready();
  assert.equal(p.storage[0],'');
  assert.match(p.status(), /原文文件/);
  assert.ok(p.root().querySelector('pre').textContent.includes('<img src=x>'));
  assert.equal(p.root().querySelector('img'),null);
  p.click('confirm');
  await p.ready();
  assert.deepEqual(p.storage,['[00:01.000]<img src=x>','[00:01.000]中文']);
  p.drop(...files, file('extra.lrc','[00:01]x'));
  await p.ready();
  assert.match(p.status(), /最多导入两个/);
});

test('栏头 · 手动打开译文、有效行数、只读标志、卸载清理',async t=>{
  const p=page(t,{second:false});
  const heads=p.root().querySelectorAll('.col');
  assert.equal(heads[1].hidden,true);
  p.click('add');
  await p.ready();
  assert.equal(heads[1].hidden,false);
  assert.equal(heads[0].querySelector('strong').textContent,'原文');
  assert.equal(heads[1].querySelector('strong').textContent,'译文');
  assert.match(p.editors[1].container.getAttribute('aria-label'),/歌词译文/);
  p.editors[0].setText('[00:01.000]测试\n[00:02.000]','user');
  await waitFor(()=>heads[0].textContent.includes('1 行'),'手动输入刷新行数');
  p.editors[0].disable();
  await waitFor(()=>heads[0].textContent.includes('只读'),'锁定提示');
  p.w.dispatchEvent(new p.w.Event('pagehide'));
  assert.ok(!p.wrapper.hasAttribute('data-ncm-editors'));
  assert.equal(p.editors[0].container.hasAttribute('aria-label'),false);
});

test('联网结果必须确认，取消勾选的建议不写入，未选中任何条目不能提交',async t=>{
  const p=page(t);
  const form=wikiForm(p);
  p.doc.documentElement.dataset.ncmWikiAi='1';
  p.button('aiRun').closest('details').open=true;
  await waitFor(()=>p.root().querySelector('[data-ai-song]').textContent,'展开 AI 面板');
  p.click('aiRun');
  await p.ready();
  const data={transName:'推荐名',source:'https://test.example/album'};
  p.button('aiRun').dispatchEvent(new p.w.CustomEvent('ncm-ai-result',{detail:JSON.stringify({data,evidence:{transName:data.source}})}));
  assert.equal(form.querySelector('#translated').value,'');
  assert.equal(p.root().querySelector('.aiFields a').href,data.source);
  const checks=p.root().querySelectorAll('.aiFields input');
  checks.forEach(n=>{n.checked=false});
  p.click('aiApply');await p.ready();
  assert.equal(form.querySelector('#translated').value,'');
  checks[0].checked=true;
  p.click('aiApply');await p.ready();
  assert.equal(form.querySelector('#translated').value,data.transName);
  assert.equal(form.querySelector('#src').value,'');
});

test('单曲页 · 快捷入口切歌更新，不在播放列表挂载', async t => {
  const dom = new JSDOM('<div id="content-operation"></div>',{url: base+'#/song?id=123',runScripts:'outside-only'});
  t.after(() => { dom.window.dispatchEvent(new dom.window.Event('pagehide')); dom.window.close(); });
  const w = dom.window;
  w.eval(script);
  const link = () => w.document.querySelector('#ncm-subtitle-wiki-link');
  assert.equal(link().href,base + '#/' + wiki('123'));
  w.location.hash = '#/song?id=456';
  await waitFor(() => link()?.href === base + '#/' + wiki('456'),'更新快捷入口');
  w.location.hash = '#/playlist?id=456';
  await waitFor(() => !link(),'离开单曲页清理');
});

test('真实 ReactQuill · 仅保存 user 来源，触发 React 重绘和失焦后仍保留 47 对', async t => {
  const dom = new JSDOM('<div id="app"></div>', { url: base + '#/' + wiki(samples.route.id), runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  Object.assign(w, { TextDecoder });
  // Quill 1 启动时关闭浏览器对象缩放。导入器本身不得调用 execCommand。
  w.document.execCommand = () => false;
  for (const lib of ['react','react-dom']) {
    const dir = dirname(require.resolve(lib));
    w.eval(fs.readFileSync(join(dir,'umd',lib + '.production.min.js'),'utf8'));
  }
  w.eval(fs.readFileSync(require.resolve('react-quill/dist/react-quill.js'),'utf8'));
  const { React, ReactDOM, ReactQuill } = w;
  const h = React.createElement;
  const root = ReactDOM.createRoot(w.document.getElementById('app'));
  t.after(() => { w.dispatchEvent(new w.Event('pagehide')); root.unmount(); w.close(); });
  const refs = [React.createRef(),React.createRef()];
  const history = [];
  function Form({ tick }) {
    const [state, update] = React.useState(['','']);
    return h('div', {className:'editors-wrapper','data-tick':tick},
      h('div',{className:'lyricEdits'}, ...refs.map((ref,i) => h(ReactQuill, {
        ref, key:i, value:state[i], modules:{toolbar:false},
        onChange(html, delta, source, editor) {
          if (source !== 'user') return;
          history.push([i, editor.getText().trim().split('\n').length]);
          update(previous => previous.map((s,j) => j === i ? html : s));
        }
      }))),
      h('div',{id:'saved'},state.map(html => (html.match(/<p>/g) || []).length).join('/')));
  }
  const render = tick => ReactDOM.flushSync(() => root.render(h(Form,{tick})));
  render(0);
  const editors = refs.map(r => r.current.getEditor());
  assert.equal(editors.length, 2);
  // 强制第二栏只走真实 React Fiber 回溯。
  delete editors[1].container.__quill;
  w.eval(script);
  const bar = w.document.getElementById('ncm-subtitle-importer-bar').shadowRoot;
  bar.querySelector('[data-quick]').checked = true;
  const pick = bar.querySelector('input[type=file]');
  bar.querySelector('[data-action=auto]').click();
  Object.defineProperty(pick, 'files', { value:[fixture('route')] });
  pick.dispatchEvent(new w.Event('change',{ bubbles:true }));
  await waitFor(() => !bar.querySelector('[data-action=check]').disabled, 'React 写入');
  assert.match(bar.querySelector('output').textContent, /已写入原文、译文/);
  assert.deepEqual(history, [[0,47],[1,47]]);
  const saved = editors.map(q => q.getText());
  for (const q of editors) { q.root.focus(); q.root.blur(); }
  render(1);
  await delay(180);
  assert.equal(w.document.getElementById('saved').textContent, '47/47');
  assert.deepEqual(editors.map(q => q.getText()),saved);
  assert.ok(saved.every(text => text.trim().split('\n').length === 47));
  bar.querySelector('[data-action=undo]').click();
  await waitFor(() => !bar.querySelector('[data-action=check]').disabled, 'React 撤销');
  render(2);
  assert.deepEqual(editors.map(q => q.getText()),['\n','\n']);
});

test('空时间轴补齐 · 左栏含尾空轴 [04:19.380] 时导入译文自动补齐避免网易云拒审', async t => {
  const p = page(t, { id: '5202520', frame: true });
  p.editors[0].setText('[00:18.670]Line one\n[04:19.380]\n', 'api');
  p.editors[0].disable();
  await p.ready();
  p.drop(file('trans.lrc', '[00:18.670]第一句\n'));
  await p.ready();
  assert.match(p.status(), /补齐原词中的 1 行空时间轴/);
  p.click('confirm');
  await p.ready();
  assert.equal(p.storage[1], '[00:18.670]第一句\n[04:19.380]');
});

test('双栏分拍写入 · 规避网易云 p__song.js setTimeout 旧闭包覆盖译文状态', async t => {
  const p = page(t, { id: '410383173', frame: true });
  let parentState = { oVal: '', tVal: '' };
  let activeEpoch = 0;
  for (let idx = 0; idx < 2; idx++) {
    const q = p.editors[idx];
    const origSet = q.setText.bind(q);
    q.setText = (text, source) => {
      const snap = { ...parentState };
      const ep = activeEpoch;
      origSet(text, source);
      if (source === 'user') {
        setTimeout(() => {
          // 模拟网易云 p__song.js: 两栏在同拍触发时共用同一个旧闭包 snap
          const base = ep === activeEpoch ? snap : parentState;
          parentState = idx === 0 ? { ...base, oVal: text } : { ...base, tVal: text };
          activeEpoch++;
        }, 10);
      }
    };
  }
  p.drop(file('bi.lrc', '[00:05.000]Hello\n[00:05.000]你好\n'));
  await p.ready();
  assert.equal(parentState.oVal, '[00:05.000]Hello');
  assert.equal(parentState.tVal, '[00:05.000]你好');
});

test('误标纯音乐检测与一键取消纯音乐标记，以及锁定占位译文报错提示', async t => {
  const p = page(t, { id: '22813541', frame: true });
  let removed = false;
  const langWrap = p.doc.createElement('div');
  langWrap.className = 'ant-select';
  langWrap.innerHTML = '<input id="language"><span class="ant-select-selection-item"><span class="ant-select-selection-item-content">纯音乐</span><span class="ant-select-selection-item-remove"></span></span>';
  langWrap.querySelector('.ant-select-selection-item-remove').onclick = () => {
    removed = true;
    langWrap.querySelector('.ant-select-selection-item').remove();
  };
  p.doc.body.prepend(langWrap);
  p.editors[0].setText('[00:23.575]Transfer Transfer\n', 'api');
  p.editors[0].root.setAttribute('contenteditable', 'false');
  p.editors[1].setText('[00:23.575]迁移 迁移\n', 'api');
  p.editors[1].root.setAttribute('contenteditable', 'false');
  p.click('check');
  await p.ready();
  const alertEl = p.root().querySelector('.pureAlert');
  assert.equal(alertEl.hidden, false);
  assert.match(alertEl.textContent, /库内已隐藏 1 行原文 \/ 1 行译文/);
  assert.equal(p.button('unpure').disabled, false);
  p.click('unpure');
  await p.ready();
  assert.equal(removed, true);
  assert.match(p.status(), /已取消“纯音乐”标记/);
});

test('外语歌词误标国语检测与一键取消国语误标', async t => {
  const p = page(t, { id: '4450604', frame: true });
  let removed = false;
  const langWrap = p.doc.createElement('div');
  langWrap.className = 'ant-select';
  langWrap.innerHTML = '<input id="language"><span class="ant-select-selection-item"><span class="ant-select-selection-item-content">国语</span><span class="ant-select-selection-item-remove"></span></span>';
  langWrap.querySelector('.ant-select-selection-item-remove').onclick = () => {
    removed = true;
    langWrap.querySelector('.ant-select-selection-item').remove();
  };
  p.doc.body.prepend(langWrap);
  p.editors[0].setText('[00:03.750]Восточная пристань / Eastern Pier\n', 'api');
  p.editors[0].root.setAttribute('contenteditable', 'false');
  p.editors[1].setText('', 'api');
  p.editors[1].root.setAttribute('contenteditable', 'false');
  p.click('check');
  await p.ready();
  const alertEl = p.root().querySelector('.pureAlert');
  assert.equal(alertEl.hidden, false);
  assert.match(alertEl.textContent, /误标为“国语”/);
  assert.equal(p.button('unpure').textContent, '取消国语误标');
  p.click('unpure');
  await p.ready();
  assert.equal(removed, true);
  assert.match(p.status(), /已取消“国语”标记/);
});

test('时间标签精度对齐 · 原词含两位或混合毫秒时导入译文严格沿用原词标签格式', async t => {
  const p = page(t, { id: '4050245', frame: true });
  p.editors[0].setText('[00:00.00]Title\n[00:38.713]Line 1\n[01:14.02]Line 2\n', 'api');
  p.editors[0].root.setAttribute('contenteditable', 'false');
  p.editors[1].setText('[00:00.00]\n[00:38.713]\n[01:14.02]\n', 'api');
  p.drop(file('trans.lrc', '[00:00.000]标题\n[00:38.713]第一句\n[01:14.020]第二句\n'));
  await p.ready();
  p.click('confirm');
  await p.ready();
  assert.equal(p.storage[1], '[00:00.00]标题\n[00:38.713]第一句\n[01:14.02]第二句');
});
