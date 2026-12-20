import React,{useEffect,useRef,useState} from 'react';
import {TurnFileChangesCard} from './app/renderer/src/components/TurnFileChanges';
import {DeepSeekBalanceSection} from './app/renderer/src/components/DeepSeekBalanceSection';
import {CodexQuotaSection} from './app/renderer/src/components/CodexQuotaSection';
import {TextBlockView} from './app/renderer/src/components/ChatBlocks';
import type {TurnFileChangeSummary} from './app/shared/turn-file-changes';
import type {ChatQueueAction,ChatQueueItem} from './app/shared/chat-message-queue';
import {Composer} from './workspace';
import {scheduledResult,turnChanges,sessionId} from './data';

export function Changes({root}:{root:string}) {
 const [record,setRecord]=useState<TurnFileChangeSummary>(turnChanges);
 useEffect(()=>{
  let current=true;
  const refresh=()=>void window.electronAPI.turnFileChanges.list(root,sessionId).then(([next])=>{if(current&&next)setRecord(next);});
  const off=window.electronAPI.turnFileChanges.onChange(refresh);
  refresh();
  return ()=>{current=false;off();};
 },[root]);
 return <TurnFileChangesCard root={root} sessionId={sessionId} record={record} busy={false}/>;
}

const initialQueue:ChatQueueItem[]=[
 {id:'queue-original',text:'发版清单里再加一项：检查更新链接。',filenames:[]},
];
export function QueueComposer({root,onMessage}:{root:string;onMessage:(text:string,reply:string)=>void}){
 const [queue,setQueue]=useState(initialQueue),[busy,setBusy]=useState(true);
 const composerRef=useRef<HTMLDivElement>(null);
 function finish(reply:string){
  setBusy(false);
  setQueue([]);
  onMessage('',reply+(queue.length?'\n\n随后从队列继续：'+queue.map(item=>item.text).join('；'):''));
 }
 async function act(id:string,action:ChatQueueAction){
  const item=queue.find(x=>x.id===id);
  if(!item)return;
  setQueue(items=>items.filter(x=>x.id!==id));
  if(action==='edit')return {text:item.text,attaches:[]};
  if(action==='guide')onMessage(item.text,'已把这条补充交给正在工作的 Agent。');
 }
 return <>
  <div className="demo-queue-status" role="status">
   <span><i data-busy={busy}/>{busy?'正在核对发布清单':'本轮核对已结束'}</span>
   <div>
    {busy&&<button type="button" className="settings-action" title="等同于 ⌘ + Enter" onClick={()=>{
     const area=composerRef.current?.querySelector('textarea');
     area?.focus({preventScroll:true});
     area?.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',metaKey:true,bubbles:true,cancelable:true}));
    }}>加入队列</button>}
    <button type="button" className="settings-action" onClick={()=>busy?finish('发布清单已核对。'):setBusy(true)}>
     {busy?'模拟当前任务完成':'开始一轮模拟任务'}</button>
   </div>
  </div>
  <div ref={composerRef}><Composer root={root} draftKey="queue" busy={busy} queueItems={queue} onQueueAction={act}
   onStop={()=>finish('当前核对已停止。')}
   onSend={(text,options)=>{
    if(busy&&options?.queueWhenBusy){
     setQueue(items=>[...items,{id:crypto.randomUUID(),text,filenames:[]}]);return true;
    }
    onMessage(text,busy?'已收到这条补充，继续核对发布清单。':'已收到，正在核对发布清单。');
    if(!busy)setBusy(true);
    return true;
   }}/></div>
 </>;
}

export function Snapshot({kind}:{kind:'schedule'|'quota'|'input'}){
 const titles={schedule:'定时任务与关注',quota:'额度用量',input:'语音输入与提示词优化'};
 return <main className="demo-web-settings demo-showcase">
  <header className="demo-sample-header"><strong>{titles[kind]}</strong><span>示例数据</span></header>
  <div className="demo-showcase-content">
  {kind==='schedule'?<>
   <section className="demo-snapshot-card">
    <h2>定时任务</h2>
    <article className="demo-snapshot-item"><strong>检查发布清单</strong><span className="demo-snapshot-chip">已启用</span>
     <p>每日 20:00（北京时间） · 星舟项目 · 继续原会话「发布准备」</p></article>
    <h3>最近一次执行</h3>
    <article className="demo-snapshot-item"><strong>12 月 8 日 20:00</strong><span className="demo-snapshot-chip">已完成</span><p>{scheduledResult}</p></article>
   </section>
   <section className="demo-snapshot-card">
    <h2>MiBo 关注回报</h2>
    <article className="demo-snapshot-item"><strong>关注 Windows 构建结果</strong><span className="demo-snapshot-chip">有进展</span>
     <p>安装包已生成，Windows 构建通过。回报已发回 MiBo 聊天。</p></article>
   </section>
  </>:kind==='quota'?<div className="demo-showcase-grid">
   <section className="demo-snapshot-card"><h2>DeepSeek · API 余额</h2><DeepSeekBalanceSection providerId="deepseek"/></section>
   <section className="demo-snapshot-card"><h2>Codex · 套餐剩余额度</h2><div className="demo-readonly-quota"><CodexQuotaSection active providerId="openai-codex"/></div></section>
  </div>:<>
   <section className="demo-snapshot-card">
    <h2>语音输入</h2>
    <div className="demo-input-preview">
     <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M6 10v1a6 6 0 0 0 12 0v-1M12 17v4m-3 0h6"/></svg>
     <svg viewBox="0 0 68 24" aria-hidden="true"><path d="M0 12h8q2 0 4-2t4 4 4-7 4 11 4-9 4 7 4-10 4 13 4-9 4 5 4-6 4 4 4-1h8"/></svg>
     <span>录音状态</span>
    </div>
    <article className="demo-snapshot-item"><strong>转写到输入框</strong><p>整理本次发布的素材。</p></article>
   </section>
   <section className="demo-snapshot-card">
    <h2>提示词优化</h2>
    <div className="demo-showcase-grid">
     <article className="demo-snapshot-item"><strong>原始输入</strong><p>整理本次发布的素材。</p></article>
     <article className="demo-snapshot-item"><strong>优化后的草稿</strong><TextBlockView block={{kind:'text',text:'按安装包、截图和发布文案分类，列出已有文件及路径。缺失项单独标注，不移动原文件。'}}/></article>
    </div>
   </section>
  </>}
  </div>
 </main>;
}
