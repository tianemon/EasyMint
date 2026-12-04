// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { SessionHistory } from "./SessionHistory";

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
