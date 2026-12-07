// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { MintBotWindow } from "./MintBot";

it("turns a large MiBo paste into a file and waits for it before sending", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const old = window.electronAPI;
  let finish!: (files: Array<{ id: string; name: string; fingerprint: string }>) => void;
  const addAttachments = vi.fn((_files: Array<{ name: string; data: ArrayBuffer; pastedText?: boolean }>) =>
    new Promise<Array<{ id: string; name: string; fingerprint: string }>>(resolve => { finish = resolve; }));
  const send = vi.fn(async () => "accepted");
  Object.assign(window, { electronAPI: { platform: "darwin", mintBot: {
    availability: async () => ({ enabled: true, generation: "initial", revision: 0, link: { state: "connected", mode: "local" } }),
    view: async () => ({ profile: { name: "MiBo", style: "maid" }, generation: "initial", sequence: 0, messages: [], target: null,
      busy: false, hasOlder: false, replyCount: 0, draftAttachments: [] }),
    onChange: () => () => {}, activity: async () => {}, addAttachments, send,
  } } });
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(MintBotWindow)));
    const field = host.querySelector("textarea")!;
    function paste(text: string) {
      const event = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", { value: { files: [], items: [], getData: () => text } });
      field.dispatchEvent(event);
      return event;
    }
    expect(paste("短文字").defaultPrevented).toBe(false);
    const text = "原始内容🙂".repeat(1_000);
    await act(async () => { expect(paste(text).defaultPrevented).toBe(true); });
    expect(addAttachments).toHaveBeenCalledOnce();
    const upload = addAttachments.mock.calls[0]![0][0]!;
    expect(upload.pastedText).toBe(true);
    expect(new TextDecoder().decode(upload.data)).toBe(text);
    expect(host.querySelector<HTMLButtonElement>(".send-btn")?.disabled).toBe(true);
    await act(async () => finish([{ id: "paste-1", name: "pasted-text.txt", fingerprint: "f" }]));
    expect(host.textContent).toContain("pasted-text.txt");
    await act(async () => { host.querySelector<HTMLButtonElement>(".send-btn")!.click(); await vi.waitFor(() => expect(send).toHaveBeenCalledOnce()); });
    expect(send.mock.calls[0]).toMatchObject({ 0: "", 3: ["paste-1"] });
  } finally {
    await act(async () => root.unmount()); host.remove(); Object.assign(window, { electronAPI: old }); vi.unstubAllGlobals();
  }
});

it("restores the entire MiBo paste if creating the attachment fails", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const old = window.electronAPI;
  Object.assign(window, { electronAPI: { platform: "darwin", mintBot: {
    availability: async () => ({ enabled: true, generation: "initial", revision: 0, link: { state: "connected", mode: "local" } }),
    view: async () => ({ profile: { name: "MiBo", style: "maid" }, generation: "initial", sequence: 0, messages: [], target: null,
      busy: false, hasOlder: false, replyCount: 0, draftAttachments: [] }),
    onChange: () => () => {}, activity: async () => {}, addAttachments: async () => { throw new Error("disk full"); },
  } } });
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(MintBotWindow)));
    const field = host.querySelector("textarea")!;
    const text = "失败时保留".repeat(5_000);
    await act(async () => {
      const event = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", { value: { files: [], items: [], getData: () => text } });
      field.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    });
    expect(field.value).toBe(text);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("disk full");
  } finally {
    await act(async () => root.unmount()); host.remove(); Object.assign(window, { electronAPI: old }); vi.unstubAllGlobals();
  }
});

it("restores a failed paste after the local MiBo instance binds", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const old = window.electronAPI;
  let reject!: (error:Error)=>void, refresh = () => {};
  const instanceId = "11111111-1111-4111-8111-111111111111";
  let link: {state:"connected";mode:"local";instanceId?:string} = {state:"connected",mode:"local"};
  const drafts = new Map<string,string>();
  Object.assign(window,{electronAPI:{platform:"darwin",composerDrafts:{
    read:async(key:string)=>drafts.get(key) ?? "",save:async(key:string,text:string)=>{drafts.set(key,text);},move:async()=>"",
  },mintBot:{
    availability:async()=>({enabled:true,generation:"initial",revision:0,link}),
    view:async()=>({profile:{name:"MiBo",style:"maid"},generation:"initial",sequence:0,messages:[],target:null,
      busy:false,hasOlder:false,replyCount:0,draftAttachments:[]}),
    onChange:(callback:()=>void)=>{refresh=callback;return ()=>{};},activity:async()=>{},
    addAttachments:()=>new Promise((_resolve,fail)=>{reject=fail;}),
  }}});
  const host=document.createElement("div");document.body.append(host);const root=createRoot(host);
  try {
    await act(async()=>root.render(createElement(MintBotWindow)));
    const text="需要恢复的文字".repeat(800);
    await act(async()=>{
      const event=new Event("paste",{bubbles:true,cancelable:true});
      Object.defineProperty(event,"clipboardData",{value:{files:[],items:[],getData:()=>text}});
      host.querySelector("textarea")!.dispatchEvent(event);
    });
    link={state:"connected",mode:"local",instanceId};
    await act(async()=>refresh());
    await act(async()=>reject(new Error("disk full")));
    expect(host.querySelector("textarea")!.value).toBe(text);
    expect(drafts.get("mibo:"+instanceId)).toBe(text);
  } finally { await act(async()=>root.unmount());host.remove();Object.assign(window,{electronAPI:old});vi.unstubAllGlobals(); }
});
