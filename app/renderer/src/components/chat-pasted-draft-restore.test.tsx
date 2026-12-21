// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { PASTED_TEXT_NOTE } from "@shared/pasted-text";

let inputProps: any;
vi.mock("./ChatInput", () => ({ ChatInput: (props: unknown) => { inputProps = props; return null; }, AttachPreview: () => null }));
vi.mock("../lib/diff-highlight", () => ({ inferLang: () => "text", tokenizeLines: () => [] }));
vi.mock("@tanstack/react-virtual", () => ({ useVirtualizer: () => ({
  getVirtualItems: () => [], getTotalSize: () => 0, scrollToIndex: () => {}, resizeItem: () => {}, measure: () => {}, measureElement: () => {},
}) }));

it.each(["composer","checklist","unknown","picker"])("preserves the project draft until its own send: %s", async (source) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({matches:true,addEventListener(){},removeEventListener(){}}));
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  const storage = new Map<string,string>();
  vi.stubGlobal("localStorage", { getItem:(key:string)=>storage.get(key) ?? null, setItem:(key:string,value:string)=>storage.set(key,value), removeItem:(key:string)=>storage.delete(key) });
  const id = "11111111-1111-4111-8111-111111111111";
  const file = {id,name:"pasted.txt",path:`/tmp/pasted-text-${id}.txt`,size:6000};
  let saved = [file];
  let finishRead!: (files: typeof saved) => void;
  let firstRead = true;
  const readPasted = vi.fn(() => {
    if (!firstRead) return Promise.resolve([...saved]);
    firstRead = false;
    return new Promise<typeof saved>(resolve => { finishRead = resolve; });
  });
  const removePasted = vi.fn(async (_key:string, ids:string[]) => { saved = saved.filter(item => !ids.includes(item.id)); });
  const publishPasted=vi.fn(async()=>{});
  const saveUpload=vi.fn(async()=>({path:"/uploads/published-example.md",dataUrl:""}));
  const noopSubscription = () => () => {};
  const defaults = new Proxy({}, {get:(_target,key:string)=>key.startsWith("on") ? noopSubscription : async()=>undefined});
  const sendMessage = vi.fn(async (_project:string,_message:string) => ({sessionId:"paste-session",chatId:"run"}));
  let checklistChanged:(sid:string)=>void=()=>{};
  let checklist={items:[{id:"i",text:"build",checked:false}]};
  const agent = new Proxy({ sendMessage, onStream:noopSubscription, getBufferedStream:async()=>[], getDelegations:async()=>[],
    readChatQueue:async()=>[], busyState:async()=>({busy:false,running:false,compacting:false,pendingAsks:[]}),
    contextImageStats:async()=>({ok:true,candidates:[],encodedBytes:0}), getThinkingLevels:async()=>({levels:[]}),
    getModelThinkingSupport:async()=>false },
  {get:(target,key:string)=>key in target ? target[key as keyof typeof target] : (defaults as Record<string,unknown>)[key]});
  Object.defineProperty(window,"electronAPI",{configurable:true,value:{platform:"darwin",agent,
    pin:{get:async()=>source!=="composer"?[{id:"confirm",title:"Check",content:"",x:20,y:20,createdAt:1,checklist}]:[],onChanged:(cb:typeof checklistChanged)=>{checklistChanged=cb;return ()=>{};},check:async()=>{checklist={items:[{id:"i",text:"build",checked:true}]};checklistChanged("paste-session");return {changed:true,checklist};},set:async()=>{}},composerDrafts:{readPasted,removePasted,publishPasted},
    settings:{get:async()=>({}),set:async()=>{}},sessionCache:{read:async()=>null,write:async()=>{}},conv:{messages:async()=>[]},
    conversation:{getModes:async()=>[],get:async()=>({main:{},modes:[]}),onChanged:noopSubscription},memory:{sessionMode:async()=>"off"},
    project:defaults,file:{saveUpload},shell:defaults,assets:defaults,voice:defaults}});
  const { ChatPanel } = await import("./ChatPanel");
  const host = document.createElement("div"); document.body.append(host); let root = createRoot(host);
  try {
    await act(async()=>root.render(createElement(ChatPanel,{projectPath:"/project",sessionId:"paste-session",tabId:"tab"})));
    expect(inputProps.pastedDraftStatus).toBe("loading");
    await act(async()=>finishRead([...saved]));
    expect(inputProps.pastedDraftStatus).toBeUndefined();
    expect(inputProps.attaches).toMatchObject([{name:file.name,path:file.path,kind:"doc"}]);
    await act(async()=>root.unmount());
    root = createRoot(host);
    await act(async()=>root.render(createElement(ChatPanel,{projectPath:"/project",sessionId:"paste-session",tabId:"tab"})));
    expect(inputProps.attaches).toMatchObject([{name:file.name,path:file.path,kind:"doc"}]);
    if(source==="picker"){
      const {File:NativeFile}=await import("node:buffer");
      const doc=new NativeFile(["contents"],"example.md");
      await act(async()=>{inputProps.onDocChange({target:{files:[doc],value:""}});});
      expect(inputProps.attaches.at(-1)).toMatchObject({kind:"doc",name:"example.md",path:expect.stringMatching(/^pending-upload:/)});
      expect(saveUpload).not.toHaveBeenCalled();
      await act(async()=>{await inputProps.onSend("read");});
      expect(saveUpload).toHaveBeenCalledOnce();
      expect(sendMessage.mock.calls[0]?.[1]).toContain("/uploads/published-example.md");
      expect(sendMessage.mock.calls[0]?.[1]).not.toContain("pending-upload:");
      return;
    }
    if(source!=="composer"){
      if(source==="unknown")sendMessage.mockRejectedValueOnce(new Error("IPC disconnected after submission"));
      const button=host.querySelector<HTMLButtonElement>("[data-pin-checklist] button[role=checkbox]")!;
      expect(button).toBeTruthy();
      await act(async()=>{button.click();button.click();});
      expect(sendMessage).toHaveBeenCalledExactlyOnceWith("/project",expect.stringMatching(/\n✓ build$/),expect.objectContaining({sessionId:"paste-session",images:undefined}));
      expect(host.querySelector("[data-pin-checklist] button:not([role=checkbox])")).toBeNull();
      expect(inputProps.attaches).toMatchObject([{name:file.name,path:file.path}]);
      expect(removePasted).not.toHaveBeenCalled();
      if(source==="unknown")expect(host.querySelector("[data-pin-checklist]")?.textContent).toMatch(/回执|receipt/i);
      return;
    }
    const secondId = "22222222-2222-4222-8222-222222222222";
    const second = {name:"second.txt",path:`/tmp/pasted-text-${secondId}.txt`,kind:"doc"};
    // A save callback and Enter can occur before React has rendered new props.
    await act(async()=>{
      inputProps.setAttaches((current:any[]) => [...current,second]);
      await inputProps.onSend("请处理");
    });
    expect(sendMessage).toHaveBeenCalledOnce();
    expect(publishPasted).toHaveBeenCalledWith("session:paste-session",[id,secondId]);
    expect(publishPasted.mock.invocationCallOrder[0]!).toBeLessThan(sendMessage.mock.invocationCallOrder[0]!);
    expect(sendMessage.mock.calls[0]![1]).toContain(PASTED_TEXT_NOTE);
    expect(sendMessage.mock.calls[0]![1]).toContain(second.path);
    expect(removePasted).toHaveBeenCalledWith("session:paste-session",[id,secondId]);
    expect(saved).toEqual([]);
  } finally { await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();inputProps=undefined; }
});
