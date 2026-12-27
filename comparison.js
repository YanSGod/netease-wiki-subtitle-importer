// 对照表只编辑一份副本。按时间匹配，不按数组下标把后续行强行配到前一行。
function createComparison({host, texts, enabled, title, both, ambiguous = [], findings = [], jump, onDirty, onRecheck}) {
  const [left, right] = texts;
  const timed = timedText(left) || timedText(right);
  const simple = text => text.split('\n').map((text, i) => ({ text, ms: i, raw: '', line: i + 1 }));
  let rows, details = [], editable = true;
  if (timed) {
    const result = diff(left, right);
    rows = [result.origAll, result.transAll];
    details = result.details;
    editable = rows.every((side, i) => {
      if (!enabled[i]) return true;
      const lines = texts[i].split('\n');
      return lines.filter(l => l.trim()).length === side.length &&
        side.every(r => !r.reversed && lines[r.line-1] === r.raw + r.text);
    });
  } else rows = texts.map(t => t ? simple(t) : []);
  const lookup = rows.map(side => new Map(side.map(r => [r.ms, r])));
  const flags = new Map();
  function flag(ms, label, message) {
    if (!flags.has(ms)) flags.set(ms, new Map());
    flags.get(ms).set(label, message);
  }
  const marks = {missing:'缺译', extra:'错位', missingEmpty:'缺空轴', extraEmpty:'多空轴', format:'标签不同', order:'顺序倒退'};
  if (both) {
    for (const d of details) flag(d.ms, marks[d.kind] || '请核对', d.message);
    // 仅对唯一相邻的一缺一多标注差值。仍各占一行，不擅自合并或移动时间。
    const off = details.filter(d=>d.kind==='missing'||d.kind==='extra').sort((a,b)=>a.ms-b.ms);
    for (let i=1; i<off.length; i++) {
      const a=off[i-1], b=off[i];
      if (a.kind===b.kind || b.ms-a.ms>500 || a.ms-off[i-2]?.ms<=500 || off[i+1]?.ms-b.ms<=500) continue;
      const delta = a.kind==='missing' ? b.ms-a.ms : a.ms-b.ms;
      const label = (delta>0?'+':'') + delta + ' ms';
      for (const d of [a,b]) flag(d.ms,label,'附近有未对应的时间，译文与原文相差 '+label+'。请核对是否同一句。');
    }
  } else for (const d of details) if(d.kind==='order') flag(d.ms,marks.order,d.message);
  for (const ms of ambiguous) flag(ms, '分栏待定', '语言不明确，可在上方切换多行规则。');
  const hints = {placeholder:'占位', language:'语种', long:'长句',dense:'过密',repeat:'重复',duration:'超时',untranslated:'疑似未译',tag:'标签',duplicate:'同轴'};
  for (const d of findings) {
    const ms = timed ? d.ms : d.line-1;
    if (ms!=null && hints[d.kind] && lookup[d.side]?.has(ms)) flag(ms,hints[d.kind],d.message);
  }
  const repeats = new Map();
  for (const r of rows[0]) {
    const tr = lookup[1].get(r.ms)?.text;
    if (!timed && both && r.text && !tr) flag(r.ms, '缺译', '此行缺少译文');
    if (!r.text || !tr) continue;
    if (r.text === tr) flag(r.ms, '原译相同', '请核对是否为相同的专名、拟声词或重复导入。');
    const key = compact(r.text);
    if (!repeats.has(key)) repeats.set(key, { variants: new Set(), times: [] });
    const group = repeats.get(key);
    group.variants.add(compact(tr));
    group.times.push(r.ms);
  }
  for (const {variants, times} of repeats.values()) {
    if (variants.size > 1) for (const ms of times) flag(ms, '重复句异译', '同一句原文有多种译法，请按语境决定是否保留。');
  }
  if (!timed && both) for (const r of rows[1]) if (!lookup[0].get(r.ms)?.text && r.text) flag(r.ms, '缺原文', '此行缺少原文');
  const times = [...new Set([...lookup[0].keys(), ...lookup[1].keys()])].sort((a,b) => a-b);
  const exceptions = times.filter(ms => flags.has(ms));
  const changes = [new Map(), new Map()];
  const top = node(host,'div','',{ className:'row compareTop' });
  node(top,'strong',title + ' · ' + times.length + ' 行',{ className:'compareTitle' });
  function btn(parent, text, fn, className = '') {
    const b = node(parent,'button',text,{type:'button', className});
    b.addEventListener('click',fn);
    return b;
  }
  let page = 0;
  const search=node(top,'input','',{className:'pairFilter',type:'search',placeholder:'查文字或时间',maxLength:160});
  search.setAttribute('aria-label','在原译中查文字或时间');
  search.oninput=()=>{page=0;display();};
  const filterLabel = node(top,'label','',{className:'aiOpt'});
  const filter = node(filterLabel,'input','',{type:'checkbox',disabled:!exceptions.length});
  filter.dataset.issues = String(exceptions.length);
  filterLabel.append('只看异常 ' + exceptions.length);
  filterLabel.hidden = !exceptions.length;
  filter.onchange = () => { page = 0; display(); };
  const revise = btn(top, '重新预览', () => onRecheck(value()),'primary');
  revise.dataset.recheck = '';
  revise.hidden = true;
  const list = node(host,'div','',{className:'pairScroll'});
  const pager = node(host,'div','',{className:'pairPager'});
  const totals = node(pager,'span');
  const prev = btn(pager,'上一页',()=>{page--; display();});
  const next = btn(pager,'下一页',()=>{page++; display();});
  const hint = node(host,'div','',{className:'pairHint'});
  function indicate() {
    const n = changes[0].size + changes[1].size;
    revise.hidden = !n;
    revise.textContent = '重新预览 ' + n + ' 处修改';
    hint.textContent = n ? '修改仅在对照表里。重新预览后再确认写入。' :
      !editable ? '包含多时间标签、特殊格式或倒序，请在原编辑区修改。' :
      !enabled.some(Boolean) ? '当前只读。' : '';
    onDirty(Boolean(n));
  }
  function value() {
    return texts.map((text,i) => {
      if (!changes[i].size) return null;
      if (!timed) {
        const lines = text ? text.split('\n') : [];
        for (const [ms, val] of changes[i]) lines[ms] = val;
        return lines.join('\n');
      }
      const lines = text ? text.split('\n') : [];
      const additions = [];
      for (const [ms,val] of changes[i]) {
        const old = lookup[i].get(ms);
        if (old) lines[old.line-1] = old.raw + val;
        else additions.push([ms, lookup[1-i].get(ms).raw + val]);
      }
      if (!additions.length) return lines.join('\n');
      // 只插到现有时间轴的间隙，不丢弃未改动行或它们之间的空白。
      additions.sort(([a],[b]) => a-b);
      let start = 0, cursor = 0;
      const merged = [];
      for (const r of rows[i]) {
        while (cursor < additions.length && additions[cursor][0] < r.ms) merged.push(additions[cursor++][1]);
        while (start < r.line) merged.push(lines[start++]);
      }
      return [...merged, ...additions.slice(cursor).map(a=>a[1]), ...lines.slice(start)].join('\n');
    });
  }
  function fit(el) {
    el.style.height = 'auto';
    el.style.height = Math.max(30, Math.min(130, el.scrollHeight + 2)) + 'px';
  }
  function display() {
    list.replaceChildren();
    list.scrollTop = 0;
    const needle=search.value.trim().toLowerCase();
    const selected=filter.checked?exceptions:times;
    const view=!needle?selected:selected.filter(ms=>lookup.some((map,i)=>{
      const row=map.get(ms);
      return ((row?.raw||'')+(changes[i].get(ms)??row?.text??'')).toLowerCase().includes(needle);
    }));
    const size = 36;
    pager.hidden = view.length <= size;
    prev.disabled = page === 0;
    next.disabled = (page+1)*size >= view.length;
    totals.textContent = '第 ' + (page*size+1) + '–' + Math.min((page+1)*size,view.length) + ' 行 / 共 ' + view.length + ' 行';
    const head = node(list,'div','',{className:'pair headings'});
    for (const s of [timed?'时间':'行号','原文' + (!enabled[0]?' · 保留':''),'','译文' + (!enabled[1]?' · 保留':''),'校对']) node(head,'span',s);
    const inputs = [];
    if (!view.length) node(list,'div','没有符合条件的行。可清空关键词或取消“只看异常”。',{className:'pairHint'});
    for (const ms of view.slice(page*size,(page+1)*size)) {
      const pair = lookup.map(side => side.get(ms));
      const issues = flags.get(ms);
      const row = node(list,'div','',{className:issues?'pair warn':'pair'});
      row.dataset.time = ms;
      const mark = node(row,'div','',{className:'mark'});
      const time = timed ? (pair[0]||pair[1]).raw.slice(1,-1) : String(ms+1);
      const b = btn(mark,time,()=>jump(ms, timed, pair));
      b.title = '定位编辑区 · ' + pair.map((r,i) => r ? labels[i]+'第 '+r.line+' 行':'').filter(Boolean).join(' / ');
      if (pair[0] && pair[1] && pair[0].raw !== pair[1].raw) mark.append('\n'+pair[1].raw.slice(1,-1));
      const boxes = pair.map((r,i) => {
        const el = node(row,'textarea','',{rows:1, spellcheck:false, readOnly:!editable || !enabled[i]});
        el.value = changes[i].get(ms) ?? r?.text ?? '';
        el.placeholder = r && !r.text && timed ? '空时间轴' : '—';
        el.setAttribute('aria-label',time+' '+labels[i]);
        el.dataset.side = i;
        el.classList.toggle('changed',changes[i].has(ms));
        el.oninput = () => {
          el.value = el.value.replace(/[\r\n]+/g,' ');
          if (el.value === (r?.text ?? '')) changes[i].delete(ms);
          else changes[i].set(ms,el.value);
          el.classList.toggle('changed',changes[i].has(ms));
          fit(el);
          indicate();
        };
        inputs.push(el);
        return el;
      });
      const swap = btn(row,'⇄',()=>{
        [boxes[0].value,boxes[1].value]=[boxes[1].value,boxes[0].value];
        boxes.forEach(el=>el.oninput());
      },'swap');
      swap.disabled = boxes.some(el=>el.readOnly);
      swap.title = '交换本行原文与译文';
      swap.setAttribute('aria-label',swap.title+' '+time);
      boxes[1].before(swap);
      const status=node(row,'span',issues?[...issues.keys()].join(' · '):both?(timed?'已对齐':'已配对'):'单栏',{
        className:'stateLabel',title:issues?[...issues.values()].join('\n'):'',hidden:!issues
      });
      if (issues) {
        status.tabIndex=0;
        status.setAttribute('aria-label',status.title);
        const explain=()=>{
          hint.querySelector('.note')?.remove();
          node(hint,'div',time+' · '+[...issues.values()].join(' '),{className:'note'});
        };
        status.onclick=explain;
        status.onfocus=explain;
      }
    }
    inputs.forEach(fit);
  }
  display();
  indicate();
}
