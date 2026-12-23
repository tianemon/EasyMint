// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useDelegationStore } from "../stores/delegation-store";
import { ShellBar } from "./ShellBar";
import { uiText } from "../lib/i18n";

vi.mock("./ChatBlocks", () => ({ ToolIcon: () => null }));

it("opens and streams a background command log and stops it without the project runner", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const original = window.electronAPI;
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const stopShell = vi.fn(async () => {});
  const off = vi.fn();
  let output!: (event: {id:string;chunk:string})=>void;
  const readLog = vi.fn(async () => ({content:"first line",truncated:false}));
  Object.assign(window, {electronAPI:{
    shell:{readLog},
    agent:{stopShell,onShellOutput:(listener:typeof output)=>{output=listener;return off;}},
  }});
  const click = async (selector:string) => act(async()=>document.querySelector<HTMLButtonElement>(selector)!.click());
  try {
    useDelegationStore.getState().setShellTasks([{id:"cmd",command:"npm run dev",sessionId:"chat",startedAt:1,status:"running",logPath:"fixture.log"}]);
    await act(async()=>root.render(<ShellBar sessionId="chat"/>));
    await click(".agent-breath");
    await click("button.font-mono");
    expect(readLog).toHaveBeenCalledWith("fixture.log");
    await act(async()=>{
      output({id:"other",chunk:"wrong"});
      output({id:"cmd",chunk:" second line"});
    });
    expect(document.querySelector(".shell-output")?.textContent).toBe("first line second line");
    await click(".output-window .dialog-close-button");
    expect(off).toHaveBeenCalled();
    await click(".agent-breath");
    await act(async()=>[...host.querySelectorAll("button")].find(b=>b.textContent===uiText("ui.AgentBar.stop"))!.click());
    expect(stopShell).toHaveBeenCalledWith("cmd");
  } finally {
    await act(async()=>root.unmount());
    useDelegationStore.getState().reset();
    host.remove();
    Object.assign(window,{electronAPI:original});
    vi.unstubAllGlobals();
  }
});
