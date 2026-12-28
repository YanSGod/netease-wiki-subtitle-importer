// 诊断仅处理本地文本。手动从体检进入 AI 选行时仍要单独点击翻译。
function createHealth({ui, read, check, say, signal}) {
  const badge = node(ui.healthHost,'button','',{type:'button',hidden:true});
  badge.dataset.health = '';
  const assist = node(ui.assistHost,'button','选择待译行',{type:'button',hidden:true});
  assist.dataset.reviewLines = '';
  let latest, timer, lastKey = '';
  function render() {
    clearTimeout(timer);
    if (signal.aborted) return;
    const state = read();
    const {texts,preview,locked,dirty,durationMs} = state;
    const [orig,tr] = texts;
    if (dirty || !orig.trim() && !tr.trim()) {
      latest = null;
      lastKey = '';
      badge.hidden = assist.hidden = true;
      return;
    }
    const key = [preview,locked,durationMs,ui.grid.querySelector('[data-issues]')?.dataset.issues].join('|');
    if (key === lastKey && latest && latest.orig === orig && latest.tr === tr) return;
    lastKey = key;
    const issues = lyricInsights(orig,tr,{durationMs});
    // 快检和逐行校对覆盖范围不同，行数只在逐行表中显示。
    const grid=ui.grid.querySelector('[data-issues]');
    const problem = issues.some(i=>i.severity==='error');
    const rows = new Set(issues.filter(i=>i.kind==='missing' && i.side===0 && i.ms!=null).map(i=>i.line));
    if (!locked && !preview && !problem && issues.some(i=>i.kind==='untranslated'||i.kind==='language'||i.kind==='placeholder')) {
      try {
        const source = new Map(uniqueRows(orig,true).filter(r=>r.text).map(r=>[r.ms,r.line]));
        for (const i of issues) {
          if (i.side===1 && ['untranslated','language','placeholder'].includes(i.kind) && source.has(i.ms)) rows.add(source.get(i.ms));
        }
      } catch { rows.clear(); }
    }
    latest = {orig,tr,issues,lines:[...rows].sort((a,b)=>a-b).join(', ')};
    badge.hidden = !issues.length || !!grid;
    badge.textContent = '查看异常';
    badge.setAttribute('aria-label','校对原译，仅查看异常');
    badge.dataset.tone = problem?'error':'review';
    badge.title = issues.slice(0,6).map(i=>labels[i.side]+'第 '+i.line+' 行 · '+i.message).join('\n') || '查看逐行对照，仍需核实歌词与录音。';
    assist.hidden = locked || preview || problem || !rows.size;
    assist.textContent = '选入待译行 ('+rows.size+')';
    assist.title = '选取缺译、疑似未译及占位行，先检查选区，不会自动发送。';
  }
  function update(immediate = false) {
    clearTimeout(timer);
    const run = () => {
      try { render(); }
      catch { badge.hidden = assist.hidden = true; latest=null; }
    };
    if (immediate) run(); else timer = setTimeout(run,270);
  }
  badge.onclick = () => {
    update(true);
    if (!latest) return;
    check(latest.issues);
  };
  assist.onclick = () => {
    try {
      render();
      if (!latest || assist.hidden) return say('当前内容已变化，请重新核对。','warn');
      const inputs = [{text:latest.orig},{text:latest.tr}];
      selectTranslation(inputs, 'selected', latest.lines);
      ui.scope.value = 'selected';
      ui.ranges.value = latest.lines;
      ui.ranges.hidden = false;
      ui.ai.closest('details').open = true;
      ui.ranges.focus();
      say('已选中原文行号 '+latest.lines+'。请核对后再点“'+ui.buttons.aiTranslate.textContent+'”，尚未发送。');
    } catch(e) { say(e.message,'warn'); }
  };
  signal.addEventListener('abort',()=>{ clearTimeout(timer); latest=null; },{once:true});
  return {update};
}

function displayVersions({ui,songs,reference,cached,add,read,statuses}) {
  const ranked = rankVersions(reference,songs.slice(0,50).filter(s=>/^\d{1,16}$/.test(String(s?.id))));
  if (!ranked.length) fail('未找到其他有效版本。试试别名或去掉专辑后缀。');
  ui.aiFields.classList.add('results','versions');
  for (const s of ranked) {
    const row = node(ui.aiFields,'div','',{className:'versionRow'});
    row.dataset.songId = String(s.id);
    const head = node(row,'div','',{className:'versionHead'});
    node(head,'span',s.kind+' · '+s.score+' 分',{className:s.cautions.length?'caution':''});
    const st = statuses?.[String(s.id)];
    if (st) node(head,'span',st,{className:st==='已有译文'||st==='纯音乐'?'':'caution'});
    node(head,'b',[s.name,s.artist].filter(Boolean).join(' · '));
    const dur = s.durationMs>0 ? Math.floor(s.durationMs/60000)+':'+((s.durationMs%60000)/1000).toFixed(3).padStart(6,'0') : '';
    const delta = s.deltaMs===null ? '' : (s.deltaMs===0?'等长':(s.deltaMs>0?'+':'')+(s.deltaMs/1000).toFixed(3)+' 秒');
    node(row,'span',['ID '+s.id,s.album,dur,delta].filter(Boolean).join(' · '),{className:'dim'});
    node(row,'div',[...s.reasons,...s.cautions].join(' · '),{className:'why'});
    const actions = node(row,'div','',{className:'versionActions'});
    const save = node(actions,'button','加入队列',{type:'button'});
    save.onclick = () => {
      if (add(s)) { save.textContent = '已在队列'; save.disabled = true; }
    };
    const pull = node(actions,'button','读取该版歌词',{type:'button'});
    pull.onclick = () => read(s);
  }
  ui.aiMessage.textContent = (cached?'本次使用缓存。':'')+'找到 '+ranked.length+' 个候选。分数反映资料相似程度，时长差按候选减当前曲目计算。仍需听校。';
  return ranked;
}
