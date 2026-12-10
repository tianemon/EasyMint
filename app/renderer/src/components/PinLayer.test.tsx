// @vitest-environment happy-dom
import {act} from "react";
import {createRoot} from "react-dom/client";
import {it,vi,expect} from "vitest";
import {PinLayer} from "./PinLayer";
import {uiText} from "../lib/i18n";

it("opens only the recorded source in the project's message index, including virtualized originals",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const prev=window.electronAPI;
  const pins=["offscreen","removed",undefined].map((sourceEntryId,i)=>({id:"pin"+i,sourceEntryId,content:"same text",title:"same title",createdAt:1,x:30,y:30}));
  Object.assign(window,{electronAPI:{pin:{get:async()=>pins,set:async()=>{}}}});
  const container=document.createElement("div");document.body.append(container);
  const root=createRoot(container),jump=vi.fn(),missing=vi.fn();
  try{
    await act(async()=>root.render(<PinLayer sessionId="project-test" messages={[{id:73,entryId:"offscreen"},{id:1,entryId:"another"}]} onJump={jump} onMissing={missing}/>));
    const find=(id:string)=>container.querySelector<HTMLButtonElement>('[data-pin-id="'+id+'"] [title="'+uiText("mibo.pinOriginal")+'"]');
    const card=container.querySelector('[data-pin-id="pin0"]')!;
    expect(card.querySelector("[data-pin-controls]")?.textContent).toBe("");
    expect(card.textContent).toContain("same text");
    expect(card.textContent).not.toContain("same title");
    await act(async()=>find("pin0")!.click());
    expect(jump).toHaveBeenCalledExactlyOnceWith(73);
    await act(async()=>find("pin1")!.click());
    expect(missing).toHaveBeenCalledTimes(1);
    expect(find("pin2")).toBeNull();
    expect(jump).toHaveBeenCalledTimes(1);
  }finally{await act(async()=>root.unmount());container.remove();Object.assign(window,{electronAPI:prev});vi.unstubAllGlobals();}
});

it.each(["owned","concurrent","remote","stale","legacy","rejected"])("final checklist action respects the host receipt: %s",async(mode)=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const prev=window.electronAPI,session="check-"+mode;
  let items=[{id:"a",text:"one",checked:false},{id:"b",text:"two",checked:false}];
  let notify:(sid:string)=>void=()=>{};
  const rows=()=>[{id:"list",content:"",title:"confirm",x:10,y:10,createdAt:0,checklist:{items}}];
  const confirm=vi.fn(async(_sid:string,_pin:string,id:string,checked:boolean)=>{
    if(mode==="rejected"&&id==="b")throw new Error("not saved");
    if(mode==="concurrent")items=items.map(i=>i.id==="a"?{...i,checked:true}:i);
    items=items.map(i=>i.id===id?{...i,checked}:i);
    const receipt={changed:mode!=="remote"||id!=="b",checklist:{items}};
    // Later snapshot is a different, superseding checklist, not the complete one the user saw.
    if(mode==="stale"&&id==="b")items=items.map(i=>i.id==="a"?{...i,checked:false}:i);
    notify(session);return mode==="legacy"?undefined:receipt;
  });
  Object.assign(window,{electronAPI:{pin:{get:async()=>rows(),onChanged:(cb:typeof notify)=>{notify=cb;return ()=>{};},check:confirm,set:async()=>{}}}});
  const host=document.body.appendChild(document.createElement("div")),send=vi.fn(async()=>true);
  let root=createRoot(host);
  const panel=<PinLayer sessionId={session} messages={[]} onMissing={()=>{}} onJump={()=>{}} sendResult={send}/>;
  const checks=()=>host.querySelectorAll<HTMLButtonElement>('[role="checkbox"]');
  const manual=()=>host.querySelector<HTMLButtonElement>("[data-pin-checklist] button:not([role=checkbox])");
  try{
    await act(async()=>root.render(panel));
    if(mode!=="concurrent")await act(async()=>checks()[0]!.click());
    expect(send).not.toHaveBeenCalled();
    await act(async()=>{checks()[1]!.click();checks()[1]!.click();});
    expect(confirm).toHaveBeenCalledTimes(mode==="concurrent"?1:2);
    if(mode==="owned"||mode==="concurrent")expect(send).toHaveBeenCalledExactlyOnceWith("list",expect.stringMatching(/\n✓ one\n✓ two$/),expect.objectContaining({requestId:expect.any(String)}));
    else expect(send).not.toHaveBeenCalled();
    if(mode==="legacy"){
      expect(manual()).toBeTruthy();await act(async()=>manual()!.click());
      expect(send).toHaveBeenCalledTimes(1);
    }else expect(manual()).toBeNull();
    const calls=send.mock.calls.length;
    // Undo and re-check by another window/model are view updates, not a new user click here.
    for(const checked of [false,true]){
      items=items.map(i=>i.id==="b"?{...i,checked}:i);
      await act(async()=>notify(session));
      expect(send).toHaveBeenCalledTimes(calls);
    }
    await act(async()=>root.unmount());items=items.map(i=>({...i,checked:true}));
    root=createRoot(host);await act(async()=>root.render(panel));
    expect(send).toHaveBeenCalledTimes(calls);
  }finally{await act(async()=>root.unmount());host.remove();Object.assign(window,{electronAPI:prev});vi.unstubAllGlobals();}
});
