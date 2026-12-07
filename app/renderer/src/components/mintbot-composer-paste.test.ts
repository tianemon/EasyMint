// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { MintBotWindow } from "./MintBot";
import { uiI18n } from "../lib/i18n";

it("pastes screenshots into the draft, previews and removes them, and sends an image without typed text", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await uiI18n.changeLanguage("zh-CN");
  const old = window.electronAPI;
  const source = new File([Uint8Array.of(1,2,3)],"截图.png",{type:"image/png"});
  const image = {id:"draft-1",name:source.name,fingerprint:"first",isImage:true};
  const addAttachments = vi.fn(async (_uploads: {name:string;data:ArrayBuffer}[]) => [image]);
  const removeAttachment = vi.fn(async () => {});
  const send = vi.fn(async () => "accepted");
  const dataUrl = "data:image/png;base64,AQID";
  const attachmentImage = vi.fn(async () => dataUrl);
  Object.assign(window,{electronAPI:{platform:"darwin",mintBot:{
    availability:async()=>({enabled:true,generation:"initial",revision:0,link:{state:"connected",mode:"local"}}),
    view:async()=>({profile:{name:"MiBo",style:"maid"},generation:"initial",sequence:0,messages:[],target:null,
      busy:false,hasOlder:false,replyCount:0,draftAttachments:[]}),
    onChange:()=>()=>{},activity:async()=>{},addAttachments,attachmentImage,removeAttachment,send,
  }}});
  const host=document.createElement("div");document.body.append(host);
  const root=createRoot(host);
  try {
    await act(async()=>root.render(createElement(MintBotWindow)));
    const field=host.querySelector("textarea")!;
    function paste(files:File[]) {
      const event=new Event("paste",{bubbles:true,cancelable:true});
      Object.defineProperty(event,"clipboardData",{value:{files,items:files.map(file=>({type:file.type,kind:"file",getAsFile:()=>file}))}});
      field.dispatchEvent(event);
      return event;
    }
    expect(paste([]).defaultPrevented).toBe(false);
    expect(addAttachments).not.toHaveBeenCalled();
    await act(async()=>{expect(paste([source]).defaultPrevented).toBe(true);});
    expect(addAttachments).toHaveBeenCalledOnce();
    const [upload] = addAttachments.mock.calls[0]![0];
    expect(upload?.name).toBe(source.name);
    expect(Array.from(new Uint8Array(upload!.data))).toEqual([1,2,3]);
    const img=host.querySelector<HTMLImageElement>('img[alt="截图.png"]')!;
    expect(img?.src).toBe(dataUrl);
    await act(async()=>img.click());
    expect(host.querySelector('[role="dialog"] img')?.getAttribute("src")).toBe(dataUrl);
    await act(async()=>window.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape"})));
    await act(async()=>host.querySelector<HTMLButtonElement>('button[aria-label="移除附件 截图.png"]')!.click());
    expect(removeAttachment).toHaveBeenCalledWith(image.id);
    expect(host.querySelector('img[alt="截图.png"]')).toBeNull();
    // A file drop from Finder/Explorer takes the same draft and send route.
    await act(async()=>{
      const drop=new Event("drop",{bubbles:true,cancelable:true});
      Object.defineProperty(drop,"dataTransfer",{value:{files:[source],types:["Files"]}});
      field.dispatchEvent(drop);
      expect(drop.defaultPrevented).toBe(true);
    });
    const sendButton=host.querySelector<HTMLButtonElement>(".send-btn")!;
    expect(sendButton.disabled).toBe(false);
    await act(async()=>{sendButton.click();await vi.waitFor(()=>expect(send).toHaveBeenCalledOnce());});
    expect(send.mock.calls[0]).toMatchObject({0:"",3:[image.id]});
  } finally {
    await act(async()=>root.unmount());host.remove();
    Object.assign(window,{electronAPI:old});vi.unstubAllGlobals();
  }
});
