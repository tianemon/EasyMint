// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vitest";
vi.mock("./chat-assets/AssetReader",()=>({DocumentView:()=>null}));
vi.mock("./chat-assets/ZoomReadingSurface",()=>({ZoomReadingSurface:()=>null}));
import { uiI18n } from "../lib/i18n";
beforeEach(async()=>{await uiI18n.changeLanguage("zh-CN");});
import { MiBoDeliveryCard, deliveryDescription, uniqueDeliveries } from "./MiBoDeliveryCard";

it("deduplicates receipt IDs without discarding distinct same-named files",()=>{
  expect(uniqueDeliveries([{id:"a",path:"same.txt"},{id:"a",path:"same.txt"},{id:"b",path:"same.txt"}])).toHaveLength(2);
  expect(deliveryDescription("报告.txt",1024)).toBe("TXT 文件 · 1 KB");
  expect(deliveryDescription("空文件",0)).toBe("文件 · 0 B");
});

it("uses one menu for ellipsis/right click, saves explicitly and previews body",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const previewDelivery=vi.fn().mockRejectedValue(new Error("preview fixture"));
  const openDelivery=vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("electronAPI",{mintBot:{previewDelivery,openDelivery}});
  const fixture=document.createElement("div");document.body.append(fixture);
  const root=createRoot(fixture);const onError=vi.fn();
  try{
    await act(async()=>root.render(<MiBoDeliveryCard file={{id:"a",path:"a-very-long-delivery-filename.txt",size:1024}} live onError={onError}/>));
    expect(fixture.querySelectorAll("button")).toHaveLength(2);
    expect(fixture.textContent).not.toContain("保存");
    const trigger=fixture.querySelector<HTMLButtonElement>(".mibo-delivery-card-menu")!;
    await act(async()=>trigger.click());
    const items=Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
    expect(items.map(i=>i.textContent)).toEqual(["预览","保存","在内置浏览器中打开"]);
    expect(document.activeElement).toBe(items[0]);
    await act(async()=>document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true})));
    expect(document.querySelector('[role="menu"]')).toBeNull();expect(document.activeElement).toBe(trigger);
    await act(async()=>fixture.querySelector(".mibo-delivery-card")!.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,clientX:40,clientY:50})));
    await act(async()=>document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')[1]!.click());
    expect(openDelivery).toHaveBeenCalledExactlyOnceWith("a");expect(previewDelivery).not.toHaveBeenCalled();
    await act(async()=>trigger.click());
    await act(async()=>document.body.dispatchEvent(new MouseEvent("mousedown",{bubbles:true})));
    expect(document.querySelector('[role="menu"]')).toBeNull();
    await act(async()=>fixture.querySelector<HTMLButtonElement>(".mibo-delivery-card-body")!.click());
    expect(previewDelivery).toHaveBeenCalledExactlyOnceWith("a");expect(document.querySelector('[role="dialog"] [role="alert"]')?.textContent).toContain("preview fixture");expect(onError).not.toHaveBeenCalled();
  }finally{await act(async()=>root.unmount());fixture.remove();vi.unstubAllGlobals();}
});

it("renders exact text and load errors on a scoped theme surface, not a white document iframe",async()=>{
  const {MiBoTextPreview}=await import("./MiBoDeliveryCard");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const fixture=document.createElement("div");document.body.append(fixture);const root=createRoot(fixture);
  const fetcher=vi.fn().mockResolvedValue(new Response("真实文件正文 <not markup>"));vi.stubGlobal("fetch",fetcher);
  const preview={kind:"document" as const,mime:"text/plain",name:"test.txt",path:"test.txt",url:"em-asset://preview/test"};
  try{
    await act(async()=>root.render(<MiBoTextPreview preview={preview}/>));
    expect(fixture.textContent).toBe("真实文件正文 <not markup>");
    expect(fixture.querySelector("iframe")).toBeNull();expect(fixture.querySelector(".mibo-delivery-text")).not.toBeNull();
    fetcher.mockResolvedValue(new Response(null,{status:403}));
    await act(async()=>root.render(<MiBoTextPreview preview={{...preview,url:preview.url+"2"}}/>));
    expect(fixture.querySelector('[role="alert"]')?.textContent).toContain("文件或来源不可用");
  }finally{await act(async()=>root.unmount());fixture.remove();vi.unstubAllGlobals();}
});

it.each(["image.png","document.pdf","report.txt","page.html","video.mp4","archive.zip"])("does not request bytes or preview when %s appears or re-renders",async name=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const previewDelivery=vi.fn(),openDelivery=vi.fn(),fetcher=vi.fn();
  vi.stubGlobal("electronAPI",{mintBot:{previewDelivery,openDelivery}});vi.stubGlobal("fetch",fetcher);
  const fixture=document.createElement("div");document.body.append(fixture);const root=createRoot(fixture);
  try{
    for(const live of [true,false,true])await act(async()=>root.render(<MiBoDeliveryCard file={{id:name,path:name,size:2048}} live={live} onError={()=>{}}/>));
    expect(fixture.textContent).toContain("2 KB");
    expect(fixture.querySelector("img,video,audio,iframe")).toBeNull();
    expect(previewDelivery).not.toHaveBeenCalled();expect(openDelivery).not.toHaveBeenCalled();expect(fetcher).not.toHaveBeenCalled();
    await act(async()=>fixture.querySelector<HTMLButtonElement>(".mibo-delivery-card-menu")!.click());
    expect(previewDelivery).not.toHaveBeenCalled();expect(openDelivery).not.toHaveBeenCalled();expect(fetcher).not.toHaveBeenCalled();
  }finally{await act(async()=>root.unmount());fixture.remove();vi.unstubAllGlobals();}
});

it("opens a compact save-only dialog for AIFF without starting a preview or download",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const previewDelivery=vi.fn(),openDelivery=vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("electronAPI",{mintBot:{previewDelivery,openDelivery}});
  const fixture=document.createElement("div");document.body.append(fixture);const root=createRoot(fixture);
  try{
    await act(async()=>root.render(<MiBoDeliveryCard file={{id:"aiff",path:"mibo-greeting.aiff",size:2048}} live/>));
    const trigger=fixture.querySelector<HTMLButtonElement>(".mibo-delivery-card-body")!;
    await act(async()=>trigger.click());
    const panel=document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(panel.classList.contains("mibo-delivery-preview-save-only")).toBe(true);
    expect(panel.textContent).toContain("此文件格式不支持预览");
    expect(panel.textContent).toContain("AIFF 文件 · 2 KB");
    expect(panel.textContent).not.toContain("重试");
    expect(panel.querySelector(".em-asset-reader")).toBeNull();
    expect(previewDelivery).not.toHaveBeenCalled();
    expect(openDelivery).not.toHaveBeenCalled();
    await act(async()=>panel.querySelector<HTMLButtonElement>(".mibo-delivery-preview-save")!.click());
    expect(openDelivery).toHaveBeenCalledExactlyOnceWith("aiff");
    await act(async()=>panel.querySelector<HTMLButtonElement>("[data-preview-close]")!.click());
    expect(document.activeElement).toBe(trigger);
    await act(async()=>fixture.querySelector<HTMLButtonElement>(".mibo-delivery-card-menu")!.click());
    expect(Array.from(document.querySelectorAll('[role="menuitem"]'),item=>item.textContent)).toEqual(["保存"]);
  }finally{await act(async()=>root.unmount());fixture.remove();vi.unstubAllGlobals();}
});

it("uses the full-window image viewer and releases its preview when closed", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const image = { kind: "image", mime: "image/png", name: "wallpaper.png", path: "wallpaper.png", url: "em-asset://preview/image" };
  const previewDelivery = vi.fn().mockResolvedValue(image);
  const openDelivery = vi.fn().mockResolvedValue(undefined);
  const releaseDeliveryPreview = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("electronAPI", { mintBot: { previewDelivery, openDelivery, releaseDeliveryPreview } });
  const fixture = document.createElement("div");
  document.body.append(fixture);
  const root = createRoot(fixture);
  try {
    await act(async () => root.render(<MiBoDeliveryCard file={{ id: "image", path: image.name }} live />));
    const trigger = fixture.querySelector<HTMLButtonElement>(".mibo-delivery-card-body")!;
    await act(async () => trigger.click());
    const viewer = document.querySelector<HTMLElement>('[role="dialog"].modal-overlay')!;
    expect(viewer.querySelector("img")?.getAttribute("src")).toBe(image.url);
    expect(document.querySelector(".mibo-delivery-preview")).toBeNull();
    const close = viewer.querySelector<HTMLButtonElement>("[data-preview-close]")!;
    expect(document.activeElement).toBe(close);
    await act(async () => viewer.querySelector<HTMLButtonElement>('button[aria-label="保存"]')!.click());
    expect(openDelivery).toHaveBeenCalledExactlyOnceWith("image");
    await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(releaseDeliveryPreview).toHaveBeenCalledExactlyOnceWith(image.url);
    expect(document.activeElement).toBe(trigger);
  } finally {
    await act(async () => root.unmount());
    fixture.remove();
    vi.unstubAllGlobals();
  }
});

it("continues to use a playable audio preview for known audio formats",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const audio={kind:"audio",mime:"audio/wav",name:"voice.wav",path:"voice.wav",url:"em-asset://preview/wav"};
  const previewDelivery=vi.fn().mockResolvedValue(audio);
  vi.stubGlobal("electronAPI",{mintBot:{previewDelivery,releaseDeliveryPreview:vi.fn().mockResolvedValue(undefined)}});
  const fixture=document.createElement("div");document.body.append(fixture);const root=createRoot(fixture);
  try{
    await act(async()=>root.render(<MiBoDeliveryCard file={{id:"known",path:"voice.wav"}} live/>));
    await act(async()=>fixture.querySelector<HTMLButtonElement>(".mibo-delivery-card-body")!.click());
    const panel=document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(panel.classList.contains("mibo-delivery-preview-save-only")).toBe(false);
    expect(panel.querySelector("audio[controls]")?.getAttribute("src")).toBe(audio.url);
    expect(previewDelivery).toHaveBeenCalledExactlyOnceWith("known");
  }finally{await act(async()=>root.unmount());fixture.remove();vi.unstubAllGlobals();}
});

it("localizes file metadata without changing caller-provided filenames",async()=>{
  await uiI18n.changeLanguage("en");
  expect(deliveryDescription("用户报告.txt",1024)).toBe("TXT file · 1 KB");
  expect(deliveryDescription("无扩展名")).toBe("File · Size unknown");
});

it("opens a stable loading shell, cancels intent on Escape, releases late leases and traps/restores focus",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  let resolve!:(value:unknown)=>void;
  const previewDelivery=vi.fn(()=>new Promise(r=>{resolve=r;}));
  const releaseDeliveryPreview=vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("electronAPI",{mintBot:{previewDelivery,releaseDeliveryPreview}});
  const fixture=document.createElement("div");document.body.append(fixture);const root=createRoot(fixture);
  const item={kind:"document",mime:"text/plain",name:"long.txt",path:"long.txt",url:"em-asset://preview/late"};
  try{
    await act(async()=>root.render(<MiBoDeliveryCard file={{id:"late",path:"long.txt"}} live/>));
    const trigger=fixture.querySelector<HTMLButtonElement>(".mibo-delivery-card-body")!;trigger.focus();
    await act(async()=>trigger.click());
    expect(document.querySelector('[role="dialog"]')?.getAttribute("aria-label")).toBe("long.txt");
    expect(document.querySelector('[role="status"]')).not.toBeNull();
    const firstResolve=resolve;
    const close=document.querySelector<HTMLButtonElement>('[data-preview-close]')!;expect(document.activeElement).toBe(close);
    await act(async()=>document.dispatchEvent(new KeyboardEvent("keydown",{key:"Tab",bubbles:true,cancelable:true})));
    expect(document.activeElement).toBe(close);
    await act(async()=>document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true})));
    expect(document.querySelector('[role="dialog"]')).toBeNull();expect(document.activeElement).toBe(trigger);
    await act(async()=>trigger.click());const secondResolve=resolve;
    await act(async()=>firstResolve({...item,url:"em-asset://preview/stale"}));
    expect(releaseDeliveryPreview).toHaveBeenCalledWith("em-asset://preview/stale");
    expect(document.querySelector('[role="status"]')).not.toBeNull();
    // The reopened request is current; its result is cleaned when unmounted.
    await act(async()=>secondResolve(item));
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    await act(async()=>root.unmount());
    expect(releaseDeliveryPreview).toHaveBeenCalledWith(item.url);
  }finally{await act(async()=>root.unmount());fixture.remove();vi.unstubAllGlobals();}
});

it("keeps failed preview in the same shell and retries only on explicit click",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const previewDelivery=vi.fn().mockRejectedValue(new Error("offline"));
  vi.stubGlobal("electronAPI",{mintBot:{previewDelivery}});
  const fixture=document.createElement("div");document.body.append(fixture);const root=createRoot(fixture);
  try{
    await act(async()=>root.render(<MiBoDeliveryCard file={{id:"error",path:"test.txt"}} live/>));
    await act(async()=>fixture.querySelector<HTMLButtonElement>(".mibo-delivery-card-body")!.click());
    const panel=document.querySelector('[role="dialog"]');expect(panel?.querySelector('[role="alert"]')?.textContent).toBe("offline");
    const retry=Array.from(panel!.querySelectorAll("button")).find(b=>b.textContent==="重试")!;
    await act(async()=>retry.click());expect(document.querySelector('[role="dialog"]')).toBe(panel);expect(previewDelivery).toHaveBeenCalledTimes(2);
  }finally{await act(async()=>root.unmount());fixture.remove();vi.unstubAllGlobals();}
});

it("keeps document on save failure and retries save, not preview, restoring actual click origin",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const previewDelivery=vi.fn().mockResolvedValue({kind:"document",mime:"text/plain",name:"test.txt",path:"test.txt",url:"em-asset://preview/save",extractedText:"kept document"});
  const openDelivery=vi.fn().mockRejectedValueOnce(new Error("save failed")).mockResolvedValue(undefined);
  const releaseDeliveryPreview=vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("electronAPI",{mintBot:{previewDelivery,openDelivery,releaseDeliveryPreview}});
  const fixture=document.createElement("div");document.body.append(fixture);const root=createRoot(fixture);
  const unrelated=document.createElement("button");document.body.append(unrelated);
  try{
    await act(async()=>root.render(<MiBoDeliveryCard file={{id:"save",path:"test.txt"}} live/>));
    const trigger=fixture.querySelector<HTMLButtonElement>(".mibo-delivery-card-body")!;
    unrelated.focus();
    await act(async()=>trigger.click());
    const panel=document.querySelector('[role="dialog"]')!;
    await act(async()=>panel.querySelector<HTMLButtonElement>(".mibo-delivery-preview-save")!.click());
    expect(panel.querySelector("pre")?.textContent).toBe("kept document");
    expect(panel.querySelector("[data-save-error]")?.textContent).toContain("save failed");
    await act(async()=>panel.querySelector<HTMLButtonElement>("[data-save-error] button")!.click());
    expect(openDelivery).toHaveBeenCalledTimes(2);expect(previewDelivery).toHaveBeenCalledTimes(1);
    expect(panel.querySelector("[data-save-error]")).toBeNull();
    await act(async()=>panel.querySelector<HTMLButtonElement>("[data-preview-close]")!.click());
    expect(document.activeElement).toBe(trigger);
    const menu=fixture.querySelector<HTMLButtonElement>(".mibo-delivery-card-menu")!;
    await act(async()=>menu.click());
    await act(async()=>document.querySelector<HTMLButtonElement>('[role="menuitem"]')!.click());
    await act(async()=>document.querySelector<HTMLButtonElement>("[data-preview-close]")!.click());
    expect(document.activeElement).toBe(menu);
  }finally{await act(async()=>root.unmount());fixture.remove();unrelated.remove();vi.unstubAllGlobals();}
});

it("drops save failure after closing, never leaking it into a reopened preview",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  let reject!:(error:Error)=>void;
  const openDelivery=vi.fn(()=>new Promise((_resolve,r)=>{reject=r;}));
  const previewDelivery=vi.fn().mockResolvedValue({kind:"document",mime:"text/plain",name:"test.txt",path:"test.txt",url:"em-asset://preview/race",extractedText:"document"});
  vi.stubGlobal("electronAPI",{mintBot:{previewDelivery,openDelivery,releaseDeliveryPreview:vi.fn().mockResolvedValue(undefined)}});
  const fixture=document.createElement("div");document.body.append(fixture);const root=createRoot(fixture);
  try{
    await act(async()=>root.render(<MiBoDeliveryCard file={{id:"race",path:"test.txt"}} live/>));
    const trigger=fixture.querySelector<HTMLButtonElement>(".mibo-delivery-card-body")!;
    await act(async()=>trigger.click());
    await act(async()=>document.querySelector<HTMLButtonElement>(".mibo-delivery-preview-save")!.click());
    await act(async()=>document.querySelector<HTMLButtonElement>("[data-preview-close]")!.click());
    expect(document.activeElement).toBe(trigger);
    await act(async()=>trigger.click());
    await act(async()=>reject(new Error("late save error")));
    expect(document.querySelector("pre")?.textContent).toBe("document");
    expect(document.querySelector('[role="alert"]')).toBeNull();
  }finally{await act(async()=>root.unmount());fixture.remove();vi.unstubAllGlobals();}
});

it("keeps compact preview geometry fixed across loading, error and content",async()=>{
  const {readFileSync}=await import("node:fs");
  const css=readFileSync("app/renderer/src/components/mibo-delivery-card.css","utf8");
  const compact=css.match(/\.mibo-delivery-preview-text\s*\{([^}]+)\}/u)?.[1];
  expect(compact).toContain("width: min(640px, 90vw)");
  expect(compact).toContain("height: min(340px, 72vh)");
  expect(css.match(/\.mibo-delivery-preview > header\s*\{([^}]+)\}/u)?.[1]).toContain("height: 42px");
});

it("only tosses an explicitly clicked live card, keeps it intact and never turns a cue into a delivery receipt",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const throwCard=vi.fn(async()=>"queued");
  vi.stubGlobal("electronAPI",{mintBot:{desktopCompanion:{throwCard}}});
  const fixture=document.createElement("div");document.body.append(fixture);
  const root=createRoot(fixture);
  const file={id:"receipt",path:"private/report.xlsx",size:453};
  const relay={instanceId:"current",messageRef:"same-line",generation:"same-generation"};
  const render=(live:boolean)=>act(async()=>root.render(<MiBoDeliveryCard file={file} live={live} relay={relay}/>));
  try{
    await render(false);expect(fixture.querySelector(".mibo-throw-button")).toBeNull();
    await render(true);expect(throwCard).not.toHaveBeenCalled();
    const icon=fixture.querySelector<HTMLElement>(".mibo-delivery-card-icon")!;
    icon.getBoundingClientRect=()=>new DOMRect(23,14,40,44);
    await act(async()=>{const btn=fixture.querySelector<HTMLButtonElement>(".mibo-throw-button")!;btn.click();btn.click();});
    expect(throwCard).toHaveBeenCalledExactlyOnceWith({...relay,fileId:"receipt"},{x:43,y:36},false);
    expect(fixture.querySelector("[role=status]")?.textContent).toContain("提示已发出");
    expect(fixture.querySelectorAll(".mibo-delivery-card")).toHaveLength(1);
    expect(fixture.querySelector(".mibo-delivery-card-name")?.textContent).toBe("report.xlsx");
  }finally{await act(async()=>root.unmount());fixture.remove();vi.unstubAllGlobals();}
});

it.each(["page.html", "mark.svg"])("opens %s in the workspace browser only on click",async path=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const browseDelivery=vi.fn().mockResolvedValue(undefined),openDelivery=vi.fn();
  vi.stubGlobal("electronAPI",{mintBot:{browseDelivery,openDelivery}});
  const host=document.body.appendChild(document.createElement("div")),root=createRoot(host);
  try {
    await act(async()=>root.render(<MiBoDeliveryCard file={{id:"receipt",path}} live/>));
    expect(browseDelivery).not.toHaveBeenCalled();
    await act(async()=>host.querySelector<HTMLButtonElement>(".mibo-delivery-card-body")!.click());
    expect(browseDelivery).toHaveBeenCalledExactlyOnceWith("receipt");
    expect(openDelivery).not.toHaveBeenCalled();
  } finally {await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();}
});
