import {useLayoutEffect,useRef,useState} from "react";
import type {MintBotChatMessage,MintBotPinnedChecklist} from "@shared/mintbot";
import {uiText} from "../lib/i18n";
import {createPinViewport,type Pin} from "../stores/pin-store";
import {SharedPinLayer} from "./PinLayer";

import type {ChecklistDispatch} from "./PinChecklist";

interface Props {
  scope:string;
  sendResult?:(id:string,text:string,dispatch:ChecklistDispatch)=>Promise<boolean>;
  pins:MintBotChatMessage[];
  remove:(ref:string)=>void;
  checklists:MintBotPinnedChecklist[];
  removeChecklist:(id:string)=>void;
  check:(id:string,item:string,checked:boolean)=>unknown;
  jump:(ref:string)=>void;
}

type Layout=Pick<Pin,"x"|"y"|"width"|"height"|"edge"|"minimized"|"colorIdx"|"z">;
const layoutOf=({x,y,width,height,edge,minimized,colorIdx,z}:Layout):Layout=>({x,y,width,height,edge,minimized,colorIdx,z});
const storageKey=(scope:string)=>"mibo:pin-layout:"+scope;

function readLayout(scope:string):Record<string,Layout> {
  try{return JSON.parse(localStorage.getItem(storageKey(scope))||"{}")||{};}catch{return {};}
}

/** Host owns pinned content and checks. Only geometry is local to this host/chat. */
export function MiBoChatPins(props:Props){
  const {scope,pins,checklists,jump}=props;
  const live=useRef(props);
  useLayoutEffect(()=>{live.current=props;});
  const [viewport]=useState(()=>createPinViewport({
    remove:(_,id)=>id.startsWith("reply:")?live.current.remove(id.slice(6)):live.current.removeChecklist(id.slice(5)),
    save:(key,rows)=>{
      try{localStorage.setItem(storageKey(key),JSON.stringify(Object.fromEntries(rows.map(p=>[p.id,layoutOf(p)]))));}catch{/* Layout is optional. */}
    },
  }));
  useLayoutEffect(()=>{
    const persisted=readLayout(scope);
    const current=new Map((viewport.getState().pinsBySession[scope]||[]).map(p=>[p.id,layoutOf(p)]));
    function position(id:string,pinEdge?:Pin["edge"]):Layout {
      const saved=current.get(id)??persisted[id];
      return saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)
        ? layoutOf(saved) : {x:-1,y:-1,...(pinEdge?{edge:pinEdge,minimized:true}:{})};
    }
    const rows:Pin[]=[
      ...pins.map(p=>{
        const id="reply:"+p.ref;
        return {id,sourceEntryId:p.ref,createdAt:p.timestamp,title:p.text.split("\n").find(l=>l.trim())?.slice(0,60)||uiText("ui.pin-store.note"),content:p.text,...position(id,p.pinEdge)};
      }),
      ...checklists.map(p=>{
        const id="list:"+p.id;
        return {id,sourceEntryId:p.ref,createdAt:0,title:uiText("pin.checklist.label"),content:"",checklist:p,...position(id,p.pinEdge)};
      }),
    ];
    viewport.getState().loadPins(scope,rows);
  },[viewport,scope,pins,checklists]);
  return <SharedPinLayer sessionId={scope} store={viewport} jump={jump} sendResult={props.sendResult}
    check={(_,id,item,checked)=>live.current.check(id.slice(5),item,checked)}/>;
}
