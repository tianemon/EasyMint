// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { MintBotWindow } from "./MintBot";
import { uiI18n } from "../lib/i18n";

const generation = "11111111-1111-4111-8111-111111111111";
const availability = async () => ({ link: { state: "connected", instanceId: "22222222-2222-4222-8222-222222222222" } });

it("reveals and hides the assistant's copy, pin and quote as one group", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await uiI18n.changeLanguage("zh-CN");
  const previousApi = window.electronAPI;
  Object.assign(window, { electronAPI: {
    platform: "darwin",
    mintBot: {
      availability,
      view: async () => ({
        profile: { name: "MiBo", style: "maid" }, generation, sequence: 0,
        messages: [{ ref: "reply", noticeId: "report", role: "assistant", text: "测试答复" }],
        busy: false, hasOlder: false, replyCount: 0, draftAttachments: [], target: null, pins: [], supportsMessageReply: true,
      }),
      onChange: () => () => {},
      activity: async () => {},
    },
  } });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(MintBotWindow)));
    const bubble = host.querySelector<HTMLDivElement>(".mintbot-reply-bubble")!;
    const actions = host.querySelector<HTMLDivElement>(".mintbot-hover-actions")!;
    expect([...actions.querySelectorAll("button")].map(button => button.getAttribute("aria-label")))
      .toEqual(["复制", "钉住", "回复这条消息"]);
    expect(bubble.tabIndex).toBe(0);
    expect(actions.dataset.visible).toBe("false");

    vi.useFakeTimers();
    await act(async () => bubble.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" })));
    expect(actions.dataset.visible).toBe("true");
    await act(async () => { vi.advanceTimersByTime(1999); });
    expect(actions.dataset.visible).toBe("true");
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(actions.dataset.visible).toBe("false");

    await act(async () => {
      bubble.dispatchEvent(new PointerEvent("pointerout", { bubbles: true, pointerType: "mouse", relatedTarget: document.body }));
      bubble.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse", relatedTarget: document.body }));
    });
    expect(actions.dataset.visible).toBe("true");
    await act(async () => bubble.dispatchEvent(new PointerEvent("pointerout", { bubbles: true, pointerType: "mouse", relatedTarget: document.body })));
    expect(actions.dataset.visible).toBe("false");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    Object.assign(window, { electronAPI: previousApi });
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("shows a sent image outside its text bubble and opens it in the existing viewer", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  vi.stubGlobal("IntersectionObserver",undefined);
  const previousApi=window.electronAPI;
  const src="data:image/png;base64,iVBORw0KGgo=";
  const ref=generation + ":input/photo";
  const sentAttachmentImages=vi.fn(async()=>[src]);
  Object.assign(window,{electronAPI:{
    platform:"darwin",mintBot:{
      availability,
      view:async()=>({profile:{name:"MiBo",style:"maid"},generation,sequence:0,busy:false,replyCount:0,
        draftAttachments:[],target:null,messages:[{ref,role:"user",text:"看这张图",attachments:"截图.png",imageCount:1}]}),
      onChange:()=>()=>{},activity:async()=>{},sentAttachmentImages,
    },
  }});
  const host=document.createElement("div");
  document.body.append(host);
  const root=createRoot(host);
  try {
    await act(async()=>root.render(createElement(MintBotWindow)));
    const image=host.querySelector<HTMLImageElement>(".mintbot-user-row img");
    expect(image?.getAttribute("src")).toBe(src);
    expect(image?.closest(".msg-bubble-user")).toBeNull();
    expect(host.textContent).not.toContain("截图.png");
    expect(sentAttachmentImages).toHaveBeenCalledWith(ref);
    expect(host.querySelectorAll(".mintbot-user-row button")).toHaveLength(1);
    await act(async()=>image?.closest("button")?.click());
    expect(document.querySelector('[role="dialog"] img')?.getAttribute("src")).toBe(src);
  } finally {
    await act(async()=>root.unmount());
    host.remove();
    Object.assign(window,{electronAPI:previousApi});
    vi.unstubAllGlobals();
  }
});

it("shows two images immediately next to file cards and opens an original", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  vi.stubGlobal("IntersectionObserver",undefined);
  await uiI18n.changeLanguage("zh-CN");
  const previous=window.electronAPI;
  const name="一份带有很长的说明文字的项目资料名称.txt";
  const src="data:image/png;base64,iVBORw0KGgo=";
  Object.assign(window,{electronAPI:{
    platform:"darwin",mintBot:{
      availability,
      view:async()=>({profile:{name:"MiBo",style:"maid"},generation,sequence:0,busy:false,replyCount:0,
        draftAttachments:[],target:null,messages:[{ref:generation + ":input/stack",role:"user",text:"",
          attachments:"截图.png、"+name,attachedFileNames:[name],imageCount:2}]}),
      onChange:()=>()=>{},activity:async()=>{},sentAttachmentImages:async()=>[src,src],
    },
  }});
  const host=document.createElement("div");
  document.body.append(host);
  const root=createRoot(host);
  try{
    await act(async()=>root.render(createElement(MintBotWindow)));
    expect(host.querySelector(".chat-photo-stack")).toBeNull();
    expect(host.querySelector(".msg-bubble-user")).toBeNull();
    expect(host.querySelectorAll(".mintbot-user-row img")).toHaveLength(2);
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(host.textContent).not.toContain("截图.png");
    expect(host.querySelector(".chat-sent-file")?.textContent).toContain(name);
    const photos=host.querySelectorAll<HTMLButtonElement>(".chat-sent-image");
    expect(photos).toHaveLength(2);
    await act(async()=>photos[0]?.click());
    expect(host.querySelector('[role="dialog"] img')?.getAttribute("src")).toBe(src);
  }finally{
    await act(async()=>root.unmount());
    host.remove();
    Object.assign(window,{electronAPI:previous});
    vi.unstubAllGlobals();
  }
});

it("pins and unpins only the selected assistant bubble and checks the independent confirmation card",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const prev=window.electronAPI,ref=generation+":pi/test/r",reply={ref,role:"assistant",text:"验收报告",timestamp:2};
  let pinned=false,checked=false;
  const send=vi.fn(async()=>"accepted");
  const setPin=vi.fn(async(v:{pinned:boolean})=>{pinned=v.pinned;return true;});
  const setPinCheckItem=vi.fn(async(v:{checked:boolean})=>{checked=v.checked;return {changed:true,checklist:{items:[{id:"i",text:"测手机",checked}]}};});
  Object.assign(window,{electronAPI:{platform:"darwin",mintBot:{availability,setPin,setPinCheckItem,send,
    view:async()=>({profile:{name:"MiBo",style:"maid"},generation,sequence:1,busy:false,hasOlder:false,replyCount:0,draftAttachments:[],target:null,
      messages:[{ref:generation+":input/u",role:"user",text:"验收",timestamp:1},reply],pins:pinned?[reply]:[],supportsPinCheckReceipt:true,checklists:[{id:"c",ref,items:[{id:"i",text:"测手机",checked}]}]}),
    onChange:()=>()=>{},activity:async()=>{}}}});
  const el=document.createElement("div");document.body.append(el);const root=createRoot(el);
  try{
    await act(async()=>root.render(createElement(MintBotWindow)));
    expect(el.querySelector(".mintbot-user-row .mintbot-note-action")).toBeNull();
    await act(async()=>el.querySelector<HTMLButtonElement>(".mintbot-note-action")!.click());
    expect(setPin).toHaveBeenCalledWith({generation,ref,pinned:true});
    expect(el.querySelector(".mintbot-note-action")?.getAttribute("aria-pressed")).toBe("true");
    expect(el.querySelector(".mintbot-note-action svg.lucide-check > path")).not.toBeNull();
    expect(el.querySelector('[data-pin-id^="reply:"] .selectable')?.textContent).toContain("验收报告");
    const card=el.querySelector<HTMLElement>('[data-pin-id^="reply:"]')!;
    const header=card.querySelector<HTMLElement>(".cursor-grab")!;
    header.setPointerCapture=vi.fn();
    const move=new PointerEvent("pointermove",{bubbles:true,clientX:0,clientY:25});
    Object.defineProperty(move,"movementX",{value:-40});
    await act(async()=>{header.dispatchEvent(new PointerEvent("pointerdown",{bubbles:true,clientX:40,clientY:25}));header.dispatchEvent(move);header.dispatchEvent(new PointerEvent("pointerup",{bubbles:true}));});

    const tab=el.querySelector<HTMLElement>('[data-pin-id^="reply:"][role="button"]')!;
    expect(tab.style.width).toBe("15px");
    await act(async()=>tab.dispatchEvent(new PointerEvent("pointerover",{bubbles:true})));
    expect(tab.style.width).toBe("160px");
    await act(async()=>tab.dispatchEvent(new PointerEvent("pointerout",{bubbles:true})));
    expect(tab.style.width).toBe("15px");
    await act(async()=>tab.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true})));
    expect(el.querySelector('[data-pin-id^="reply:"] .selectable')?.textContent).toContain("验收报告");
    const check=el.querySelector<HTMLButtonElement>('[role="checkbox"],input[type="checkbox"]')!;
    const draft=el.querySelector<HTMLTextAreaElement>("textarea")!;
    await act(async()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(draft,"没写完");draft.dispatchEvent(new Event("input",{bubbles:true}));});
    send.mockRejectedValueOnce(new Error("offline"));
    await act(async()=>{check.click();check.click();});
    expect(setPinCheckItem).toHaveBeenCalledExactlyOnceWith({generation,id:"c",itemId:"i",checked:true,returnReceipt:true});
    expect(send).toHaveBeenCalledTimes(1);
    const submit=el.querySelector<HTMLButtonElement>("[data-pin-checklist] button:not([role=checkbox])")!;
    expect(el.querySelector("[data-pin-checklist] [role=alert]")).toBeTruthy();
    await act(async()=>{submit.click();submit.click();});
    expect(send).toHaveBeenCalledTimes(2);
    expect((send.mock.calls as unknown[][])[0]?.[1]).toBe((send.mock.calls as unknown[][])[1]?.[1]);
    expect(send).toHaveBeenLastCalledWith("以下项目已确认：\n✓ 测手机",expect.any(String),{projectId:null,sessionId:undefined},[],expect.objectContaining({generation,instanceId:"22222222-2222-4222-8222-222222222222"}));
    expect(draft.value).toBe("没写完");
    expect(el.querySelector("[data-pin-checklist] button:not([role=checkbox])")).toBeNull();
    await act(async()=>el.querySelector<HTMLButtonElement>(".mintbot-note-action")!.click());
    expect(el.querySelectorAll("[data-pin-id]")).toHaveLength(1);
    expect(el.querySelector(".mintbot-note-action")?.getAttribute("aria-pressed")).toBe("false");
  }finally{await act(async()=>root.unmount());el.remove();Object.assign(window,{electronAPI:prev});vi.unstubAllGlobals();}
});

it("selects or cancels an individual quote without changing the draft; sends the canonical reference not the excerpt",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const prev=window.electronAPI,ref=generation+":pi/test/r";
  const send=vi.fn(async()=>"accepted");
  Object.assign(window,{electronAPI:{platform:"darwin",mintBot:{availability,send,
    view:async()=>({profile:{name:"MiBo",style:"maid"},generation,sequence:2,busy:false,hasOlder:false,replyCount:0,draftAttachments:[],target:null,supportsMessageReply:true,
      messages:[{ref:generation+":input/u",role:"user",text:"第一句",timestamp:1},{ref,role:"assistant",text:"第二句",timestamp:2}]}),
    onChange:()=>()=>{},activity:async()=>{}}}});
  const el=document.createElement("div");document.body.append(el);const root=createRoot(el);
  try{
    await act(async()=>root.render(createElement(MintBotWindow)));
    expect(el.querySelectorAll(".mintbot-quote-action")).toHaveLength(2);
    const quote=el.querySelector<HTMLButtonElement>(".mintbot-reply .mintbot-quote-action")!;
    await act(async()=>quote.click());
    expect(el.querySelector(".mintbot-quoted")?.textContent).toContain("第二句");
    await act(async()=>el.querySelector<HTMLButtonElement>(".mintbot-quoted button")!.click());
    expect(el.querySelector(".mintbot-quoted")).toBeNull();
    await act(async()=>quote.click());
    const field=el.querySelector<HTMLTextAreaElement>("textarea")!;
    await act(async()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(field,"请展开");field.dispatchEvent(new Event("input",{bubbles:true}));});
    await act(async()=>{field.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}));});
    expect(send).toHaveBeenCalledWith("请展开",expect.any(String),expect.anything(),[],expect.objectContaining({generation,replyToRef:ref}));
  }finally{await act(async()=>root.unmount());el.remove();Object.assign(window,{electronAPI:prev});vi.unstubAllGlobals();}
});


it.each(["accepted","history","partial-then-history"])("late checklist %s receipt settles a timed-out card without editing the composer or sending another user turn",async(via)=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const prev=window.electronAPI,events=new Set<()=>void>();
  let checked=false,requestId="",ack!:(state:string)=>void,showReceipt=false;
  const send=vi.fn(async(_text:string,id:string)=>{requestId=id;return new Promise<string>(r=>{ack=r;});});
  const items=()=>[{id:"i",text:"验收",checked}];
  Object.assign(window,{electronAPI:{platform:"darwin",mintBot:{availability,send,
    setPinCheckItem:async(v:{checked:boolean})=>{checked=v.checked;return {changed:true,checklist:{items:items()}};},
    view:async()=>({profile:{name:"MiBo",style:"maid"},generation,sequence:1,busy:false,hasOlder:false,replyCount:0,draftAttachments:[],target:null,
      supportsPinCheckReceipt:true,messages:showReceipt?[{ref:generation+":input/"+requestId,requestId,role:"user",text:"已确认",timestamp:1}]:[],checklists:[{id:"c",items:items()}]}),
    onChange:(f:()=>void)=>{events.add(f);return ()=>events.delete(f);},activity:async()=>{}}}});
  const host=document.body.appendChild(document.createElement("div")),root=createRoot(host);
  try{
    vi.useFakeTimers({toFake:["setTimeout","clearTimeout"]});
    await act(async()=>root.render(createElement(MintBotWindow)));
    const draft=host.querySelector<HTMLTextAreaElement>("textarea")!;
    await act(async()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(draft,"自己的草稿");draft.dispatchEvent(new Event("input",{bubbles:true}));});
    await act(async()=>host.querySelector<HTMLButtonElement>('[role="checkbox"]')!.click());
    await act(async()=>{await vi.waitFor(()=>expect(send).toHaveBeenCalledOnce());});
    await act(async()=>vi.advanceTimersByTimeAsync(10001));
    expect(host.querySelector("[data-pin-checklist] [role=alert]")).not.toBeNull();
    if(via==="partial-then-history")await act(async()=>ack("recorded"));
    await act(async()=>{if(via==="accepted")ack("accepted");else{showReceipt=true;events.forEach(f=>f());}});
    expect(host.querySelector("[data-pin-checklist] [role=alert]")).toBeNull();
    expect(host.querySelector("[data-pin-checklist] button:not([role=checkbox])")).toBeNull();
    expect(send).toHaveBeenCalledTimes(1);expect(draft.value).toBe("自己的草稿");
  }finally{vi.useRealTimers();await act(async()=>root.unmount());host.remove();Object.assign(window,{electronAPI:prev});vi.unstubAllGlobals();}
});
