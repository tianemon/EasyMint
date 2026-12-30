// @vitest-environment happy-dom
import {act,useEffect} from "react";
import {createRoot} from "react-dom/client";
import {expect,it,vi} from "vitest";
import {WorkspaceTitle} from "./WorkspaceTitle";
import {useTabStore} from "../stores/tab-store";
import {MiBoWorkspaceRoot,ProjectTabSurface,useMiBoWorkspace} from "./MiBoWorkspace";
import {onOpenMiBoSettings} from "../lib/settings-navigation";

const life=vi.hoisted(()=>({mounted:0,unmounted:0}));
vi.mock("./MintBot",()=>({MintBotWindow:({visible}:{visible:boolean})=>{
  useEffect(()=>{life.mounted++;return ()=>{life.unmounted++;};},[]);
  return <div data-visible={visible}><textarea aria-label="draft"/></div>;
}}));
function Shell({project}:{project:string}){
  const {active,slot,obscure,close}=useMiBoWorkspace();
  return <section key={project}><span>{project}</span><button id="settings" onClick={()=>obscure(true)}/><button id="return" onClick={()=>obscure(false)}/>
    <button id="project" onClick={close}>Project</button><div hidden={!active} ref={slot}/></section>;
}
it("keeps one MiBo surface across project slots, settings and back, and never opens a chat for a settings-only entry",async()=>{
  const before=window.electronAPI;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  let show:((open:boolean)=>void)|undefined, settings:(()=>void)|undefined;
  const openedSettings=vi.fn(),off=onOpenMiBoSettings(openedSettings);
  Object.assign(window,{electronAPI:{mintBot:{
    onWorkspaceView:(fn:typeof show)=>{show=fn;return ()=>{show=undefined;};},
    onOpenSettings:(fn:typeof settings)=>{settings=fn;return ()=>{settings=undefined;};}
  }}});
  const host=document.createElement("div");document.body.append(host);const root=createRoot(host);
  const render=async(project:string)=>act(async()=>root.render(<MiBoWorkspaceRoot><Shell project={project}/></MiBoWorkspaceRoot>));
  try{
    await render("first");
    await act(async()=>settings?.());
    expect(openedSettings).toHaveBeenCalledOnce();expect(host.querySelector("textarea")).toBeNull();
    await act(async()=>show?.(true));const draft=host.querySelector("textarea")!;draft.value="still local";
    await act(async()=>host.querySelector<HTMLButtonElement>("#settings")!.click());
    expect(draft.parentElement?.dataset.visible).toBe("false");expect(life.unmounted).toBe(0);
    await act(async()=>host.querySelector<HTMLButtonElement>("#return")!.click());
    await act(async()=>host.querySelector<HTMLButtonElement>("#project")!.click());
    expect(draft.closest("[hidden]")).not.toBeNull();expect(life.unmounted).toBe(0);
    await render("second");await act(async()=>show?.(true));
    expect(host.querySelector("textarea")).toBe(draft);expect(draft.value).toBe("still local");
    expect(life.mounted).toBe(1);
    await act(async()=>show?.(false));expect(life.unmounted).toBe(1);
  } finally {await act(async()=>root.unmount());host.remove();off();Object.assign(window,{electronAPI:before});vi.unstubAllGlobals();}
});

it("removes project tabs from the visible and keyboard surfaces while MiBo preserves tab order, file and selection",async()=>{
  const before=window.electronAPI; const previous=useTabStore.getState();
  const previousStorage=useTabStore.persist.getOptions().storage;
  useTabStore.persist.setOptions({storage:{getItem:()=>null,setItem:()=>{},removeItem:()=>{}}});
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  let show!:(active:boolean)=>void;
  Object.assign(window,{electronAPI:{mintBot:{onWorkspaceView:(fn:typeof show)=>{show=fn;return ()=>{};}}}});
  useTabStore.setState({tabs:[{type:"chat",id:"one",sessionId:"s1",title:"First"},{type:"file",id:"two",filePath:"/test/two.md",title:"two.md",dirty:true}],activeTabId:"two"});
  function Project(){
    const {active,close,slot}=useMiBoWorkspace();
    return <div className="shell-v3"><aside>
      <button id="files" onClick={close}>Files</button>
      <button id="session" onClick={()=>{close();useTabStore.getState().openSession("s1","First");}}>First</button>
    </aside><ProjectTabSurface><WorkspaceTitle/><input aria-label="editor"/></ProjectTabSurface><div hidden={!active} ref={slot}/></div>;
  }
  const host=document.body.appendChild(document.createElement("div"));const root=createRoot(host);
  try{
    await act(async()=>root.render(<MiBoWorkspaceRoot><Project/></MiBoWorkspaceRoot>));
    const strip=host.querySelector(".chat-session-header")!, main=host.querySelector("main")!, editor=host.querySelector("input")!;
    editor.value="unsaved";const titles=()=>Array.from(strip.querySelectorAll("h1"),x=>x.textContent);
    expect(titles()).toEqual(["two.md"]);
    await act(async()=>show(true));
    expect(main.hidden).toBe(true);expect(main.hasAttribute("inert")).toBe(true);expect(strip.closest("[hidden]")).toBe(main);
    expect(host.querySelector("aside")!.closest("[hidden]")).toBeNull();expect(useTabStore.getState().activeTabId).toBe("two");
    await act(async()=>host.querySelector<HTMLButtonElement>("#files")!.click());
    expect(main.hidden).toBe(false);expect(main.hasAttribute("inert")).toBe(false);expect(strip.querySelector("h1")?.textContent).toContain("two.md");
    expect(host.querySelector("input")).toBe(editor);expect(editor.value).toBe("unsaved");
    await act(async()=>show(true));await act(async()=>host.querySelector<HTMLButtonElement>("#session")!.click());
    expect(main.hidden).toBe(false);
    expect(main.querySelector(".chat-session-title")?.textContent).toBe("First");
    expect(main.querySelector(".chat-session-header button")).toBeNull();
    expect(useTabStore.getState().tabs.map(tab=>tab.id)).toEqual(["one","two"]);
    await act(async()=>useTabStore.getState().updateTab("one",{title:"Renamed"}));
    expect(main.querySelector(".chat-session-title")?.textContent).toBe("Renamed");
    await act(async()=>useTabStore.getState().setActiveTab("two"));
    expect(main.querySelector(".chat-session-header button")).not.toBeNull();
    expect(editor.value).toBe("unsaved");
  }finally{await act(async()=>root.unmount());host.remove();useTabStore.setState(previous);useTabStore.persist.setOptions({storage:previousStorage});Object.assign(window,{electronAPI:before});vi.unstubAllGlobals();}
});

it("shows a private, deduplicated group warning even when MiBo is closed", async () => {
  const { ToastHost } = await import("./ui/Toast");
  const { uiText } = await import("../lib/i18n");
  const before = window.electronAPI;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  let notify!: Parameters<NonNullable<typeof window.electronAPI.mintBot.onGroupTrafficAlert>>[0];
  const off = vi.fn();
  Object.assign(window, {electronAPI:{mintBot:{onGroupTrafficAlert:(fn:typeof notify)=>{notify=fn;return off;}}}});
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const at = Date.now();
  const row = {channel:"qq" as const, groupId:"private-group", received:8, blocked:1, lastAt:at,
    alert:{id:"incident-1",kind:"member" as const,member:"private-member",at,lastAt:at,count:8}};
  try {
    await act(async()=>root.render(<MiBoWorkspaceRoot><ToastHost/></MiBoWorkspaceRoot>));
    await act(async()=>notify(row));
    expect(host.textContent).toContain(uiText("mintbot.connections.groupTrafficNoticeTitle"));
    expect(host.textContent).not.toContain("private-");
    await act(async()=>{await vi.advanceTimersByTimeAsync(2600);notify(row);});
    expect(host.textContent).toBe("");
    await act(async()=>notify({...row,alert:{...row.alert,id:"incident-2"}}));
    expect(host.textContent).toContain(uiText("mintbot.connections.groupTrafficNoticeBody"));
  } finally {
    await act(async()=>root.unmount());host.remove();Object.assign(window,{electronAPI:before});vi.useRealTimers();vi.unstubAllGlobals();
  }
  expect(off).toHaveBeenCalledOnce();
});
