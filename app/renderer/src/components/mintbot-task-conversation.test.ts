// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { MintBotTaskRun } from "@shared/mintbot";
import { MintBotTaskConversation } from "./MintBotTaskConversation";
import { uiI18n } from "../lib/i18n";

it("keeps a task draft and requires rebasing it when the task scope changes", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await uiI18n.changeLanguage("zh-CN");
  const taskInput = vi.fn(async () => ({version:3,status:"pending"}));
  const oldApi = window.electronAPI;
  Object.assign(window, {electronAPI:{mintBot:{taskConversation:async()=>[],taskInput}}});
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const original: MintBotTaskRun = {id:"task",runId:"run",title:"核对",instruction:"核对资料",kind:"research",state:"running",revision:1,scopeVersion:1};
  const render = (run:MintBotTaskRun) => act(async () => root.render(createElement(MintBotTaskConversation, {run,latest:true,onContinued:vi.fn()})));
  try {
    await render(original);
    const field = host.querySelector("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field,"补一份材料");
      field.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await render({...original,scopeVersion:2});
    const send = host.querySelector<HTMLButtonElement>("button.btn-accent")!;
    expect(send.disabled).toBe(true);
    expect(field.value).toBe("补一份材料");
    const rebase = [...host.querySelectorAll("button")].find(button => button.textContent === "使用最新范围");
    expect(rebase).toBeDefined();
    await act(async () => { rebase!.click(); });
    expect(send.disabled).toBe(false);
    await act(async () => host.querySelector("form")!.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true})));
    expect(taskInput).toHaveBeenCalledExactlyOnceWith(original.id,original.runId,2,"note","补一份材料",expect.any(String),undefined);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    Object.assign(window, {electronAPI:oldApi});
    vi.unstubAllGlobals();
  }
});
