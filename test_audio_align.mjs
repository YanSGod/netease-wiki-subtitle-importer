import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {JSDOM} from 'jsdom';

const context = vm.createContext({setTimeout});
vm.runInContext(fs.readFileSync(new URL('./audio-align.js',import.meta.url),'utf8'),context);
const api=context.audioAlignTools({pause:async()=>{}});
const rate=api.rate;

// 伪随机无调性噪声，经不同强度的脉冲包络和一阶滤波，用于模拟非重复的频带变化。
function noise(seed=83,seconds=36) {
  function random() { seed=(Math.imul(1664525,seed)+1013904223)>>>0; return seed/4294967296; }
  const out=new Float32Array(rate*seconds);
  let last=0;
  for(let start=0; start<out.length;) {
    const n=Math.floor(rate*(0.07+0.35*random())), peak=0.06+0.9*random(), roll=0.015+0.975*random();
    for(let j=0; j<n; j++) {
      last+=roll*(random()*2-1-last);
      out[start+j]=last*peak*(1-j/n);
    }
    start+=n;
  }
  return out;
}
function stretch(x,ratio=1,delay=0,tail=0) {
  const pre=Math.round(delay*rate), dst=new Float32Array(Math.ceil(x.length*ratio)+pre+Math.round(tail*rate));
  for(let i=Math.max(0,pre);i<dst.length;i++) {
    const j=(i-pre)/ratio, k=Math.floor(j);
    if(k>=x.length-1) break;
    dst[i]=0.67*(x[k]+(j-k)*(x[k+1]-x[k]));
  }
  return dst;
}
const x=noise();
const base=await api.features([x]);
async function compare(y) { return api.compare(base,await api.features([y])); }
test('延时和尾部静音与音量变化',async()=>{
  const result=await compare(stretch(x,1,1.437,2.1));
  assert.equal(result.ok,true,JSON.stringify(result));
  assert.ok(Math.abs(result.offsetMs-1437)<25);
  assert.equal(result.ratio,1);
  assert.ok(Math.abs(api.mapper(result)(15000)-16437)<25);
});
test('轻微变速与偏移叠加',async()=>{
  for(const ratio of [1.016,0.98]) {
    const result=await compare(stretch(x,ratio,0.628,0.9));
    assert.equal(result.ok,true,JSON.stringify(result));
    const map=api.mapper(result);
    for (const t of [0,12000,34000]) assert.ok(Math.abs(map(t)-628-t*ratio)<45,JSON.stringify(result));
  }
});
test('内容不同或剪掉中间片段，禁用整曲映射',async()=>{
  const cut=new Float32Array(x.length-rate*3);
  cut.set(x.subarray(0,rate*15));
  cut.set(x.subarray(rate*18),rate*15);
  const replace=x.slice();
  replace.set(noise(99,3),rate*21);
  for(const y of [noise(97),cut,replace,x.slice(rate*5)]) {
    const result=await compare(y);
    assert.equal(result.ok,false,JSON.stringify(result));
    assert.throws(()=>api.mapper(result),/无法预览/);
    if(y===replace) assert.ok(result.ranges.some(([a,b])=>a<24000 && b>21000));
  }
});
test('纯静音、过短、取消任务与越界时不继续',async()=>{
  await assert.rejects(api.features([new Float32Array(rate*12)]),/声音/);
  await assert.rejects(context.audioAlignTools({check(){throw Error('取消');}}).compare(base,base),/取消/);
  const origin=await api.features([stretch(x,1,1.5)]);
  const result=await api.compare(origin,base);
  assert.equal(result.ok,true);
  const map=api.mapper(result);
  assert.throws(()=>map(100),/范围/);
  assert.throws(()=>map(40000),/范围/);
  assert.equal(map(2500),1000);
});

test('本地对轴允许恰好 10 秒和 30 分钟，超出一个采样即拒绝',async()=>{
  // 只传声道长度，在首帧前中断，不分配半小时的 PCM。
  const stop=new Error('已进入分析');
  const probe=context.audioAlignTools({check(){throw stop;}});
  for (const length of [10*rate,1800*rate])
    await assert.rejects(probe.features([{length}]),error=>error===stop);
  for (const length of [10*rate-1,1800*rate+1])
    await assert.rejects(probe.features([{length}]),/10 秒到 30 分钟/);
});

test('重复片段无法唯一定位，禁用映射', async()=>{
  const loop=noise(53,1), repeated=new Float32Array(24*rate);
  for(let pos=0; pos<repeated.length; pos+=rate) repeated.set(loop,pos);
  const track=await api.features([repeated]);
  const r=await api.compare(track,track);
  assert.equal(r.ok,false);
  assert.throws(()=>api.mapper(r),/无法预览/);
});

test('本地选择文件、显式预览、重新选择、超限、取消和销毁',async t=>{
  const {window:w}=new JSDOM('<body><details open><div></div></details></body>');
  const container=w.document.querySelector('div');
  const urls=new Set(),playing=new Set();
  let serial=0;
  w.URL.createObjectURL=()=>{ const u='blob:test/'+(++serial); urls.add(u); return u; };
  w.URL.revokeObjectURL=u=>assert.equal(urls.delete(u),true);
  Object.defineProperties(w.HTMLMediaElement.prototype,{
    readyState:{get:()=>1},duration:{get:()=>36},paused:{get(){return !playing.has(this);}},
    pause:{value(){ playing.delete(this); }},load:{value(){}},
    play:{value(){ throw Error('禁止自动播放'); }}
  });
  function simulatePlay(el) { playing.add(el); el.dispatchEvent(new w.Event('play')); }
  const decoded=[], previews=[], notifications=[];
  class LocalDecoder {
    async decodeAudioData(bytes) {
      decoded.push(bytes);
      return {sampleRate:rate,numberOfChannels:1,duration:bytes.length/rate,getChannelData:()=>bytes};
    }
  }
  const env=vm.createContext({setTimeout,OfflineAudioContext:LocalDecoder});
  vm.runInContext(fs.readFileSync(new URL('./audio-align.js',import.meta.url),'utf8'),env);
  const panel=env.createAudioAlign({container,songId:'121',notify:(...args)=>notifications.push(args),
    previewTimes:(map,label)=>previews.push([map(1200),label])});
  t.after(()=>{ panel.destroy(); w.close(); });
  const [a,b]=container.querySelectorAll('input[type=file]');
  const [analyze,stop,preview,clear]=container.querySelectorAll('button');
  const [left,right]=container.querySelectorAll('audio');
  const status=container.querySelector('[role=status]');
  function set(input,buffer,size=4000) {
    Object.defineProperty(input,'files',{configurable:true,value:[{size,arrayBuffer:async()=>buffer}]});
    input.dispatchEvent(new w.Event('change'));
  }
  async function wait() {
    const until=Date.now()+4000;
    while(analyze.disabled && Date.now()<until) await new Promise(r=>setTimeout(r,5));
    assert.equal(analyze.disabled,false);
  }
  panel.refresh();
  assert.equal(analyze.disabled,true);
  assert.equal(preview.disabled,true);
  const maxBytes=96*1024*1024;
  set(a,x,maxBytes);
  set(b,stretch(x,1,0.3,1));
  assert.equal(urls.size,2);
  assert.equal(left.controls && right.controls,true);
  assert.equal(left.autoplay || right.autoplay,false);
  simulatePlay(left);
  simulatePlay(right);
  assert.equal(left.paused,true);
  const drawer=container.closest('details');
  drawer.open=false;
  drawer.dispatchEvent(new w.Event('toggle'));
  assert.equal(right.paused,true);
  drawer.open=true;
  analyze.click();
  await wait();
  assert.equal(previews.length,0);
  assert.equal(preview.disabled,false);
  left.currentTime=5;
  container.querySelectorAll('button')[4].click();
  assert.equal(right.currentTime,5.3);
  preview.click();
  assert.equal(previews[0][0],1500);
  assert.match(previews[0][1],/延后 300 ms/);
  const changed=x.slice();
  changed.set(noise(552,3),rate*21);
  set(b,changed);
  assert.equal(urls.size,2);
  assert.equal(urls.has('blob:test/2'),false);
  assert.equal(preview.disabled,true);
  analyze.click();
  await wait();
  assert.equal(preview.disabled,true);
  container.querySelectorAll('button')[4].click();
  assert.ok(left.currentTime>=19 && left.currentTime<=23);
  preview.click();
  assert.equal(previews.length,1);
  set(b,x,maxBytes+1);
  assert.equal(right.hidden,true);
  assert.equal(urls.size,1);
  analyze.click();
  await wait();
  assert.match(status.textContent,/96 Mi?B/);
  assert.equal(decoded.length,4);
  set(b,x);
  analyze.click();
  stop.click();
  await wait();
  assert.equal(preview.disabled,true);
  assert.match(status.textContent,/已取消/);
  assert.equal(decoded.length,4);
  set(a,{length:1800*rate+1});
  analyze.click();
  await wait();
  assert.match(status.textContent,/原录音超过 30 分钟/);
  assert.equal(decoded.length,5);
  assert.equal(preview.disabled,true);
  assert.deepEqual(notifications,[]);
  clear.click();
  assert.equal(urls.size,0);
  set(a,x);
  set(b,x);
  analyze.click();
  panel.destroy();
  assert.equal(urls.size,0);
  await new Promise(r=>setTimeout(r,10));
  assert.equal(container.childElementCount,0);
  assert.equal(previews.length,1);
});
