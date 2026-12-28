import test from 'node:test';
import assert from 'node:assert/strict';
import {page,file,waitFor,delay} from './editor-fixture.mjs';
import fs from 'node:fs';
import vm from 'node:vm';

function mount(t) {
  const p=page(t,{id:'120001',frame:true,quick:true});
  const root=p.root();
  const q=key=>root.querySelector('[data-queue="'+key+'"]');
  const items=()=>JSON.parse(p.w.localStorage.getItem('ncm-wiki:queue:v3')||'{"items":[]}').items;
  const state=()=>items().find(x=>x.id==='120001')?.status;
  const upload=(input,files)=>{
    Object.defineProperty(input,'files',{value:files,configurable:true});
    input.dispatchEvent(new p.w.Event('change'));
  };
  return {...p,root,q,items,state,upload};
}
const text='[00:01.00]North Pier\n[00:01.00]北码头\n[00:04.00]Main hall\n[00:04.00]大厅';
test('精简工具栏 · 默认四个入口，展开、切换和收起保留输入，Esc 返回更多',async t=>{
  const p=mount(t);
  const more=p.root.querySelector('.moreTools');
  const rail=p.root.getElementById(more.getAttribute('aria-controls'));
  assert.equal(rail.hidden,true);
  assert.equal(more.getAttribute('aria-expanded'),'false');
  assert.equal(p.root.querySelector('.state').hidden,true);
  assert.deepEqual([...p.root.querySelectorAll('.primaryLine button:not([hidden])')].map(b=>b.textContent),['导入文件','校对原译','导出 LRC','更多']);
  more.click();
  assert.equal(rail.hidden,false);
  assert.equal(more.getAttribute('aria-expanded'),'true');
  const tabs=[...rail.children];
  assert.deepEqual(tabs.map(d=>d.querySelector('summary').textContent),['投稿队列','同曲与资料','AI 助手','时间轴','草稿','百科资料','设置与导出']);
  tabs[1].querySelector('summary').click();
  await waitFor(()=>tabs[1].open,'展开检索');
  const query=p.root.querySelector('.searchTerm');
  query.value='North Pier';
  query.dispatchEvent(new p.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  assert.equal(rail.hidden,false);
  tabs[2].querySelector('summary').click();
  await waitFor(()=>tabs[2].open&&!tabs[1].open,'切换到 AI 面板');
  tabs[2].querySelector('summary').dispatchEvent(new p.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  assert.equal(rail.hidden,true);
  assert.equal(p.root.activeElement,more);
  assert.ok(tabs.every(d=>!d.open));
  tabs[1].open=true;
  await waitFor(()=>!rail.hidden,'程序定位面板同步展开更多');
  assert.equal(query.value,'North Pier');
  more.click();
  assert.equal(rail.hidden,true);
  assert.ok(tabs.every(d=>!d.open));
});
test('校对只标异常，重复详情折叠，关闭后不残留提示，表外风险始终可见',async t=>{
  const p=mount(t);
  p.editors[0].setText('[00:01.00]North Pier\n[00:04.00]Main hall','user');
  p.editors[1].setText('[00:01.00]北码头','user');
  const badge=p.root.querySelector('[data-health]');
  await waitFor(()=>!badge.hidden,'出现快检入口');
  p.root.querySelector('.moreTools').click();
  p.click('check');await p.ready();
  await waitFor(()=>badge.hidden,'逐行视图接管异常');
  assert.equal(p.root.querySelector('.rail').hidden,true);
  assert.equal(p.root.querySelector('.source').open,false);
  assert.ok(p.root.querySelector('.checkReport output').textContent.includes('缺译'));
  assert.equal(p.root.querySelector('[data-time="1000"] .stateLabel').hidden,true);
  assert.equal(p.root.querySelector('[data-time="4000"] .stateLabel').hidden,false);
  p.click('cancel');await p.ready();
  assert.equal(p.status(),'');
  p.editors[0].setText('[00:01.00]www.example.test','user');
  p.click('check');await p.ready();
  assert.match(p.status(),/外链/);
  assert.equal(p.root.querySelector('output').closest('details'),null);
});
test('隐藏可选设置时仍显示启用的 AI 选项和快速导入模式，写入后才显示撤销',async t=>{
  const p=mount(t);
  const terms=p.root.querySelector('.terms');
  const quick=p.root.querySelector('[data-quick]');
  assert.equal(terms.open,false);
  const hint=p.root.querySelector('[data-ai-hint]');
  hint.value='口语';
  hint.dispatchEvent(new p.w.Event('input',{bubbles:true}));
  p.root.querySelector('[data-ai-comments]').click();
  assert.match(terms.querySelector('summary').textContent,/启用提示、热评/);
  assert.equal(p.button('undo').hidden,true);
  quick.click();
  assert.equal(p.button('auto').textContent,'导入文件');
  quick.click();
  assert.equal(p.button('auto').textContent,'快速导入');
  p.drop(file('120001.lrc',text));await p.ready();
  assert.equal(p.button('undo').hidden,false);
  p.click('undo');await p.ready();
  assert.equal(p.button('undo').hidden,true);
});
test('完整队列流程 · 从多份文件筛选本曲，快速模式仍需确认。写入、回读、撤销不冒充审核',async t=>{
  const p=mount(t);
  p.q('current').closest('details').open=true;
  p.upload(p.q('files'),[file('120001_双语.lrc',text),file('120002_双语.lrc',text)]);
  await waitFor(()=>p.items().length===2,'批量加入');
  assert.equal(p.state(),'todo');
  p.root.querySelector('[data-task="song:120001"]').click();
  p.q('preview').click();
  await waitFor(()=>!p.root.querySelector('.preview').hidden,'本曲队列预览');
  assert.deepEqual(p.storage,['','']);
  assert.equal(p.state(),'todo');
  p.click('confirm');
  await p.ready();
  assert.match(p.status(),/并回读/);
  assert.match(p.storage[1],/北码头/);
  assert.equal(p.state(),'written');
  p.click('undo');await p.ready();
  assert.deepEqual(p.storage,['','']);
  assert.equal(p.state(),'todo');
  assert.equal(p.items().find(x=>x.id==='120002').status,'todo');
});
for (const changed of ['received','detach','concurrent']) test('队列预览过期后拒绝写入 · '+changed,async t=>{
  const p=mount(t);
  p.w.confirm=()=>true;
  p.upload(p.q('files'),[file('120001_双语.lrc',text)]);
  await waitFor(()=>p.items().length===1,'加入');
  p.q('preview').click();
  await waitFor(()=>!p.root.querySelector('.preview').hidden,'查看附件');
  if (changed==='received'){
    p.q('status').value='received';
    p.q('save').click();
    await waitFor(()=>p.state()==='received','状态已更新');
  } else if(changed==='detach') {
    p.click('asOrig');await p.ready();
    p.q('detach').click();
    await waitFor(()=>p.items()[0].files.length===0,'移除');
    p.upload(p.q('files'),[file('120001_双语.lrc','[00:01.00]Changed')]);
    await waitFor(()=>p.items()[0].files.length===1,'换稿');
  } else {
    p.editors[0].on('text-change',()=>p.w.localStorage.removeItem('ncm-wiki:queue:v3'));
  }
  p.click('confirm');await p.ready();
  assert.deepEqual(p.storage,['','']);
  assert.match(p.status(),/已变化|已更新/);
  assert.notEqual(p.state(),'written');
});
test('直接拖入其他歌曲编号时，即便快速模式也提醒版本差异',async t=>{
  const p=mount(t);
  p.drop(file('netease_440002.lrc',text));await p.ready();
  assert.match(p.status(),/其他歌曲 ID/);
  assert.deepEqual(p.storage,['','']);
});
test('主动体检和翻译候选仅选中原文行号，查找文字和未保存编辑可共存',async t=>{
  const p=mount(t);
  p.editors[0].setText('[00:01.00]Open the door\n[00:02.20]Use the ramp\n[00:04.00]Gate 1','user');
  p.editors[1].setText('[00:01.00]开门\n[00:04.00]一号门','user');
  const assist=p.root.querySelector('[data-review-lines]');
  await waitFor(()=>!assist.hidden,'体检待译行');
  assist.click();
  assert.equal(p.root.querySelector('[data-ranges]').value,'2');
  assert.equal(p.root.querySelector('[data-scope]').value,'selected');
  assert.match(p.status(),/尚未发送/);
  p.root.querySelector('[data-health]').click();await p.ready();
  assert.equal(p.root.querySelector('[data-issues]').checked,true);
  const search=p.root.querySelector('.pairFilter');
  const type=s=>{search.value=s;search.dispatchEvent(new p.w.Event('input'));};
  type('RAMP');
  assert.equal(p.root.querySelectorAll('.pair[data-time]').length,1);
  const field=p.root.querySelector('.pair[data-time] textarea[data-side="1"]');
  field.value='请沿坡道走';
  field.dispatchEvent(new p.w.Event('input'));
  type('另一处');
  assert.equal(p.root.querySelectorAll('.pair[data-time]').length,0);
  type('坡道');
  assert.equal(p.root.querySelector('.pair[data-time] textarea[data-side="1"]').value,'请沿坡道走');
  assert.doesNotMatch(p.storage[1],/坡道/);
});
test('同曲结果按实际参考 ID 排序，其他版本只在明确选择后落入本机队列',async t=>{
  const p=mount(t);
  p.doc.documentElement.dataset.ncmWikiAi='1';
  const name=p.doc.createElement('input');name.id='songName';name.value='Harbor';p.doc.body.append(name);
  const btn=p.button('aiSameSong');
  p.root.querySelector('.searchTerm').value='Harbor Demo';
  btn.dispatchEvent(new p.w.CustomEvent('ncm-ai-prepare',{cancelable:true}));
  assert.equal(p.root.querySelector('[data-ai-song]').dataset.query,'Harbor Demo');
  btn.click();await p.ready();
  const reference={id:'120001',name:'Harbor',artist:'Example',durationMs:100000};
  const songs=[{...reference,id:'120003',name:'Harbor (Live)',durationMs:119000},{...reference,id:'120002',album:'Two'},{...reference,id:'120002'},reference];
  btn.dispatchEvent(new p.w.CustomEvent('ncm-ai-result',{detail:JSON.stringify({songs,reference})}));
  const results=p.root.querySelectorAll('.versionRow');
  assert.equal(results.length,2);
  assert.match(results[0].textContent,/等长/);
  assert.match(results[1].textContent,/现场/);
  assert.equal(p.items().length,0);
  results[0].querySelector('button').click();
  assert.equal(p.items()[0].id,'120002');
  assert.equal(p.items()[0].status,'todo');
  assert.deepEqual(p.storage,['','']);
});
function searchWorker(fetch){
  let fn;
  const chrome={runtime:{id:'qa',onMessage:{addListener(handler){fn=handler;}}}};
  vm.runInNewContext(fs.readFileSync(new URL('./ai-runtime.js',import.meta.url),'utf8'),{chrome,fetch,URL,URLSearchParams,AbortSignal});
  return (query,songId)=>new Promise(resolve=>fn({action:'aiSameSong',data:{query,songId}},{url:'https://music.163.com/',id:'qa'},resolve));
}
test('并发请求合并，缓存复用时按当前曲目重新过滤',async()=>{
  let calls=0;
  const run=searchWorker(async()=>{
    calls++;await delay(20);
    return new Response(JSON.stringify({code:200,result:{songs:[{id:1,name:'One'},{id:2,name:'Two'}]}}));
  });
  const [x,y]=await Promise.all([run('  TEST title ','1'),run('test   title','2')]);
  assert.equal(x.reference.id,'1');assert.equal(y.reference.id,'2');
  assert.equal(y.songs[0].id,'1');
  assert.equal((await run('test title','1')).cached,true);assert.equal(calls,1);
});
for(const code of [405,429])test('站内查询遇到 '+code+' 暂停，不将失败误判成无同曲和自动重试',async()=>{
  let calls=0;
  const run=searchWorker(async()=>{calls++;return new Response(JSON.stringify({code}),{status:code===405?200:429});});
  assert.match((await run('first',1)).error,/暂停/);
  assert.match((await run('second',2)).error,/暂停/);
  assert.equal(calls,1);
});

async function candidateStatusPanel(t) {
  const p=mount(t);
  p.doc.documentElement.dataset.ncmWikiAi='1';
  const query=p.root.querySelector('.searchTerm');
  const info=p.root.querySelector('[data-ai-song]');
  const check=p.button('aiLyricStatus');
  const message=()=>p.root.querySelector('.aiFields').previousElementSibling.textContent;
  const prepare=btn=>btn.dispatchEvent(new p.w.CustomEvent('ncm-ai-prepare',{cancelable:true}));
  const deliver=(btn,data)=>btn.dispatchEvent(new p.w.CustomEvent('ncm-ai-result',{detail:JSON.stringify(data)}));
  const reference={id:'120001',name:'Harbor',artist:'Example',durationMs:100000};
  const songs=[{...reference,id:'120003',name:'Harbor (Live)',durationMs:119000},{...reference,id:'120002'},reference];
  query.value='Harbor';
  assert.equal(check.hidden,true);
  const search=p.button('aiSameSong');
  assert.equal(prepare(search),true);
  search.click();await p.ready();
  deliver(search,{songs,reference});
  assert.equal(check.hidden,false);
  async function begin() {
    assert.equal(prepare(check),true);
    assert.deepEqual(JSON.parse(info.dataset.statusIds),['120002','120003']);
    check.click();await p.ready();
    assert.equal(info.dataset.statusIds,undefined);
    assert.match(message(),/正在核查/);
  }
  return {p,query,check,info,message,begin,prepare,finish:data=>deliver(check,data)};
}

test('候选核查按排序后的 ID 标注结果，保留原候选，不改动编辑器或队列',async t=>{
  const {p,begin,finish,message,check}=await candidateStatusPanel(t);
  await begin();
  finish({statuses:{120003:'已有译文',120002:'仅有原文'}});
  const rows=p.root.querySelectorAll('.versionRow');
  assert.equal(rows.length,2);
  assert.match(rows[0].textContent,/仅有原文/);
  assert.match(rows[1].textContent,/已有译文/);
  assert.match(message(),/已核查前 2 个候选/);
  assert.equal(check.hidden,false);
  assert.equal(p.items().length,0);
  assert.deepEqual(p.storage,['','']);
});

test('核查中断时展示未查和后台提示，不误报全部完成',async t=>{
  const {p,begin,finish,message}=await candidateStatusPanel(t);
  await begin();
  const note='网易云检索已暂停，未继续核查。';
  finish({statuses:{120002:'查询失败',120003:'未查'},note});
  assert.equal(message(),note);
  assert.match(p.root.querySelector('.versionRow[data-song-id="120002"]').textContent,/查询失败/);
  assert.match(p.root.querySelector('.versionRow[data-song-id="120003"]').textContent,/未查/);
});

test('核查前修改检索词会取消准备，不向后台传递旧候选',async t=>{
  const {query,prepare,check,info,message}=await candidateStatusPanel(t);
  query.value='Other';
  assert.equal(prepare(check),false);
  assert.equal(info.dataset.statusIds,undefined);
  assert.match(message(),/检索条件已变/);
});

test('发出核查后修改检索词会丢弃迟到的状态结果',async t=>{
  const {p,query,begin,finish,message,check}=await candidateStatusPanel(t);
  await begin();
  query.value='Other';
  finish({statuses:{120002:'已有译文',120003:'无歌词'}});
  assert.match(message(),/检索词已更改/);
  assert.equal(p.root.querySelectorAll('.versionRow').length,0);
  assert.equal(check.hidden,true);
});
