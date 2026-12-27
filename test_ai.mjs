import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';

// 测试源码中的 worker，构建检查另行比对发行脚本。所有请求均由离线替身接收。
const source = fs.readFileSync(new URL('./ai-runtime.js', import.meta.url), 'utf8');
function worker(fetch) {
  let dispatch;
  const chrome = {
    runtime: { id:'test', onMessage:{ addListener:fn => { dispatch = fn; } } },
    permissions:{ contains:async () => true },
    storage:{ session:{ get:async () => ({ai:{ endpoint:'https://model.example/v1',key:'dummy-secret',model:'search-model',asr:'segments-model' }}) } }
  };
  vm.runInNewContext(source, { chrome, fetch, URL, URLSearchParams, AbortSignal, atob, btoa, Blob, FormData, Uint8Array });
  return (action,data) => new Promise(resolve => dispatch({action,data}, {id:'test',url:'https://music.163.com/wiki/song?songId=1'},resolve));
}
const ok = value => new Response(JSON.stringify(value));
const song = '测试曲目 · 测试艺人';
const url = 'https://label.example/album';
function searchResult(fields) {
  return { output: [{type:'web_search_call',status:'completed',action:{sources:[{url}]}},
    {type:'message',content:[{type:'output_text',text:JSON.stringify(fields)}]}] };
}
test('联网检索只采纳工具返回的来源，拒绝无出处及模型自写网址', async () => {
  let request;
  const run = worker(async (endpoint,options) => {
    request = {endpoint, ...JSON.parse(options.body)};
    return ok(searchResult({company:{value:'测试公司',url}, lyricists:{value:['测试作者'],url},
      remark:{value:'不可信',url:'https://unknown.example/'}, source:{value:'错误网址',url}}));
  });
  const result = await run('aiRun',{song,endpoint:'https://invalid.example/'});
  assert.equal(request.endpoint,'https://model.example/v1/responses');
  assert.equal(request.tool_choice,'required');
  assert.equal(request.tools[0].type,'web_search');
  assert.equal(request.input,song);
  assert.equal(result.data.company,'测试公司');
  assert.equal(result.data.source,url);
  assert.equal(result.evidence.lyricists,url);
  assert.equal(result.data.remark,undefined);
  assert.ok(!JSON.stringify(result).includes('dummy-secret'));
});
test('接口不联网、无来源或 HTTP 失败均不产生建议', async () => {
  for (const [reply, pattern] of [[ok({output:[]}),/联网检索/],[ok(searchResult({})),/没有找到/],[new Response('dummy-secret',{status:401}),/401/]]) {
    const result=await worker(async()=>reply)('aiRun',{song});
    assert.match(result.error,pattern);
    assert.equal(result.data,undefined);
    assert.ok(!result.error.includes('dummy-secret'));
  }
});
test('查发行版本只请求公开元数据，不用密钥或返回试听地址', async () => {
  const hosts = [];
  let auth;
  const run=worker(async (address,opts)=>{
    auth=auth || opts.headers.Authorization;
    hosts.push(new URL(address).hostname);
    return ok({results:[{trackName:'示例曲',artistName:'测试',trackViewUrl:'https://music.apple.com/example',previewUrl:'discard'}]});
  });
  const result=await run('aiCatalog',{song});
  assert.ok(hosts.includes('itunes.apple.com'));
  assert.equal(auth,undefined);
  assert.equal(result.releases[0].title,'示例曲');
  assert.ok(!JSON.stringify(result).includes('discard'));
});
const audio={ext:'wav',bytes:Buffer.from('mock').toString('base64')};
const segments=[{start:0.1254,text:'First'},{start:1.2345,text:'Second'}];
test('转写片段时间按毫秒取整，翻译按 ID 匹配，模型不能移动时间轴', async () => {
  let form;
  const run=worker(async (address,opts)=>{
    if(address.endsWith('/audio/transcriptions')){
      form=opts.body;
      return ok({segments});
    }
    return ok({choices:[{message:{content:'{"1":"第二条","0":"第一条"}'}}]});
  });
  const result=await run('aiAudio',{audio});
  assert.equal(form.get('timestamp_granularities[]'),'segment');
  assert.equal(form.get('response_format'),'verbose_json');
  assert.equal(form.get('model'),'segments-model');
  assert.equal(result.rows[0].ms,125);
  assert.equal(result.rows[1].ms,1235);
  assert.equal(result.rows[0].translation,'第一条');
});
test('无时间戳或片段冲突则停止，缺译只保留原文草稿', async () => {
  const invalid=await worker(async()=>ok({text:'test'}))('aiAudio',{audio});
  assert.match(invalid.error,/时间/);
  const collision=await worker(async()=>ok({segments:[segments[0],segments[0]]}))('aiAudio',{audio});
  assert.match(collision.error,/重复/);
  const partial=await worker(async address=>ok(address.endsWith('/transcriptions')?{segments}:{choices:[{message:{content:'{"0":"第一条"}'}}]}))('aiAudio',{audio});
  assert.match(partial.warning,/仅保留原文/);
  assert.ok(partial.rows.every(row=>!row.translation));
});

test('多源版本检索聚合 Apple / MusicBrainz / Wikipedia，任意单源失败不影响其余源', async () => {
  const run = worker(async address => {
    const host = new URL(address).hostname;
    if (host === 'itunes.apple.com') return ok({ results: [{ trackName: 'Otso Otso', artistName: 'Bayani Agbayani', collectionName: 'Mag Otso Otso', releaseDate: '2017-01-08T00:00:00Z', trackTimeMillis: 261000, trackViewUrl: 'https://music.apple.com/song/1' }] });
    if (host === 'musicbrainz.org') return ok({ recordings: [{ id: 'mb-1', title: 'Otso Otso', length: 261000, 'artist-credit': [{ name: 'Bayani Agbayani' }], 'first-release-date': '2003-01-01', releases: [{ title: 'Ito Gusto Mo' }] }] });
    if (host === 'en.wikipedia.org') return ok({ query: { search: [{ title: 'Otso-Otso', snippet: 'Filipino novelty song' }] } });
    return new Response('', { status: 404 });
  });
  const res = await run('aiCatalog', { song: 'Bayani Agbayani Otso Otso' });
  const providers = [...res.releases.map(r => r.provider)];
  assert.deepEqual(providers, ['Apple', 'MusicBrainz', 'Wikipedia']);
  assert.equal(res.releases[1].url, 'https://musicbrainz.org/recording/mb-1');
  assert.equal(res.releases[2].url, 'https://en.wikipedia.org/wiki/Otso-Otso');
});
test('接口不支持 /responses(404) 时自动降级多源证据 + /chat/completions，仍强制白名单验出处', async () => {
  const mbUrl = 'https://musicbrainz.org/recording/mb-2';
  const run = worker(async (address) => {
    if (address.endsWith('/responses')) return new Response('not found', { status: 404 });
    if (address.includes('musicbrainz.org')) return ok({ recordings: [{ id: 'mb-2', title: 'Прощальная', 'artist-credit': [{ name: 'Shortparis' }], 'first-release-date': '2026-10-08', releases: [{ title: 'Илиада' }] }] });
    if (address.endsWith('/chat/completions')) {
      return ok({ choices: [{ message: { content: JSON.stringify({
        transName: { value: '告别曲', url: mbUrl },
        remark: { value: '伪造来源应丢弃', url: 'https://fake.example/' }
      }) } }] });
    }
    return new Response('', { status: 404 });
  });
  const res = await run('aiRun', { song: '网易云 ID 3445739794 · Прощальная · Shortparis', query: 'Shortparis Прощальная', songId: '3445739794' });
  assert.equal(res.data.transName, '告别曲');
  assert.equal(res.data.source, mbUrl);
  assert.equal(res.data.remark, undefined);
});
test('旧听歌入口只接受主动选择的音频，传歌曲 ID 不读取媒体', async () => {
  let count=0;
  const run=worker(async()=>{count++;throw new Error('unexpected');});
  for (const action of ['aiListen','aiAudio']) {
    const result=await run(action,{songId:'5202520'});
    assert.match(result.error,/本地音频/);
  }
  assert.equal(count,0);
});
test('AI 译当前原词严格保留原毫秒时间轴并标记 transOnly', async () => {
  const run = worker(async () => ok({ choices: [{ message: { content: '{"0":"睁开双眼","1":"伸伸胳膊"}' } }] }));
  const res = await run('aiTranslate', { lines: [{ ms: 18670, text: 'Pagmulat ng mata' }, { ms: 22950, text: 'Iunat ang kamay' }] });
  assert.equal(res.transOnly, true);
  assert.deepEqual(res.rows.map(r => r.ms), [18670, 22950]);
  assert.equal(res.rows[0].translation, '睁开双眼');
});

test('留空 asr 时自动走 OpenAI 兼容多模态 input_audio 直接听歌对轴', async () => {
  let reqBody;
  let dispatch;
  const chrome = {
    runtime: { id:'test', onMessage:{ addListener:fn => { dispatch = fn; } } },
    permissions:{ contains:async () => true },
    storage:{ session:{ get:async () => ({ai:{ endpoint:'https://model.example/v1',key:'dummy-secret',model:'gpt-4o-audio-preview',asr:'' }}) } }
  };
  vm.runInNewContext(source, { chrome, fetch: async (addr, opts) => {
    reqBody = JSON.parse(opts.body);
    return ok({ choices: [{ message: { content: '{"rows":[{"ms":1500,"text":"Hello","translation":"你好"},{"ms":4200,"text":"World","translation":"世界"}]}' } }] });
  }, URL, URLSearchParams, AbortSignal, atob, btoa, Blob, FormData, Uint8Array });
  const res = await new Promise(resolve => dispatch({ action: 'aiAudio', data: { audio } }, { id:'test', url:'https://music.163.com/wiki/song?songId=1' }, resolve));
  assert.equal(reqBody.messages[0].content[1].type, 'input_audio');
  assert.equal(res.rows.length, 2);
  assert.equal(res.rows[1].translation, '世界');
});
test('Google Gemini 原生接口单模型支持 google_search 查资料与 inline_data 多模态听歌', async () => {
  const gUrl = 'https://en.wikipedia.org/wiki/Otso-Otso';
  let dispatch;
  const chrome = {
    runtime: { id:'test', onMessage:{ addListener:fn => { dispatch = fn; } } },
    permissions:{ contains:async () => true },
    storage:{ session:{ get:async () => ({ai:{ endpoint:'https://generativelanguage.googleapis.com/v1beta',key:'gem-secret',model:'gemini-2.5-flash',asr:'' }}) } }
  };
  const calls = [];
  vm.runInNewContext(source, { chrome, fetch: async (addr, opts) => {
    calls.push({ addr, body: JSON.parse(opts.body), keyHeader: opts.headers['x-goog-api-key'] });
    if (opts.body.includes('google_search')) {
      return ok({ candidates: [{
        groundingMetadata: { groundingChunks: [{ web: { uri: gUrl } }] },
        content: { parts: [{ text: JSON.stringify({ transName: { value: '八字舞', url: gUrl } }) }] }
      }] });
    }
    if (opts.body.includes('逐条翻译')) {
      return ok({ candidates: [{ content: { parts: [{ text: '{"0":"你好世界"}' }] } }] });
    }
    return ok({ candidates: [{ content: { parts: [{ text: '{"rows":[{"ms":18670,"text":"Pagmulat ng mata","translation":"睁开双眼"}]}' }] } }] });
  }, URL, URLSearchParams, AbortSignal, atob, btoa, Blob, FormData, Uint8Array });
  const rSearch = await new Promise(resolve => dispatch({ action: 'aiRun', data: { song: 'Otso Otso' } }, { id:'test', url:'https://music.163.com/wiki/song?songId=5202520' }, resolve));
  assert.equal(rSearch.data.transName, '八字舞');
  assert.equal(rSearch.data.source, gUrl);
  assert.equal(calls[0].keyHeader, 'gem-secret');
  const rAudio = await new Promise(resolve => dispatch({ action: 'aiAudio', data: { audio } }, { id:'test', url:'https://music.163.com/wiki/song?songId=5202520' }, resolve));
  assert.equal(calls[1].body.contents[0].parts[1].inline_data.mime_type, 'audio/wav');
  assert.equal(rAudio.rows[0].translation, '睁开双眼');
  const rTrans = await new Promise(resolve => dispatch({ action: 'aiTranslate', data: { songId: '5202520', hint: '平泽进风格', lines: [{ ms: 1000, text: 'Hello' }] } }, { id:'test', url:'https://music.163.com/wiki/song?songId=5202520' }, resolve));
  assert.equal(calls[2].keyHeader, 'gem-secret');
  assert.match(calls[2].addr, /:generateContent$/);
  assert.match(calls[2].body.system_instruction.parts[0].text, /平泽进风格/);
  assert.equal(rTrans.rows[0].translation, '你好世界');
});

test('热评参考与搜站内同曲免密钥可用，且相关性热评优先置顶并可注入翻译上下文', async () => {
  let transReq;
  const run = worker(async (address, opts) => {
    if (address.includes('/api/v1/resource/comments/R_SO_4_22813534')) {
      return ok({
        hotComments: [
          { likedCount: 300, user: { nickname: '路人' }, content: '太好听了' },
          { likedCount: 80, user: { nickname: '译者' }, content: '这句歌词其实是双关语翻译参考' }
        ]
      });
    }
    if (address.includes('/api/search/get/web')) {
      return ok({
        result: {
          songs: [
            { id: 2060539745, name: 'ジャングルベッド II (2020 Remaster)', artists: [{ name: 'P-MODEL' }], album: { name: 'potpourri 2020' }, duration: 230000 },
            { id: 22813580, name: 'ジャングルベッド II', artists: [{ name: 'P-MODEL' }], album: { name: 'potpourri' }, duration: 229000 }
          ]
        }
      });
    }
    if (address.endsWith('/chat/completions')) {
      transReq = JSON.parse(opts.body);
      return ok({ choices: [{ message: { content: '{"0":"测试译文"}' } }] });
    }
    return new Response('', { status: 404 });
  });
  const cRes = await run('aiComments', { songId: '22813534' });
  assert.equal(cRes.comments[0].relevant, true);
  assert.equal(cRes.comments[0].user, '译者');
  const sRes = await run('aiSameSong', { query: 'P-MODEL ジャングルベッド II', songId: '2060539745' });
  assert.equal(sRes.songs.length, 1);
  assert.equal(sRes.songs[0].id, '22813580');
  const tRes = await run('aiTranslate', { songId: '22813534', useComments: true, hint: '赛博朋克语境', lines: [{ ms: 1000, text: 'STEP TO STACK' }] });
  assert.equal(tRes.rows[0].translation, '测试译文');
  assert.match(transReq.messages[0].content, /赛博朋克语境/);
  assert.match(transReq.messages[0].content, /双关语翻译参考/);
});
