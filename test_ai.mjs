import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';

// 测试源码中的 worker，构建检查另行比对发行脚本。所有请求均由离线替身接收。
const source = fs.readFileSync(new URL('./ai-runtime.js', import.meta.url), 'utf8');
function worker(fetch, clock = Date, asr = 'segments-model') {
  let dispatch;
  const chrome = {
    runtime: { id:'test', onMessage:{ addListener:fn => { dispatch = fn; } } },
    permissions:{ contains:async () => true },
    storage:{ session:{ get:async () => ({ai:{ endpoint:'https://model.example/v1',key:'dummy-secret',model:'search-model',asr }}) } }
  };
  vm.runInNewContext(source, { chrome, fetch, Date: clock, URL, URLSearchParams, AbortSignal, atob, btoa, Blob, FormData, Uint8Array });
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

test('v3.3.0: 多模态轻微时间抖动自动顺延、跨批上下文续接、同曲歌词状态核查', async () => {
  let transReq;
  let dispatch;
  const chrome = {
    runtime: { id:'test', onMessage:{ addListener:fn => { dispatch = fn; } } },
    permissions:{ contains:async () => true },
    storage:{ session:{ get:async () => ({ai:{ endpoint:'https://generativelanguage.googleapis.com/v1beta',key:'gem-secret',model:'gemini-2.5-pro',asr:'' }}) } }
  };
  vm.runInNewContext(source, { chrome, fetch: async (addr, opts) => {
    if (addr.includes('/api/song/lyric?os=pc&id=111')) return ok({ nolyric: true });
    if (addr.includes('/api/song/lyric?os=pc&id=222')) return ok({ lrc: { lyric: '[00:01.00]a' }, tlyric: { lyric: '[00:01.00]甲' } });
    if (addr.includes('/api/song/lyric?os=pc&id=333')) return ok({ lrc: { lyric: '[00:01.00]a' } });
    if (addr.includes('/api/song/lyric?os=pc&id=444')) return ok({ code: 200, uncollected: true });
    const body = JSON.parse(opts.body);
    if (opts.body.includes('逐条翻译')) {
      transReq = body;
      return ok({ candidates: [{ content: { parts: [{ text: '{"80":"继续唱"}' }] } }] });
    }
    return ok({ candidates: [{ content: { parts: [{ text: '{"rows":[{"ms":1000,"text":"A","translation":"甲"},{"ms":950,"text":"B","translation":"乙"}]}' }] } }] });
  }, URL, URLSearchParams, AbortSignal, atob, btoa, Blob, FormData, Uint8Array });
  const run = (action, data) => new Promise(resolve => dispatch({ action, data }, { id:'test', url:'https://music.163.com/wiki/song?songId=1' }, resolve));

  const rAudio = await run('aiAudio', { audio });
  assert.equal(rAudio.rows.length, 2);
  assert.equal(rAudio.rows[0].ms, 1000);
  assert.equal(rAudio.rows[1].ms, 1010);
  assert.match(rAudio.note, /顺延 1 处/);

  const rTrans = await run('aiTranslate', { lines: [{ ms: 5000, text: 'Keep singing' }], offset: 80, prevTail: [{ text: 'Shintoku', translation: '身毒' }] });
  assert.equal(rTrans.rows[0].translation, '继续唱');
  assert.match(transReq.contents[0].parts[1].text, /Shintoku => 身毒/);

  const rStat = await run('aiLyricStatus', { ids: ['111', '222', '333', '444'] });
  assert.deepEqual({ ...rStat.statuses }, { '111': '纯音乐', '222': '已有译文', '333': '仅有原文', '444': '无歌词' });
});

test('候选核查将空响应、非法字段和失败状态与无歌词区分开', async () => {
  const replies = [ok({}), ok({ code: 403, nolyric: true }), ok({ lrc: { lyric: 123 } }),
    new Response('not found', { status: 404 }), ok({ lrc: { lyric: '' } }),
    ok({ lrc: { lyric: '[00:00.00]纯音乐，请欣赏' } })];
  const run = worker(async () => replies.shift());
  const result = await run('aiLyricStatus', { ids: [1,2,3,4,5,6] });
  assert.deepEqual(Object.values(result.statuses), ['查询失败','查询失败','查询失败','查询失败','无歌词','纯音乐']);
  assert.match(result.note, /失败/);
});

test('候选核查遇 HTTP 或业务限频即停，暂停期同曲与候选均不再发请求', async () => {
  for (const limited of [new Response('', {status:429}), ok({code:405}), ok({code:'503'}), ok({msg:'操作频繁'})]) {
    let calls = 0, now = 0;
    const run = worker(async () => ++calls === 2 ? limited : ok({ nolyric:true }), { now: () => now });
    const result = await run('aiLyricStatus', { ids: [1,2,3] });
    assert.deepEqual({ ...result.statuses }, { 1:'纯音乐', 2:'查询失败', 3:'未查' });
    assert.match(result.note, /暂停/);
    assert.match((await run('aiSameSong', { query: 'test' })).error, /暂停/);
    assert.equal((await run('aiLyricStatus', { ids: [4] })).statuses[4], '未查');
    assert.equal(calls, 2);
    now += 300001;
    assert.equal((await run('aiLyricStatus', { ids: [4] })).statuses[4], '纯音乐');
    assert.equal(calls, 3);
  }
});

test('同曲搜索限频时核查只展示已缓存状态，暂停时未访问的候选标为未查', async () => {
  let calls = 0;
  const run = worker(async () => ++calls === 1 ? ok({ uncollected:true }) : ok({ code:429 }));
  await run('aiLyricStatus', { ids: [1] });
  assert.match((await run('aiSameSong', { query: 'test' })).error, /暂停/);
  const result = await run('aiLyricStatus', { ids: [1,2] });
  assert.deepEqual({ ...result.statuses }, { 1:'无歌词', 2:'未查' });
  assert.match(result.note, /暂停/);
  assert.equal(calls, 2);
});

test('核查合并同批并发，过滤重复和无效 ID，短时只缓存标签，单次最多 15 个', async () => {
  let calls = 0, now = 0;
  const run = worker(async () => { calls++; return ok({ lrc:{ lyric: 'fixture-only' } }); }, { now: () => now });
  const ids = ['bad', '1', 1, ...Array.from({length:20}, (_,i) => i+1)];
  const [first, second] = await Promise.all([run('aiLyricStatus',{ids}), run('aiLyricStatus',{ids})]);
  assert.equal(Object.keys(first.statuses).length, 15);
  assert.equal(second.statuses[15], '仅有原文');
  assert.equal(first.note, undefined);
  assert.ok(!JSON.stringify(first).includes('fixture-only'));
  await run('aiLyricStatus',{ids:[1,2,3]});
  assert.equal(calls,15);
  now += 60001;
  await run('aiLyricStatus',{ids:[1]});
  assert.equal(calls,16);
});

test('核查总时限 20 秒，未开始的候选不再请求', async () => {
  let now = 0;
  const run = worker(async () => { now += 5000; return ok({ nolyric:true }); }, { now: () => now });
  const result = await run('aiLyricStatus',{ ids:[1,2,3,4,5,6] });
  assert.deepEqual(Object.values(result.statuses), ['纯音乐','纯音乐','纯音乐','纯音乐','未查','未查']);
  assert.match(result.note,/超时/);
  assert.equal(now, 20000);
});

function multimodalPair(first, second) {
  const rows = [{ ms:first, text:'A', translation:'甲' }, { ms:second, text:'B', translation:'乙' }];
  const run = worker(async () => ok({ choices:[{ message:{ content:JSON.stringify({ rows }) } }] }), Date, '');
  return run('aiAudio', { audio:{ ...audio, ext:'mp3' } });
}

test('多模态拒绝无效毫秒值，不把缺失时间转换成 0 再顺延', async () => {
  for (const ms of [null, false, '', '0', 0.5]) {
    const result = await multimodalPair(80, ms);
    assert.match(result.error, /时间轴或歌词格式异常/, JSON.stringify(ms));
    assert.equal(result.rows, undefined);
  }
});

test('多模态仅允许顺延倒退不超过 200 毫秒的相邻时间点', async () => {
  const edge = await multimodalPair(200, 0);
  assert.deepEqual(Array.from(edge.rows, row => row.ms), [200, 210]);
  assert.match(edge.note, /顺延 1 处/);
  const invalid = await multimodalPair(201, 0);
  assert.match(invalid.error, /倒退严重/);
  assert.equal(invalid.rows, undefined);
});
