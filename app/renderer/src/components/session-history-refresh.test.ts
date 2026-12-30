// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useTabStore } from "../stores/tab-store";
import { useDelegationStore } from "../stores/delegation-store";
import { SessionHistory } from "./SessionHistory";
import { formatDate } from "../lib/locale-format";

vi.hoisted(() => vi.stubGlobal("localStorage", {getItem:()=>null,setItem:()=>{},removeItem:()=>{}}));

it("keeps the local day boundary and pinned dates when formatting a large session list", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({toFake:["Date"]});
  vi.setSystemTime(new Date(2026, 2, 8, 15));
  const midnight = new Date(2026, 2, 8).getTime();
  const previous = midnight - 1;
  const rows = Array.from({length: 260}, (_, i) => ({
    sessionId: String(i), title: String(i), createdAt: previous,
    updatedAt: i % 2 ? midnight : previous, pinnedAt: i < 2 ? midnight : undefined,
  }));
  const old = window.electronAPI;
  Object.assign(window, {electronAPI:{conv:{list:async () => rows}}});
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const original = Intl.DateTimeFormat;
  try {
    const day = formatDate(previous, {month:"short", day:"numeric"});
    const clock = formatDate(midnight, {hour:"2-digit", minute:"2-digit"});
    let constructors = 0;
    Intl.DateTimeFormat = new Proxy(original, {
      construct(target, args) {
        constructors++;
        return Reflect.construct(target, args);
      },
    });
    await act(async () => root.render(createElement(SessionHistory, {projectPath:"/dates"})));
    const items = host.querySelectorAll(".session-item");
    expect(items).toHaveLength(rows.length);
    expect(constructors).toBeLessThan(rows.length);
    for (const item of items) {
      const index = Number(item.querySelector(".sb-session-title")?.textContent);
      expect(item.querySelector(".sb-item-meta")?.textContent).toBe(index % 2 ? clock : day);
    }
  } finally {
    await act(async () => root.unmount());
    host.remove();
    Object.assign(window, {electronAPI:old});
    Intl.DateTimeFormat = original;
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("keeps the freshly created ordinary session when an older list read returns last", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const old = window.electronAPI;
  type Row = {sessionId:string; title:string; createdAt:number; updatedAt:number};
  let resolveInitial!: (rows: Row[]) => void;
  let created!: (target: {projectPath:string; sessionId:string}) => void;
  const first = new Promise<Row[]>(resolve => { resolveInitial = resolve; });
  const existing = {sessionId:"first",title:"原来已有的会话",createdAt:Date.now(),updatedAt:Date.now()};
  const fresh = {...existing,sessionId:"second",title:"MiBo 创建的新会话"};
  const list = vi.fn().mockReturnValueOnce(first).mockResolvedValue([fresh,existing]);
  Object.assign(window,{electronAPI:{conv:{list,onCreated:(listener:typeof created)=>{
    created = listener;
    return () => {};
  }}}});
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  try {
    await act(async () => root.render(createElement(SessionHistory,{projectPath:"/test-project"})));
    expect(list).toHaveBeenCalledOnce();
    await act(async () => created({projectPath:"/test-project",sessionId:fresh.sessionId}));
    expect(list).toHaveBeenCalledTimes(2);
    expect(element.textContent).toContain(fresh.title);
    await act(async () => resolveInitial([existing]));
    expect(element.textContent).toContain(fresh.title);
  } finally {
    await act(async () => root.unmount());
    element.remove();
    Object.assign(window,{electronAPI:old});
    vi.unstubAllGlobals();
  }
});

it("tracks only each session's own turn and background work until the last activity ends", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const old=window.electronAPI;
  const list=async()=>["one","two"].map(sessionId=>({sessionId,title:sessionId,createdAt:Date.now(),updatedAt:Date.now()}));
  Object.assign(window,{electronAPI:{conv:{list}}});
  const element=document.body.appendChild(document.createElement("div"));
  const root=createRoot(element);
  const {setSessionRunning}=useTabStore.getState();
  const {setAgentTasks,setShellTasks,reset}=useDelegationStore.getState();
  const busy=()=>Array.from(element.querySelectorAll(".session-item:has([role=img]) span.sb-session-title"),n=>n.textContent).sort();
  try {
    await act(async()=>root.render(createElement(SessionHistory,{projectPath:"/test-project",activeSessionId:"one"})));
    expect(busy()).toEqual([]);
    await act(async()=>setSessionRunning("two",true));
    expect(busy()).toEqual(["two"]);
    const task={delegationId:"d",index:0,title:"work"};
    await act(async()=>setAgentTasks([task,{...task, index:1, sessionId:"two"}]));
    await act(async()=>useTabStore.getState().setSessionCompleted("two",true));
    await act(async()=>setSessionRunning("two",false));
    expect(element.querySelector(".sb-session-completed")).toBeNull();
    expect(busy()).toEqual(["two"]);
    await act(async()=>setShellTasks([{id:"s",sessionId:"one",command:"test",startedAt:1,status:"running",logPath:""}]));
    expect(busy()).toEqual(["one","two"]);
    await act(async()=>setAgentTasks([]));
    const dot=()=>element.querySelector<HTMLElement>(".sb-session-completed");
    expect(dot()?.closest(".session-item")?.textContent).toContain("two");
    await act(async()=>dot()!.click());
    expect(dot()).toBeNull();
    expect(busy()).toEqual(["one"]);
    await act(async()=>useTabStore.getState().setSessionCompleted("two",true));
    await act(async()=>setSessionRunning("two",true));
    await act(async()=>setSessionRunning("two",false));
    expect(dot()).toBeNull();
    await act(async()=>reset());
    expect(busy()).toEqual([]);
  } finally {
    await act(async()=>root.unmount());
    reset();setSessionRunning("two",false);element.remove();
    Object.assign(window,{electronAPI:old});vi.unstubAllGlobals();
  }
});

it("clears the active completion on any click before navigation and keeps unrelated dots", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const old=window.electronAPI;
  const list=async()=>["a","b","c"].map(sessionId=>({sessionId,title:sessionId,createdAt:1,updatedAt:1}));
  Object.assign(window,{electronAPI:{conv:{list}}});
  const host=document.body.appendChild(document.createElement("div"));
  const root=createRoot(host);
  const {setSessionCompleted}=useTabStore.getState();
  const marked=()=>[...useTabStore.getState().completedSessions].sort();
  try {
    await act(async()=>root.render(createElement(SessionHistory,{projectPath:"/demo",activeSessionId:"a"})));
    await act(async()=>{for (const id of ["a","b","c"]) setSessionCompleted(id,true);});
    await act(async()=>document.body.click());
    expect(marked()).toEqual(["b","c"]);
    await act(async()=>setSessionCompleted("a",true));
    const second=Array.from(host.querySelectorAll<HTMLElement>(".session-item")).find(row=>row.querySelector(".sb-session-title")?.textContent==="b")!;
    await act(async()=>second.click());
    expect(marked()).toEqual(["c"]);
  } finally {
    await act(async()=>root.unmount());host.remove();
    for(const id of ["a","b","c"])setSessionCompleted(id,false);
    Object.assign(window,{electronAPI:old});vi.unstubAllGlobals();
  }
});
