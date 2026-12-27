import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';
import { setTimeout as delay } from 'node:timers/promises';
import { page, waitFor } from './editor-fixture.mjs';

const source = fs.readFileSync(new URL('./ai-runtime.js', import.meta.url), 'utf8');
const common = { URL, URLSearchParams, AbortSignal, AbortController, crypto, atob, btoa, Blob, FormData, Uint8Array };
const settings = { endpoint:'https://service.example/v1', model:'unit', key:'unit-placeholder', asr:'', revision:'one' };
const lines = (n, label = 'A') => Array.from({length:n}, (_, i) => ({ms: i * 1000 + 1, text:label + i}));
const rowsOf = body => JSON.parse(JSON.parse(body).messages[1].content);
const translated = rows => ({choices:[{message:{content:JSON.stringify(Object.fromEntries(rows.map(r => [r.id, '译' + r.text])))}}]});
const ok = rows => new Response(JSON.stringify(translated(rows)));
async function until(predicate) {
  for (let n = 0; n < 400; n++) {
    if (predicate()) return;
    await delay(4);
  }
  assert.fail('等待离线消息超时');
}

function worker(fetch, cfg = {...settings}) {
  let dispatch;
  const chrome = {
    runtime: { id:'test', onMessage:{ addListener:fn => { dispatch = fn; } } },
    permissions:{ contains:async () => true },
    storage:{ session:{ get:async () => ({ai:cfg}) } }
  };
  vm.runInNewContext(source, {...common, chrome, fetch});
  return (msg, documentId='page1') => new Promise(resolve => dispatch(msg, {
    id:'test', url:'https://music.163.com/wiki/song?songId=1', tab:{id:21}, documentId
  }, resolve));
}

// 只模拟隔离脚本的 DOM 与后台接口，所有账号、音频、文字和响应均为本地占位数据。
function toolbar(t, { managed = false, fetch, gmRequest, send, store = new Map(), allow = false } = {}) {
  const dom = new JSDOM('<section id="ncm-subtitle-importer-bar"></section>', {url:'https://music.163.com/'});
  t.after(() => dom.window.close());
  const w = dom.window, document = w.document;
  const root = document.querySelector('section').attachShadow({mode:'open'});
  const info = document.createElement('span');
  info.dataset.aiSong = '';
  info.dataset.songId = '1';
  info.dataset.origLines = JSON.stringify(lines(1));
  info.textContent = '测试';
  root.append(info);
  const slot = document.createElement('div');
  slot.dataset.aiSettings = '';
  slot.hidden=true;
  root.append(slot);
  let manager;
  const prompts = [], confirmations = [], progress = [], results = [], prepared = [];
  let capture, prepare;
  const buttons = {};
  for (const action of ['aiConfig','aiTranslate','aiStop','aiListen','aiAudio','aiComments']) {
    const button = buttons[action] = document.createElement('button');
    button.dataset.action = action;
    button.append(document.createElement('span'));
    root.append(button);
    button.addEventListener('ncm-ai-prepare', e => {
      prepared.push(action);
      prepare?.(e, action);
    });
    button.addEventListener('ncm-ai-result', e => results.push(JSON.parse(e.detail)));
    button.addEventListener('ncm-ai-progress', e => progress.push(e.detail));
  }
  const domStub = {
    documentElement:document.documentElement,
    getElementById:id => document.getElementById(id),
    addEventListener:(name, fn, isCapture) => { if (name === 'click' && isCapture) capture = fn; },
    createElement:tag => {
      const el=document.createElement(tag);
      if (tag==='input' && !manager) throw new Error('意外打开选择器 ' + tag);
      if (tag==='div') el.attachShadow=opts=>manager=w.Element.prototype.attachShadow.call(el,opts);
      return el;
    }
  };
  const provider = managed ? {
    GM_getValue:(k, d) => store.has(k) ? store.get(k) : d,
    GM_setValue:(k, v) => store.set(k, v), GM_deleteValue:k => store.delete(k),
    GM_xmlhttpRequest:gmRequest || (() => { throw new Error('不应请求服务'); })
  } : {chrome:{runtime:{sendMessage:send || worker(fetch),id:'test',getURL:name=>'chrome-extension://test/'+name}}};
  vm.runInNewContext(source, {
    ...common, ...provider, window:w, location:w.location, document:domStub, CustomEvent:w.CustomEvent, setTimeout:w.setTimeout.bind(w),
    prompt:() => prompts.shift(), confirm:message => { confirmations.push(message); return allow; }
  });
  const click = (action, trusted=true) => {
    let stopped = false;
    const done = capture({ isTrusted:trusted, composedPath:() => [buttons[action].firstChild], stopPropagation:() => { stopped=true; } });
    return { done, stopped };
  };
  async function run(action) {
    const index = results.length;
    await click(action).done;
    await until(() => results.length > index);
    return results[index];
  }
  async function configure(base,model,asr,key) {
    await click('aiConfig').done;
    const inputs=manager.querySelectorAll('input');
    assert.equal(inputs.length,3);
    assert.equal(slot.firstChild.shadowRoot,null);
    assert.ok([...inputs].every(el=>el.type!=='password'));
    if (base) {
      [base,model,asr].forEach((value,i)=>{inputs[i].value=value;});
      prompts.push(key);
    }
    const action=manager.querySelectorAll('button')[base ? 0 : 1];
    action.click();
    assert.equal(manager.querySelector('output').textContent,'');
    action.onclick({isTrusted:true});
    await delay(0);
    const output=manager.querySelector('output');
    return {[output.dataset.error==='true'?'error':'status']:output.textContent};
  }
  return { run, click, configure, slot, info, progress, results, prepared, prompts, confirmations, store,
    onPrepare:fn => { prepare = fn; }, document };
}

test('油猴移除旧版持久密钥，新接口留空不会继承前一个服务的密钥', async t => {
  const calls = [];
  const store = new Map([['ncm_ai_base',settings.endpoint],['ncm_ai_key','old-secret'],['ncm_ai_model','old']]);
  const app = toolbar(t, { managed:true, store, gmRequest:r => {
    calls.push(r);
    r.onload({status:200,responseText:JSON.stringify(translated(rowsOf(r.data)))});
  } });
  assert.equal(store.has('ncm_ai_key'),false);
  assert.match((await app.run('aiTranslate')).error,/配置 API/);
  assert.match((await app.configure(settings.endpoint,'unit','','temporary')).status,/本页/);
  assert.equal(store.has('ncm_ai_key'),false);
  await app.run('aiTranslate');
  assert.equal(calls[0].headers.Authorization,'Bearer temporary');
  assert.match((await app.configure('https://other.example/v1','unit','','')).error,/Key/);
  await app.configure('http://127.0.0.1:8900/v1','unit','','');
  await app.run('aiTranslate');
  assert.match(calls[1].url,/127\.0\.0\.1/);
  assert.equal(calls[1].headers.Authorization,undefined);
  assert.match((await app.configure('')).status,/清除/);
  assert.equal(store.size,0);
  assert.match((await app.run('aiTranslate')).error,/配置 API/);
});

test('扩展配置在面板原位嵌入，只响应真实点击，无翻译请求和外部跳转',async t=>{
  const sent=[];
  const app=toolbar(t,{send:async m=>{sent.push(m.action);return {configured:false};}});
  await app.click('aiConfig',false).done;
  assert.equal(app.slot.childElementCount,0);
  await app.click('aiConfig').done;
  const frame=app.slot.querySelector('iframe');
  assert.equal(frame.src,'chrome-extension://test/ai-options.html#panel');
  assert.equal(frame.referrerPolicy,'no-referrer');
  assert.equal(app.prepared.length,0);
  assert.deepEqual(sent,['aiState']);
  assert.equal(app.slot.querySelector('input'),null);
  const manifest=JSON.parse(fs.readFileSync(new URL('./extension/manifest.json',import.meta.url),'utf8'));
  assert.deepEqual(manifest.web_accessible_resources,[{resources:['ai-options.html'],matches:['https://music.163.com/*']}]);
});

test('点击捕获先同步编辑框，取消准备时不发送，也不继续触发气泡任务', async t => {
  let sent;
  const app = toolbar(t,{fetch:async (_url,opts) => { sent=JSON.parse(opts.body);return ok(rowsOf(opts.body)); }});
  await app.click('aiTranslate',false).done;
  assert.equal(app.prepared.length,0);
  app.onPrepare(e => e.preventDefault());
  assert.equal(app.click('aiTranslate').stopped,true);
  assert.equal(sent,undefined);
  app.onPrepare(() => {
    app.info.dataset.origLines = JSON.stringify(lines(1,'NEW'));
    app.info.dataset.promptHint = '背景'.repeat(720) + '末尾术语';
  });
  const result=await app.run('aiTranslate');
  assert.equal(result.rows[0].translation,'译NEW0');
  assert.match(sent.messages[0].content,/末尾术语/);
});

test('扩展逐批失败后仅续传未完成部分，保留行号、毫秒与提示', async t => {
  const starts=[];
  const app=toolbar(t,{fetch:async (_url,opts) => {
    const rows=rowsOf(opts.body);
    starts.push(rows[0].id);
    return starts.length===2 ? new Response('',{status:429}) : ok(rows);
  }});
  app.info.dataset.origLines=JSON.stringify(lines(171));
  const first=await app.run('aiTranslate');
  assert.match(first.error,/429/);
  assert.match(first.error,/80\/171/);
  assert.equal(first.rows,undefined);
  const next=await app.run('aiTranslate');
  assert.deepEqual(starts,[0,80,80,160]);
  assert.equal(next.rows.length,171);
  assert.equal(next.rows[170].ms,170001);
  assert.equal(next.rows[0].translation,'译A0');
  assert.equal(next.transOnly,true);
  assert.ok(app.progress.some(text => text.includes('继续翻译第 2/3 批')));
});

test('原文、提示或已保存配置改变后不跨版本复用断点', async t => {
  for (const field of ['origLines','promptHint','revision']) {
    const starts=[], cfg={...settings};
    const app=toolbar(t,{send:worker(async (_url,opts) => {
      const rows=rowsOf(opts.body);
      starts.push(rows[0].id);
      return starts.length===2 ? ok([]) : ok(rows);
    }, cfg)});
    app.info.dataset.origLines=JSON.stringify(lines(81));
    assert.match((await app.run('aiTranslate')).error,/80\/81/);
    if(field==='revision') cfg.revision='two';
    else if(field==='promptHint') app.info.dataset.promptHint='NEW';
    else app.info.dataset.origLines=JSON.stringify(lines(81,'B'));
    const next=await app.run('aiTranslate');
    assert.deepEqual(starts,[0,80,0,80]);
    assert.equal(next.rows[0].text,field==='origLines'?'B0':'A0');
  }
});

test('停止翻译中断两种版本的在途请求，迟到的失败不影响下一次续传', async t => {
  for (const managed of [false,true]) {
    let aborted=false;
    const starts=[];
    const app=toolbar(t,{managed,
      gmRequest:r => {
        const rows=rowsOf(r.data);
        starts.push(rows[0].id);
        if (starts.length===2) return {abort(){aborted=true;r.onabort();}};
        r.onload({status:200,responseText:JSON.stringify(translated(rows))});
      },
      fetch:async (_url,opts) => {
        const rows=rowsOf(opts.body);
        starts.push(rows[0].id);
        if (starts.length===2) return new Promise((resolve,reject) => {
          opts.signal.addEventListener('abort',()=>{aborted=true;reject(new Error('stopped'));});
        });
        return ok(rows);
      }
    });
    if(managed) {
      await app.configure(settings.endpoint,'unit','','temporary');
    }
    app.info.dataset.origLines=JSON.stringify(lines(81));
    const pending=app.click('aiTranslate');
    await until(()=>starts.length===2);
    const stopped=await app.run('aiStop');
    assert.match(stopped.status,/停止.*80\/81/);
    assert.equal(aborted,true);
    const final=await app.run('aiTranslate');
    await pending.done;
    assert.equal(final.rows?.length,81);
    assert.deepEqual(starts,[0,80,80]);
    assert.equal(app.results.length,2);
  }
});

test('听歌和本地音频均先确认服务地址，取消时不打开选择器、不调用接口',async t=>{
  let requests=0;
  const app=toolbar(t,{fetch:async()=>{ requests++; return new Response(''); }});
  for(const action of ['aiListen','aiAudio']) {
    assert.match((await app.run(action)).status,/已取消/);
    assert.match(app.confirmations.at(-1),/完整音频.*https:\/\/service\.example/);
  }
  assert.equal(requests,0);
});

test('兼容多模态不把 FLAC 伪装成 MP3，确认后更换接口也不上传',async()=>{
  let requests=0;
  const run=worker(async()=>{requests++;return new Response('');});
  const audio={ext:'flac',bytes:Buffer.from('fLaC-test').toString('base64')};
  const state=await run({action:'aiState'});
  assert.deepEqual([...state.types],['mp3','wav']);
  assert.equal(state.key,undefined);
  const blocked=await run({action:'aiAudio',data:{audio},revision:'one'});
  assert.match(blocked.error,/MP3 或 WAV/);
  const changed=await run({action:'aiAudio',data:{audio:{...audio,ext:'wav'}},revision:'outdated'});
  assert.match(changed.error,/设置已变更/);
  assert.equal(requests,0);
});

test('扩展设置页修改地址清空输入，拒绝授权时保留旧配置，密钥只进入会话存储',async t=>{
  const html=fs.readFileSync(new URL('./ai-options.html',import.meta.url),'utf8');
  const dom=new JSDOM(html,{url:'chrome-extension://sample/ai-options.html'});
  t.after(()=>dom.window.close());
  const {document,location,Event}=dom.window;
  const byId=id=>document.getElementById(id);
  const local={}, session={};
  const storage=state=>({
    get:async()=>({...state}),
    set:async next=>Object.assign(state,next),
    remove:async ids=>{for(const id of [ids].flat())delete state[id];}
  });
  let allowed=true,removed=[],requested=[];
  const chrome={
    storage:{local:storage(local),session:storage(session)},
    permissions:{
      request:async ({origins})=>{requested=[...origins];return allowed;},
      getAll:async()=>({origins:['https://music.163.com/*','https://service.example/*']}),
      remove:async({origins})=>{removed=[...origins];return true;}
    }
  };
  vm.runInNewContext(source,{...common,chrome,document,location});
  await delay(0);
  byId('base').value=settings.endpoint;
  byId('model').value=settings.model;
  byId('key').value=settings.key;
  await byId('save').onclick();
  assert.equal(byId('key').value,'');
  assert.equal(local.base,settings.endpoint);
  assert.equal(JSON.stringify(local).includes(settings.key),false);
  assert.equal(session.ai.key,settings.key);
  assert.ok(session.ai.revision);
  byId('key').value=settings.key;
  byId('base').value='https://changed.example/v1';
  byId('base').dispatchEvent(new Event('input'));
  assert.equal(byId('key').value,'');
  allowed=false;
  byId('key').value='new-key';
  await byId('save').onclick();
  assert.match(byId('message').textContent,/未授予/);
  assert.equal(session.ai.key,settings.key);
  assert.equal(local.base,settings.endpoint);
  await byId('clear').onclick();
  assert.deepEqual(removed,['https://service.example/*']);
  assert.deepEqual([session,local],[{},{}]);
  assert.equal(byId('key').value,'');
  allowed=true;
  byId('base').value='http://127.0.0.1:11434/v1';
  byId('model').value='offline';
  await byId('save').onclick();
  assert.deepEqual(requested,['http://127.0.0.1/*']);
  assert.equal(session.ai.endpoint,'http://127.0.0.1:11434/v1');
  assert.equal(session.ai.key,'');
});

test('扩展配置 · 授权和清除期间互斥，拒绝授权、清除结束均恢复可用',async t=>{
  const dom=new JSDOM(fs.readFileSync(new URL('./ai-options.html',import.meta.url),'utf8'),
    {url:'chrome-extension://sample/ai-options.html'});
  t.after(()=>dom.window.close());
  const {document,location}=dom.window;
  const byId=id=>document.getElementById(id);
  let authorize, finishClear, requests=0, clears=0;
  const chrome={
    storage:{
      local:{get:async()=>({}),remove:async()=>{}},
      session:{get:async()=>({}),remove:()=>new Promise(resolve=>{clears++;finishClear=resolve;})}
    },
    permissions:{
      request:()=>new Promise(resolve=>{requests++;authorize=resolve;}),
      getAll:async()=>({origins:[]})
    }
  };
  vm.runInNewContext(source,{...common,chrome,document,location});
  await delay(0);
  const locked=value=>{for(const id of ['save','clear'])assert.equal(byId(id).disabled,value);};
  byId('base').value=settings.endpoint;
  byId('model').value=settings.model;
  byId('key').value=settings.key;
  const saving=byId('save').onclick();
  locked(true);
  byId('clear').click();
  byId('save').click();
  assert.equal(clears,0);
  assert.equal(requests,1);
  authorize(false);
  await saving;
  locked(false);
  const clearing=byId('clear').onclick();
  locked(true);
  byId('clear').click();
  assert.equal(clears,1);
  finishClear();
  await clearing;
  locked(false);
  assert.match(byId('message').textContent,/已清除/);
});

test('热评引用仅拉取一次，三批使用同一份参考与保留换行的术语表',async t=>{
  const prompts=[];
  let calls=0;
  const app=toolbar(t,{fetch:async(url,opts)=>{
    if (url.includes('/comments/')) {
      calls++;
      return new Response(JSON.stringify({hotComments:[{content:'测试背景'}]}));
    }
    prompts.push(JSON.parse(opts.body).messages[0].content);
    return ok(rowsOf(opts.body));
  }});
  const box=app.document.createElement('input');
  box.dataset.aiComments='';
  box.checked=true;
  app.info.after(box);
  app.info.dataset.promptHint='词条一\n词条二';
  app.info.dataset.origLines=JSON.stringify(lines(161));
  const result=await app.run('aiTranslate');
  assert.equal(result.rows.length,161);
  assert.equal(calls,1);
  assert.equal(prompts.length,3);
  assert.equal(new Set(prompts).size,1);
  assert.match(prompts[0],/词条一\n词条二/);
  assert.match(prompts[0],/测试背景/);
});

test('Quill 到隔离脚本全程使用点击时的新稿，确认前只预览，确认后原样保留时间',async t=>{
  const p=page(t,{quick:false});
  let capture, finish;
  const pending=new Promise(resolve=>{finish=resolve;});
  const seen=[];
  const sendMessage=worker(async(_address,opts)=>{
    const rows=rowsOf(opts.body);
    seen.push(...rows);
    await pending;
    return ok(rows);
  });
  const document={
    documentElement:p.doc.documentElement,
    getElementById:id=>p.doc.getElementById(id),
    addEventListener:(name,fn,cap)=>{if(name==='click' && cap) capture=fn;}
  };
  vm.runInNewContext(source,{...common,chrome:{runtime:{sendMessage}},document,
    window:p.w,location:p.w.location,CustomEvent:p.w.CustomEvent,setTimeout});
  p.doc.addEventListener('click',event=>capture({
    isTrusted:true,composedPath:()=>event.composedPath(),stopPropagation:()=>event.stopPropagation()
  }),true);
  const [left]=p.editors;
  left.setText('[00:01.00]OLD','user');
  p.button('aiTranslate').closest('details').open=true;
  await waitFor(()=>p.root().querySelector('[data-ai-song]').textContent,'AI 面板');
  left.setText('[00:01.00]NEW','user');
  p.click('aiTranslate');
  await waitFor(()=>seen.length===1 && !p.button('aiStop').disabled,'发送最新原词');
  assert.equal(p.button('aiStop').hidden,false);
  p.root().querySelector('.moreTools').click();
  assert.equal(p.root().querySelector('.rail').hidden,true);
  assert.equal(p.button('aiStop').closest('[hidden]'),null);
  p.root().querySelector('.moreTools').click();
  p.button('aiTranslate').closest('details').open=true;
  assert.equal(p.root().querySelector('[data-ai-song]').dataset.origLines,undefined);
  assert.equal(seen[0].text,'NEW');
  finish();
  await waitFor(()=>p.root().querySelector('.aiFields').textContent.includes('译NEW'),'翻译完成');
  const snapshot=p.root().querySelector('.aiFields').textContent;
  p.click('aiConfig');
  assert.equal(p.root().querySelector('[data-ai-settings]').hidden,false);
  p.click('aiConfig');
  assert.equal(p.root().querySelector('[data-ai-settings]').hidden,true);
  assert.equal(p.root().querySelector('.aiFields').textContent,snapshot);
  assert.equal(p.button('aiApply').closest('[hidden]'),null);
  p.click('aiApply');
  await p.ready();
  assert.equal(p.storage[1],'');
  p.click('confirm');
  await p.ready();
  assert.deepEqual(p.storage,['[00:01.00]NEW','[00:01.00]译NEW']);
});
