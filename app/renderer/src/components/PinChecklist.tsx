import {useEffect,useRef,useState} from "react";
import type {PinChecklist as Checklist} from "@shared/pin-checklist";
import {plainMarkdownPreview} from "../lib/markdown-preview";
import {uiText} from "../lib/i18n";
import {Checkbox} from "./ui/Checkbox";

export type ChecklistDeliveryResult=boolean|"unknown";
export type ChecklistDispatch={requestId:string;accepted:()=>void};
type Stamp="armed"|"manual"|"pending"|"sent"|"failed"|"unknown";
const fingerprint=(items:Checklist["items"])=>JSON.stringify(items.map(i=>[i.id,i.text,i.checked]));
// Completing an observed or restored checklist must never manufacture a user turn.
// Only the accepted write that completed the checklist arms automatic delivery.
export function useChecklistDelivery(checklist:Checklist|undefined,onSend?: (text:string,dispatch:ChecklistDispatch)=>Promise<ChecklistDeliveryResult>){
  type Intent={requestId:string;before:string;after:string;text:string;state:Stamp};
  const intent=useRef<Intent|undefined>(undefined);
  const [,render]=useState(0);
  const version=checklist?fingerprint(checklist.items):"";
  const send=useRef(onSend);
  send.current=onSend;
  function refresh(){render(v=>v+1);}
  function confirmed(before:Checklist,itemId:string,checked:boolean,receipt:unknown){
    const item=before.items.find(i=>i.id===itemId);
    if(!item||item.checked||!checked)return;
    let after:Checklist["items"];
    const manual=receipt===true||receipt===undefined;
    if(manual){
      if(before.items.some(i=>i.id!==itemId&&!i.checked))return;
      after=before.items.map(i=>({...i,checked:true}));
    }else{
      const fact=receipt as {changed?:boolean;checklist?:Checklist}|null;
      if(!fact?.changed||!fact.checklist?.items.some(i=>i.id===itemId)||!fact.checklist.items.every(i=>i.checked))return;
      // The host serializes writes. The final writer may not have seen the other device's tick yet.
      after=fact.checklist.items;
    }
    intent.current={requestId:crypto.randomUUID(),before:fingerprint(before.items),after:fingerprint(after),
      text:[uiText("pin.checklist.resultIntro"),...after.map(i=>"✓ "+i.text)].join("\n"),state:manual?"manual":"armed"};
    refresh();
  }
  async function submit(){
    const entry=intent.current;
    if(!entry||entry.after!==version||!["armed","failed","manual"].includes(entry.state))return;
    entry.state="pending";refresh();
    const dispatch={requestId:entry.requestId,accepted:()=>{
      if(intent.current===entry && entry.state!=="sent"){entry.state="sent";refresh();}
    }};
    let result:ChecklistDeliveryResult=false;
    try{result=await send.current?.(entry.text,dispatch)??false;}catch{/* a timed-out request can still be accepted later */}
    if(entry.state==="pending")entry.state=result==="unknown"?"unknown":result?"sent":"failed";
    if(intent.current===entry)refresh();
  }
  useEffect(()=>{
    const entry=intent.current;
    if(!entry)return;
    if(entry.after===version){
      if(entry.state==="armed")void submit();
    }else if(entry.before!==version || !["manual","armed"].includes(entry.state)){
      intent.current=undefined;refresh();
    }
  });
  return {state:intent.current?.after===version?intent.current.state:undefined,submit,confirmed,enabled:!!onSend};
}
export function PinChecklist({checklist,onCheck,readOnly=false,delivery}: {
  checklist:Checklist;
  delivery?:ReturnType<typeof useChecklistDelivery>;
  onCheck:(itemId:string,checked:boolean)=>void;
  readOnly?:boolean;
}) {
  const complete=checklist.items.length>0&&checklist.items.every(item=>item.checked);
  const state=delivery?.state;
  return <div className="min-w-0 text-xs" data-pin-checklist="">
    <span className="text-text-secondary font-medium">{uiText("pin.checklist.label")}</span>
    <ul className="mt-1.5 flex flex-col gap-2">
      {checklist.items.map(item=>{const label=plainMarkdownPreview(item.text)||item.text;return <li key={item.id} className="flex items-start gap-2">
        <Checkbox className="mt-0.5" checked={item.checked} onChange={checked=>onCheck(item.id,checked)} disabled={readOnly} ariaLabel={label}/>
        <span className={item.checked?"break-words min-w-0 text-text-secondary":"break-words min-w-0 text-text-primary"}>{label}</span>
      </li>;})}
    </ul>
    {complete&&<div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs">
      <span className="text-text-secondary" role="status">{uiText("pin.checklist.complete")}</span>
      {(state==="failed"||state==="manual")&&<button type="button" disabled={!delivery?.enabled||readOnly} onClick={()=>void delivery?.submit()}
        className="rounded px-2 py-1 bg-surface-alt text-text-primary hover:bg-surface-hover disabled:opacity-60">
        {uiText(state==="failed"?"ui.ChatPanel.retry":"pin.checklist.send")}</button>}
      {state==="sent"&&<span className="text-text-secondary">{uiText("pin.checklist.sent")}</span>}
      {state==="unknown"&&<span role="status">{uiText("pin.checklist.receiptUnknown")}</span>}
      {state==="failed"&&<span role="alert">{uiText("pin.checklist.sendFailed")}</span>}
    </div>}
  </div>;
}
