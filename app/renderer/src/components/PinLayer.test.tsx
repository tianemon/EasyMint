// @vitest-environment happy-dom
import {act} from "react";
import {createRoot} from "react-dom/client";
import {it,vi,expect} from "vitest";
import {PinLayer} from "./PinLayer";
import {AssetWorkspace} from "./chat-assets/AssetWorkspace";
import {useAssets} from "./chat-assets/asset-context";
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
    const find=(id:string)=>container.querySelector<HTMLButtonElement>('[data-pin-id="'+id+'"] button[aria-label="'+uiText("mibo.pinOriginal")+'"]');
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

it.each([true, false])("pinned file links cannot navigate away (workspace: %s)", async (withWorkspace) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const prev = window.electronAPI;
  const sessionId = "pin-file-" + withWorkspace;
  const source = "[报告][ref] · [交付快照](output.md) · [官网](https://example.org/docs)\n\n[ref]: report.md";
  const assetId = "12345678-1234-4123-a123-123456789012";
  Object.assign(window, { electronAPI: { pin: {
    get: async () => [{id: "file", sourceEntryId: "entry", content: source, title: "报告", x: 30, y: 30, createdAt: 1}],
    set: async () => {},
  } } });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const onSource = vi.fn();
  function Preview() {
    const item = useAssets()?.viewing;
    return <output>{item && JSON.stringify(item.target)}</output>;
  }
  function Notes() {
    return <><PinLayer sessionId={sessionId} messages={[]} onJump={vi.fn()} onMissing={vi.fn()}
      linksByEntry={new Map([["entry", new Map([["output.md", assetId + "/2"]])]])}/><Preview/></>;
  }
  try {
    await act(async () => root.render(withWorkspace
      ? <AssetWorkspace root="/project" session={sessionId} onSource={onSource}><Notes/></AssetWorkspace>
      : <Notes/>));
    const file = host.querySelector<HTMLAnchorElement>('a[data-em-file="report.md"]')!;
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    await act(async () => { file.querySelector("svg")!.dispatchEvent(click); });
    expect(click.defaultPrevented).toBe(true);
    expect(host.querySelector("output")!.textContent).toBe(withWorkspace ? '{"path":"report.md"}' : "");
    const versioned = host.querySelector<HTMLAnchorElement>("a[data-em-asset]")!;
    const versionClick = new MouseEvent("click", { bubbles: true, cancelable: true });
    await act(async () => { versioned.dispatchEvent(versionClick); });
    expect(versionClick.defaultPrevented).toBe(true);
    expect(host.querySelector("output")!.textContent).toBe(withWorkspace ? JSON.stringify({assetId,version:2}) : "");
    const middle = new MouseEvent("auxclick", { button: 1, bubbles: true, cancelable: true });
    await act(async () => { file.dispatchEvent(middle); });
    expect(middle.defaultPrevented).toBe(true);
    expect(host.querySelector<HTMLAnchorElement>('a[href^="https:"]')?.target).toBe("_blank");
    expect(onSource).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    Object.assign(window, { electronAPI: prev });
    vi.unstubAllGlobals();
  }
});

it("starts model pins as edge tabs and lets the user expand them", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const prev = window.electronAPI;
  const save = vi.fn(async () => {});
  const rows = ["left", "right"].map(edge => ({id: edge, edge, minimized: true, content: edge,
    title: edge, x: -1, y: -1, createdAt: 1}));
  Object.assign(window, {electronAPI:{pin:{get:async()=>rows,set:save}}});
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(<PinLayer sessionId="initial-edge" messages={[]} onJump={vi.fn()} onMissing={vi.fn()}/>));
    const left = host.querySelector('[data-pin-id="left"][role="button"]')!;
    const right = host.querySelector('[data-pin-id="right"][role="button"]')!;
    expect(left.className).toContain("rounded-r-");
    expect(right.className).toContain("rounded-l-");
    expect(host.querySelector("[data-pin-content]")).toBeNull();
    expect(save).not.toHaveBeenCalled();
    await act(async () => {
      left.dispatchEvent(new KeyboardEvent("keydown", {key:"Enter",bubbles:true,cancelable:true}));
    });
    expect(host.querySelector('[data-pin-id="left"] [data-pin-content]')?.textContent?.trim()).toBe("left");
    expect(host.querySelector('[data-pin-id="right"][role="button"]')).not.toBeNull();
  } finally {
    await act(async () => root.unmount());host.remove();
    Object.assign(window,{electronAPI:prev});vi.unstubAllGlobals();
  }
});

it("collapses an existing Mint card on the left to the right edge and reopens the same pin", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const prev = window.electronAPI;
  const pin = {id:"existing", sourceEntryId:"original", content:"keep me", title:"note", x:10, y:42, createdAt:1};
  const save = vi.fn(async () => {});
  Object.assign(window, {electronAPI:{pin:{get:async()=>[pin], set:save}}});
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(<PinLayer sessionId="mint-collapse" messages={[]} onJump={vi.fn()} onMissing={vi.fn()}/>));
    const card = host.querySelector('[data-pin-id="existing"]')!;
    Object.defineProperty(host.firstElementChild!, "clientWidth", {value:1000});
    await act(async () => card.querySelector<HTMLButtonElement>(`[aria-label="${uiText("pin.collapse")}"]`)!.click());
    expect(save).toHaveBeenLastCalledWith("mint-collapse", [expect.objectContaining({...pin, minimized:true, edge:"right"})]);
    const tab = host.querySelector<HTMLElement>('[data-pin-id="existing"][role="button"]')!;
    expect(parseFloat(tab.style.left) + parseFloat(tab.style.width)).toBe(1000);
    tab.setPointerCapture = vi.fn();
    await act(async () => {
      tab.dispatchEvent(new PointerEvent("pointerdown", {bubbles:true, pointerId:1}));
      tab.dispatchEvent(new PointerEvent("pointerup", {bubbles:true, pointerId:1}));
    });
    expect(host.querySelectorAll("[data-pin-id]")).toHaveLength(1);
    expect(host.querySelector('[data-pin-id="existing"] [data-pin-content]')?.textContent).toContain(pin.content);
    expect(save).toHaveBeenLastCalledWith("mint-collapse", [expect.objectContaining({id:pin.id, sourceEntryId:pin.sourceEntryId, minimized:false})]);
  } finally {
    await act(async () => root.unmount());host.remove();
    Object.assign(window,{electronAPI:prev});vi.unstubAllGlobals();
  }
});

it("refreshes an edited Mint snapshot without exposing editing controls or changing its source", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const previous=window.electronAPI;
  const host=document.body.appendChild(document.createElement("div"));
  const root=createRoot(host), jump=vi.fn();
  let notify: (sid:string)=>void = () => {};
  const original={id:"note",x:10,y:10,title:"Original",content:"Original message",createdAt:1,sourceEntryId:"source"};
  const get=vi.fn().mockResolvedValueOnce([original]).mockResolvedValue([{...original,title:"Revised",content:"New body",revision:1}]);
  Object.assign(window,{electronAPI:{pin:{get,set:async()=>{},onChanged:(fn:typeof notify)=>{notify=fn;return ()=>{};}}}});
  try {
    await act(async()=>root.render(<PinLayer sessionId="edited" messages={[{entryId:"source",id:83}]} onJump={jump} onMissing={vi.fn()}/>));
    await act(async()=>notify("edited"));
    expect(host.querySelectorAll("[data-pin-id]")).toHaveLength(1);
    expect(host.querySelector("[data-pin-controls]")?.textContent).toContain("Revised");
    expect(host.querySelector("[data-pin-content]")?.textContent).toContain("New body");
    expect(host.querySelector('textarea,input,[contenteditable="true"]')).toBeNull();
    await act(async()=>host.querySelector<HTMLButtonElement>(`[aria-label="${uiText("mibo.pinOriginal")}"]`)!.click());
    expect(jump).toHaveBeenCalledWith(83);
  } finally {
    await act(async()=>root.unmount());host.remove();Object.assign(window,{electronAPI:previous});vi.unstubAllGlobals();
  }
});
