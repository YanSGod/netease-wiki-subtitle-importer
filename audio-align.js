// 本地录音对轴。只处理用户选定的文件，不播放、不保存。核心独立于 DOM，便于离线回归。
function audioAlignTools({check = () => {}, pause = () => new Promise(resolve => setTimeout(resolve, 0))} = {}) {
  const rate = 8000, hop = 160, ms = 20, size = 256, bands = 8;
  const reverse = Array.from({length:size}, (_,i) => parseInt(i.toString(2).padStart(8,'0').split('').reverse().join(''),2));
  const hann = Float32Array.from(reverse, i => 0.5 - 0.5*Math.cos(2*Math.PI*i/(size-1)));
  const cos = Float32Array.from({length:size}, (_,i) => Math.cos(2*Math.PI*i/size));
  const sin = Float32Array.from({length:size}, (_,i) => -Math.sin(2*Math.PI*i/size));
  const edges = [2,5,9,15,24,38,58,87,124];
  const median = v => v.sort((a,b) => a-b)[v.length >> 1];
  const tick = async () => { check(); await pause(); check(); };

  async function features(channels, sampleRate = rate) {
    const len = channels[0]?.length;
    if (sampleRate !== rate || channels.length > 2 || !len || len > rate*1800 || len < rate*10)
      throw new Error('请选择 10 秒到 30 分钟的单声道或立体声录音。');
    const n = Math.floor((len-size)/hop)+1, real = new Float32Array(size), imag = new Float32Array(size);
    const energy = new Float32Array(n), log = new Float32Array(n*bands);
    const first = channels[0], second = channels[1] || first;
    for (let t=0; t<n; t++) {
      if (!(t % 420)) await tick();
      // 32 ms 汉宁窗，20 ms 移动一步。只保留 8 个频段内的对数能量。
      const at = t*hop;
      for (let i=0; i<size; i++) {
        const j = at+reverse[i];
        real[i] = 0.5*(first[j]+second[j])*hann[i];
        imag[i] = 0;
      }
      for (let half=1; half<size; half*=2) {
        const stride = size/(2*half);
        for (let start=0; start<size; start+=2*half) {
          for (let a=start, k=0; a<start+half; a++, k+=stride) {
            const b=a+half, x=real[b]*cos[k]-imag[b]*sin[k], y=real[b]*sin[k]+imag[b]*cos[k];
            real[b]=real[a]-x; real[a]+=x;
            imag[b]=imag[a]-y; imag[a]+=y;
          }
        }
      }
      for (let b=0; b<bands; b++) {
        let sum=0;
        for (let i=edges[b]; i<edges[b+1]; i++) sum+=real[i]*real[i]+imag[i]*imag[i];
        energy[t]+=sum;
        log[t*bands+b]=Math.log(1e-10+sum);
      }
    }
    const ref=energy.slice().sort()[Math.floor(n*0.96)];
    if (!(ref>1e-7)) throw new Error('这份录音几乎没有可比对的声音。');
    const audible = x => x>ref*1e-4;
    const start=energy.findIndex(audible), end=energy.findLastIndex(audible);
    if (end-start<400) throw new Error('有声部分不足 8 秒，无法可靠对轴。');
    const data = new Float32Array(n*bands), valid = new Uint8Array(n);
    for (let t=3; t<n-3; t++) {
      if (!audible(energy[t])) continue;
      let norm=0;
      for (let i=t*bands; i<(t+1)*bands; i++) {
        const d = log[i+2*bands]+log[i+3*bands]-log[i-2*bands]-log[i-3*bands];
        data[i]=d;
        norm+=d*d;
      }
      if (norm<0.3) continue;
      valid[t]=1;
      const inv=1/Math.sqrt(norm);
      for (let i=t*bands; i<(t+1)*bands; i++) data[i]*=inv;
    }
    return {data,valid,start,end,n,duration:Math.round(1000*len/rate)};
  }

  // 各窗口独立找峰，并与次峰相比。反复出现的节拍不算唯一地标。
  function anchor(a,b,x) {
    const extra = Math.abs((b.end-b.start)-(a.end-a.start));
    const radius = Math.min(4500, 750 + extra + Math.ceil((a.end-a.start)*0.05));
    const predicted = b.start+(x-a.start)*(b.end-b.start)/(a.end-a.start);
    const lo=Math.max(0,Math.floor(predicted-radius)), hi=Math.min(b.n-1,Math.ceil(predicted+radius));
    const scores=new Float32Array(hi-lo+1), indices=[];
    for(let j=-70; j<=70; j+=3) if(a.valid[x+j]) indices.push(j);
    if(indices.length<18) return null;
    let best=-Infinity, y=lo;
    for (let k=lo; k<=hi; k++) {
      let sum=0;
      for (let j=0; j<indices.length; j++) {
        const off=indices[j];
        if(!b.valid[k+off]) continue;
        const p=(x+off)*bands, q=(k+off)*bands;
        for (let h=0; h<bands; h++) sum+=a.data[p+h]*b.data[q+h];
      }
      const score=sum/indices.length;
      scores[k-lo]=score;
      if(score>best) {best=score; y=k;}
    }
    let runner=0;
    for (let k=lo; k<=hi; k++) if(Math.abs(k-y)>16) runner=Math.max(runner,scores[k-lo]);
    return {x,y,score:best,unique:best>=0.44 && best-runner>=0.09};
  }

  async function compare(a,b,progress = () => {}) {
    const points=[], span=a.end-a.start, count=Math.max(5,Math.min(150,Math.ceil(span/160)));
    for(let i=0; i<count; i++) {
      if (!(i % 2)) { progress(i,count); await tick(); }
      const x=Math.round(a.start+55+(span-110)*i/(count-1));
      const item=anchor(a,b,x);
      if(item) points.push(item);
    }
    const good=points.filter(p=>p.unique), result={ok:false,matched:good.length,total:points.length,
      sourceMs:a.duration,targetMs:b.duration,ranges:[]};
    if (good.length<4 || good.at(-1).x-good[0].x<span*0.58) {
      result.reason='没有找到足够多且分布稳定的对应片段。可能是不同录音、片段太短或重复太多。';
      return result;
    }
    // 用长间距点对的中位斜率估计时长比例，防止局部误配拖偏整首歌。
    const slopes=[];
    for (const p of good) for (const q of good) if(q.x-p.x>=span*0.35) slopes.push((q.y-p.y)/(q.x-p.x));
    let ratio=median(slopes);
    if (!Number.isFinite(ratio) || ratio<=0) {
      result.reason='对应片段的顺序不一致，无法整曲对轴。';
      return result;
    }
    if (Math.abs(ratio-1)*span<1.2) ratio=1;
    const shift=median(good.map(p=>p.y-ratio*p.x));
    const offsetMs=Math.round(shift*ms);
    const consistent=good.filter(p=>Math.abs(p.y-ratio*p.x-shift)<=4);
    result.matched=consistent.length;
    const interval = (from,to) => {
      const last=result.ranges.at(-1);
      if(last && last[1]>=from*ms) last[1]=to*ms;
      else result.ranges.push([from*ms,to*ms]);
    };
    // 对拟合曲线全长复核，检测局部替换、剪辑以及首尾有声内容被截断。
    const edgeA=(b.start-shift)/ratio, edgeB=(b.end-shift)/ratio;
    if (Math.abs(edgeA-a.start)>35) interval(0,Math.min(a.n,Math.max(a.start,Math.ceil(edgeA))));
    let checked=0;
    for(let left=a.start; left<=a.end; left+=75) {
      if (!(checked++ % 60)) await tick();
      let sum=0, active=0;
      const right=Math.min(a.end+1,left+75);
      for (let i=left; i<right; i++) {
        const k=Math.round(i*ratio+shift);
        if(!a.valid[i] && !b.valid[k]) continue;
        active++;
        if(!a.valid[i] || !b.valid[k]) continue;
        for (let h=0; h<bands; h++) sum+=a.data[i*bands+h]*b.data[k*bands+h];
      }
      if(active>=15 && sum/active<0.36) interval(left,right);
    }
    if (Math.abs(edgeB-a.end)>35) interval(Math.max(0,Math.min(a.end,Math.floor(edgeB))),a.n);
    if (Math.abs(ratio-1)>0.05 || result.ranges.length || consistent.length<4 || consistent.length<points.length*0.8) {
      result.reason='可能有剪辑、局部变速或不一致的片段，无法用一条时间轴覆盖全曲。请分段听校。';
      return result;
    }
    return {...result,ok:true,ratio,offsetMs};
  }

  function mapper(result) {
    if (!result?.ok) throw new Error('未确认整曲匹配，无法预览。');
    return value => {
      const out=Math.round(value*result.ratio+result.offsetMs);
      if (!Number.isFinite(value) || value<0 || value>result.sourceMs || !Number.isFinite(out) || out<0 || out>result.targetMs)
        throw new Error('有时间点超出录音范围，请先核对歌词起止位置。');
      return out;
    };
  }
  return {features,compare,mapper,rate};
}

function createAudioAlign({container,notify,previewTimes,songId}) {
  const doc=container.ownerDocument;
  function add(parent,tag,text='',css='') {
    const el=doc.createElement(tag);
    el.textContent=text;
    if(css) el.style.cssText=css;
    parent.append(el);
    return el;
  }
  const section=add(container,'section','','display:grid;gap:8px;min-width:0;line-height:1.55;color:#392f30;font-size:13px;overflow-wrap:anywhere');
  section.setAttribute('aria-label','本地录音对轴');
  const accent='#a52431';
  const head=add(section,'div','','display:flex;align-items:center;flex-wrap:wrap;gap:6px 12px');
  add(head,'strong','本地录音对轴','font-size:14px');
  add(head,'span','文件仅在本页处理','color:#716568;font-size:12px');
  const pair=add(section,'div','','display:grid;gap:8px;grid-template-columns:repeat(auto-fit,minmax(min(100%,225px),1fr))');
  const players=new Map(), urls=doc.defaultView?.URL, drawer=container.closest('details');
  function pauseAll(except) {
    for(const p of players.values()) if(p!==except && !p.paused) p.pause();
  }
  function drawerToggle() { if(!drawer.open) pauseAll(); }
  drawer?.addEventListener('toggle',drawerToggle);
  function release(input) {
    const p=players.get(input), url=p.getAttribute('src');
    if(!url) return;
    if(!p.paused) p.pause();
    p.hidden=true;
    p.removeAttribute('src');
    p.load();
    urls.revokeObjectURL(url);
  }
  function seek(player,seconds) {
    pauseAll();
    if(player.hidden || !player.readyState) return notify('请等录音加载完成，或检查浏览器能否播放此文件。',true);
    player.currentTime=Math.max(0,Math.min(seconds,player.duration));
  }
  function picker(label) {
    const field=add(pair,'div','','display:grid;gap:5px;min-width:0;background:#fcf8f7;border:1px solid #e8ddda;padding:9px;border-radius:8px');
    const group=add(field,'label','','display:grid;gap:5px;min-width:0');
    add(group,'strong',label,'font-weight:600;color:#593639');
    const input=add(group,'input','','display:block;width:100%;min-width:0;box-sizing:border-box;padding:5px;font-size:12px;background:#fff');
    input.type='file';
    input.accept='audio/*,.m4a,.flac,.wav,.mp3,.ogg,.aac,.opus';
    const p=add(field,'audio','','width:100%;min-width:0;height:36px');
    players.set(input,p);
    p.controls=true;
    p.hidden=true;
    p.preload='metadata';
    p.setAttribute('aria-label',label+'试听');
    p.addEventListener('play',()=>pauseAll(p));
    input.addEventListener('change',()=>{
      reset();
      release(input);
      const file=input.files?.[0];
      if(dead || !file?.size || file.size>96*1024*1024 || !urls?.createObjectURL) return;
      p.src=urls.createObjectURL(file);
      p.hidden=false;
    });
    return input;
  }
  const source=picker('原录音 · 对应已有时间轴');
  const target=picker('目标录音'+(songId?' · '+songId:''));
  add(section,'div','每份 10 秒至 30 分钟，最大 96 MB。仅适合同一录音的偏移或轻微变速，歌词是否一致仍需听校。','color:#716568;font-size:12px');
  const buttons=add(section,'div','','display:flex;gap:6px;flex-wrap:wrap;align-items:center');
  function button(text,run) {
    const el=add(buttons,'button',text);
    el.type='button';
    el.addEventListener('click',run);
    return el;
  }
  const analyze=button('比对录音',start);
  const cancel=button('取消分析',stop);
  const preview=button('预览新时间轴',showPreview);
  const clear=button('清空录音',()=>{ release(source); release(target); source.value=''; target.value=''; reset(); });
  const status=add(section,'div','','white-space:pre-line');
  const cues=add(section,'div','','');
  function drawCues(r) {
    cues.replaceChildren();
    function cue(text,fn) {
      const el=add(cues,'button',text,'margin:2px 6px 2px 0');
      el.type='button';
      el.addEventListener('click',fn);
    }
    const a=players.get(source), b=players.get(target);
    if(r && !a.hidden) {
      if(r.ok && !b.hidden) cue('将目标定位到原录音当前位置',()=>seek(b,a.currentTime*r.ratio+r.offsetMs/1000));
      for(const [from] of r.ranges) cue('原录音 '+time(from),()=>seek(a,from/1000));
    }
    cues.hidden=!cues.childElementCount;
  }
  status.setAttribute('role','status');
  let dead=false,job=null,result=null;
  // 阻止音频拖入时触发外层歌词文件导入。
  for (const event of ['dragover','drop']) section.addEventListener(event,e=>{
    e.stopPropagation();
    if(e.target!==source && e.target!==target) e.preventDefault();
  });
  function message(text='',error=false) {
    status.textContent=text;
    status.hidden=!text;
    status.style.color=error?accent:'#473f40';
  }
  function refresh() {
    if (dead) return;
    const running=!!job;
    source.disabled=target.disabled=running;
    analyze.disabled=running || !source.files?.length || !target.files?.length;
    cancel.hidden=!running;
    cancel.disabled=!!job?.cancelled;
    preview.hidden=preview.disabled=!result?.ok || running;
    clear.disabled=running || (!source.files?.length && !target.files?.length);
    for (const el of [analyze,preview]) {
      const primary=el===(result?.ok?preview:analyze) && !el.disabled;
      el.style.background=primary?accent:'';
      el.style.color=primary?'white':'';
    }
  }
  function reset() {
    if(job) stop();
    result=null;
    drawCues();
    message();
    refresh();
  }
  function stop() {
    if(!job) return;
    job.cancelled=true;
    message('正在取消。若浏览器正在解码，将在该步骤结束后释放录音。');
    refresh();
  }
  const time=t=>Math.floor(t/60000)+':'+String(Math.floor(t/1000)%60).padStart(2,'0');
  function label(r) {
    const delta=r.offsetMs>0?'延后 '+r.offsetMs+' ms':r.offsetMs<0?'提前 '+(-r.offsetMs)+' ms':'起点不变';
    return '本地对轴 · '+delta+(r.ratio===1?' · 速度不变':' · 时间乘以 '+r.ratio.toFixed(5));
  }
  async function showPreview() {
    if(dead || job || !result?.ok) return;
    try { await previewTimes(audioAlignTools().mapper(result),label(result)); }
    catch(e) { if(!dead) notify(e.message||'无法预览，请检查原时间轴。',true); }
  }
  async function start() {
    if(dead || job || !source.files?.[0] || !target.files?.[0]) return;
    const token=job={cancelled:false};
    result=null;
    drawCues();
    refresh();
    const check=()=>{ if(dead || token.cancelled) throw Error('已取消分析。'); };
    try {
      const files=[source.files[0],target.files[0]];
      if(files.some(f=>!f.size || f.size>96*1024*1024)) throw Error('录音为空或超过 96 MB，请重新选择。');
      const Offline=globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
      if(!Offline) throw Error('此浏览器不支持本地音频解码。');
      const tools=audioAlignTools({check});
      // 每次只保留一份已解码 PCM；提取后仅保存频谱特征。离线解码不连接输出设备。
      async function read(file,name) {
        check();
        message('正在读取'+name+'…');
        const context=new Offline(1,1,tools.rate);
        const bytes=await file.arrayBuffer();
        check();
        let buffer;
        try { buffer=await context.decodeAudioData(bytes); }
        catch { throw Error(name+'解码失败，请使用浏览器可播放的本地音频。'); }
        check();
        if(buffer.numberOfChannels>2 || buffer.duration>1800) throw Error(name+'超过 30 分钟或声道数超过 2。');
        message('正在分析'+name+'…');
        return tools.features(Array.from({length:buffer.numberOfChannels},(_,i)=>buffer.getChannelData(i)),buffer.sampleRate);
      }
      const a=await read(files[0],'原录音'), b=await read(files[1],'目标录音');
      const r=await tools.compare(a,b,(i,n)=>message('正在比对片段 · '+(i+1)+' / '+n));
      check();
      result=r;
      drawCues(r);
      const heading='原录音 '+time(r.sourceMs)+' → 目标 '+time(r.targetMs)+'　匹配 '+r.matched+' / '+r.total+' 个位置';
      const silence=f=>[f.start*0.02,(f.n-1-f.end)*0.02];
      const [left,right]=[silence(a),silence(b)];
      const padding=Math.max(...left,...right)>=0.3 ? '\n首尾静音估计（秒）　原 '+left.map(v=>v.toFixed(1)).join(' / ')+
        '　目标 '+right.map(v=>v.toFixed(1)).join(' / ') : '';
      const warn=r.ranges.slice(0,5).map(([s,e])=>time(s)+'–'+time(e)).join('、');
      message(heading+padding+'\n'+(r.ok?label(r)+'\n请先检查预览，尚未改动歌词。':r.reason)+
        (warn?'\n原录音待听校区段　'+warn+(r.ranges.length>5?' 等 '+r.ranges.length+' 处':''):''),!r.ok);
    } catch(e) {
      if(!dead) message(token.cancelled?'已取消分析。':e.message||'无法分析录音。',!token.cancelled);
    } finally {
      job=null;
      refresh();
    }
  }
  refresh();
  message();
  drawCues();
  return {refresh,destroy(){
    dead=true;
    if(job) job.cancelled=true;
    drawer?.removeEventListener('toggle',drawerToggle);
    release(source); release(target);
    source.value=''; target.value='';
    result=null;
    section.remove();
  }};
}
