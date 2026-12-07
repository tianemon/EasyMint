// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { MintBotWindow } from "./MintBot";
import { uiI18n } from "../lib/i18n";

const generation = "11111111-1111-4111-8111-111111111111";
const availability = async () => ({ link: { state: "connected", instanceId: "22222222-2222-4222-8222-222222222222" } });

it("reveals a reply's copy action for two seconds when the pointer enters its bubble", async () => {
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
        busy: false, hasOlder: false, replyCount: 0, draftAttachments: [], target: null,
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
    const actions = host.querySelector<HTMLDivElement>(".mintbot-copy-action")!;
    const replyToReport = host.querySelector<HTMLButtonElement>(".mintbot-reply-actions > button");
    expect(replyToReport?.textContent).toBeTruthy();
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

it("expands a combined stack before opening a single image", async () => {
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
    const stack=host.querySelector<HTMLButtonElement>(".chat-attachment-stack");
    expect(stack?.getAttribute("aria-expanded")).toBe("false");
    expect(host.querySelector(".msg-bubble-user")).toBeNull();
    expect(host.querySelectorAll(".mintbot-user-row img")).toHaveLength(1);
    await act(async()=>stack?.click());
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
