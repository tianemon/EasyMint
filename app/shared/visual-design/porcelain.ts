import type { VisualSpec } from './spec';
import { sceneIcon } from './scene-icons';

export function renderPorcelain(spec: VisualSpec): string {
  const en = spec.selection.locale === 'en';
  const title = en ? 'New task' : '新建待办';
  const placeholder = en ? 'What needs doing?' : '写下待办事项…';
  const button = (action:string, icon:string, label:string) =>
    `<button type="button" data-pc="${action}" aria-label="${label}">${sceneIcon(icon)}</button>`;
  return `<div class="sc-page pc" data-sc-scene="porcelain-calendar" data-style="porcelain" data-effect="${spec.selection.effect}">
    <section class="pc-shell">
      <header><h1>${sceneIcon('calendar')}<span>${title}</span></h1>${button('close','close',en?'Close':'关闭')}</header>
      <form>
        <div class="pc-edit">
          <div class="pc-tabs" role="group" aria-label="${en?'View':'日历视图'}">
            <i></i>${(en?['Month','Week','Day']:['月','星期','日']).map(t=>`<button type="button">${t}</button>`).join('')}
          </div>
          <div class="pc-row">${button('prev','chevron',en?'Previous':'上一页')}<strong aria-live="polite"></strong>${button('next','chevron',en?'Next':'下一页')}</div>
          <div class="pc-calendar"><i></i><div class="pc-grid"></div><div class="pc-day" hidden></div></div>
          <input aria-label="${placeholder}" placeholder="${placeholder}" autocomplete="off" maxlength="120">
        </div>
        <div class="pc-result" role="status" hidden><b></b><p></p></div>
        <button type="submit">${sceneIcon('check')}<span>${en?'Confirm':'确认'}</span></button>
      </form>
    </section>
    <button class="pc-reopen" type="button" hidden>${sceneIcon('calendar')}${title}</button>
  </div>`;
}

// Also serialized into standalone project exports. Keep all runtime state local.
export function mountPorcelain(root: HTMLElement, en: boolean): () => void {
  const get = <T extends HTMLElement = HTMLElement>(selector:string) => root.querySelector<T>(selector)!;
  const shell = get('.pc-shell'), reopen = get('.pc-reopen'), grid = get('.pc-grid');
  const calendar = get('.pc-calendar'), bead = get('.pc-calendar i'), day = get('.pc-day');
  const input = get<HTMLInputElement>('input'), result = get('.pc-result');
  const tabs = Array.from(root.querySelectorAll<HTMLButtonElement>('.pc-tabs button'));
  const life = new AbortController(), options = {signal: life.signal};
  const locale = en ? 'en-US' : 'zh-CN';
  const format = (d:Date, config:Intl.DateTimeFormatOptions) => d.toLocaleDateString(locale,config);
  const plus = (d:Date,n:number) => new Date(d.getFullYear(),d.getMonth(),d.getDate()+n,12);
  const monday = (d:Date) => plus(d,-((d.getDay()+6)%7));
  let date = new Date(), mode = 0;
  let ac: AudioContext | undefined;
  const cache: Partial<Record<'date'|'switch',AudioBuffer>> = {};
  function chime(view=false) {
    try {
      ac ??= new AudioContext();
      if(ac.state==='suspended') void ac.resume().catch(()=>{});
      const id=view?'switch':'date';
      let buffer=cache[id];
      if(!buffer){
        const rate=ac.sampleRate, hz=view?1600:2200, duration=view?0.098:0.071, decay=view?0.0185:0.012;
        buffer=ac.createBuffer(1,Math.ceil(duration*rate),rate);
        const samples=buffer.getChannelData(0);
        for(let i=0;i<samples.length;i++){
          const time=i/rate;
          let value=0;
          for(const offset of [0,0.010]){
            const t=time-offset;
            if(t<=0) continue;
            const phase=2*Math.PI*t*hz;
            const core=Math.sin(phase)*Math.exp(-t/decay)*(1-Math.exp(-t/0.00027));
            const tip=Math.sin(phase*2)*0.24*Math.exp(-t/0.0025);
            const shine=Math.sin(phase*3)*0.105*Math.exp(-t/0.00155);
            value+=(core+(tip+shine)*(1-Math.exp(-t/0.00012)))*(offset===0?1:0.96);
          }
          const fade=Math.min(1,(duration-time)/0.008);
          samples[i]=0.19*value*fade*fade*(3-2*fade);
        }
        cache[id]=buffer;
      }
      const source=ac.createBufferSource();
      source.buffer=buffer;
      source.connect(ac.destination);
      source.start();
    } catch { /* Audio may be unavailable in embedded previews. */ }
  }
  function paint(restoreFocus=false){
    const y=date.getFullYear(), m=date.getMonth(), first=new Date(y,m,1,12);
    const anchor=monday(mode===0?first:date);
    const rows=mode===2?0:mode===1?1:Math.ceil(((first.getDay()+6)%7+new Date(y,m+1,0).getDate())/7);
    const brief = (d:Date)=>format(d,{month:'short',day:'numeric'});
    get('.pc-row strong').textContent=mode===1?brief(anchor)+' – '+brief(plus(anchor,6)):format(date,{year:'numeric',month:'long'});
    tabs.forEach((tab,i)=>tab.setAttribute('aria-pressed',String(mode===i)));
    get('.pc-tabs i').style.transform='translateX('+mode*100+'%)';
    calendar.style.height=rows?'calc(30px + '+rows+' * var(--pc-step))':'110px';
    grid.hidden=bead.hidden=mode===2;
    day.hidden=mode!==2;
    if(mode===2){
      const number=document.createElement('b');
      number.textContent=String(date.getDate());
      day.replaceChildren(number,format(date,{weekday:'long'}));
      return;
    }
    const now=new Date();
    grid.replaceChildren();
    for(const label of en?['Mo','Tu','We','Th','Fr','Sa','Su']:Array.from('一二三四五六日')){
      const span=document.createElement('span');
      span.textContent=label;
      grid.append(span);
    }
    for(let i=0;i<rows*7;i++){
      const d=plus(anchor,i), button=document.createElement('button');
      button.type='button';
      button.textContent=String(d.getDate());
      button.setAttribute('aria-label',format(d,{dateStyle:'long'}));
      button.classList.toggle('pc-other',mode===0&&d.getMonth()!==m);
      if(d.toDateString()===now.toDateString()) button.setAttribute('aria-current','date');
      const selected=d.toDateString()===date.toDateString();
      button.setAttribute('aria-pressed',String(selected));
      grid.append(button);
      if(selected){
        bead.style.left=((i%7+0.5)*100/7)+'%';
        bead.style.top='calc(30px + '+(Math.floor(i/7)+0.5)+' * var(--pc-step))';
        if(restoreFocus) button.focus({preventScroll:true});
      }
      button.onclick=()=>{date=d;chime();paint(true)};
    }
  }
  function edit(){
    result.hidden=true;
    get('.pc-edit').hidden=false;
    get('h1 span').textContent=en?'New task':'新建待办';
    get('[type=submit] span').textContent=en?'Confirm':'确认';
    input.value='';
    paint();
  }
  tabs.forEach((tab,i)=>tab.addEventListener('click',()=>{mode=i;chime(true);paint()},options));
  for(const step of [-1,1]){
    get(step<0?'[data-pc=prev]':'[data-pc=next]').addEventListener('click',()=>{
      if(mode===0){
        const y=date.getFullYear(),m=date.getMonth()+step;
        date=new Date(y,m,Math.min(date.getDate(),new Date(y,m+1,0).getDate()),12);
      }else date=plus(date,step*(mode===1?7:1));
      chime();paint();
    },options);
  }
  get('form').addEventListener('submit',event=>{
    event.preventDefault();chime();
    if(!result.hidden){edit();input.focus();return}
    get('.pc-edit').hidden=true;
    result.hidden=false;
    get('h1 span').textContent=en?'Task preview':'已创建 · 预览';
    get('.pc-result b').textContent=input.value.trim()||(en?'New task':'新待办');
    get('.pc-result p').textContent=format(date,{dateStyle:'full'});
    get('[type=submit] span').textContent=en?'Add another':'再建一条';
    get('[type=submit]').focus();
  },options);
  get('[data-pc=close]').addEventListener('click',()=>{
    chime();shell.hidden=true;reopen.hidden=false;reopen.focus();
  },options);
  reopen.addEventListener('click',()=>{
    chime();shell.hidden=false;reopen.hidden=true;
    if(!result.hidden)edit();
    tabs[mode]?.focus();
  },options);
  paint();
  return ()=>{life.abort();grid.replaceChildren();void ac?.close().catch(()=>{})};
}
