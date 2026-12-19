// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DelegationProgress, type DelegationUiState } from "./DelegationProgress";
import { AgentBar } from "./AgentBar";
import { MemoChatMessage } from "./ChatPanel";
import { QuestionHistory } from "./QuestionHistory";
import { SubagentDrawerHost } from "./SubagentDrawer";
import { useDelegationStore } from "../stores/delegation-store";
import { startVoiceCapture } from "../lib/voice-capture";
import { uiText } from "../lib/i18n";

vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} }));
vi.mock("../lib/voice-capture",async original=>({...await original<typeof import("../lib/voice-capture")>(),startVoiceCapture:vi.fn()}));
vi.mock("../lib/diff-highlight", () => ({ inferLang: () => "TEXT", tokenizeLines: () => [] }));
const read = vi.fn(), list = vi.fn(), historyRead = vi.fn(), send = vi.fn(), stop = vi.fn(), stopOriginal = vi.fn();
const worker = { id: "child-id", title: "Review", updatedAt: 1000, running: false, delegationId: "batch", index: 1 };
const trigger = `[aria-label="${uiText("ui.SubagentDrawer.title")}"]`;
const back = `[aria-label="${uiText("ui.SubagentDrawer.back")}"]`;
const input = () => dialog()?.querySelector("textarea");
const type = (text: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input(), text);
  input()!.dispatchEvent(new Event("input", { bubbles: true }));
});
const disk = (text: string) => [{ type: "assistant", uuid: "disk", message: { role: "assistant", content: [{ type: "text", text }], timestamp: 1000, stopReason: "stop" } }];
let container: HTMLDivElement, root: Root, listener: ((data: SubagentStreamEvent) => void) | undefined;
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const click = (selector: string) => act(async () => document.querySelector<HTMLButtonElement>(selector)!.click());
const result = "⏺ Worker - 完成";
const render = (delegations: DelegationUiState[] = [], history?: unknown, active = true, sessionId = "parent") => act(async () => root.render(
  <SubagentDrawerHost active={active} sessionId={sessionId} delegations={delegations}>
    {delegations.length > 0 && <DelegationProgress delegations={delegations} />}
    <MemoChatMessage msg={{ id: 7, role: "user", timestamp: 1, customType: "system_message", text: result,
      details: { kind: "delegation", subagents: history } }} busy={false} streaming={false} sid="parent"
      userBubble={() => <div />} onPin={() => {}} onRegenerate={() => {}} onContextMenu={() => {}} />
    {active && <QuestionHistory sessionId={sessionId} messages={[]} onJump={()=>{}} showSubagents />}
    <AgentBar sessionId={sessionId} />
  </SubagentDrawerHost>,
));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  list.mockResolvedValue([]); historyRead.mockResolvedValue([]);
  vi.stubGlobal("electronAPI", { task: { getSubagentMessages: read, listSubagents: list, getSubagentHistory: historyRead, followUpSubagent: send, stopSubagentFollowUp: stop }, agent: { stopDelegation: stopOriginal, onSubagentStream: (callback: typeof listener) => {
    listener = callback;
    return () => { listener = undefined; };
  } } });
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount()); container.remove(); vi.useRealTimers();
  for (const mock of [read, list, historyRead, send, stop, stopOriginal]) mock.mockReset();
  useDelegationStore.getState().reset(); vi.unstubAllGlobals();
});

it("keeps the live drawer after the card disappears and reloads its own final transcript", async () => {
  read.mockResolvedValueOnce([]).mockResolvedValueOnce(disk("persisted answer"));
  await render([{ delegationId: "batch", startedAt: Date.now(), finished: false, tasks: [
    { task: "", status: "running", index: 1 },
  ] }]);
  await click('[aria-haspopup="dialog"]');
  expect(dialog()?.classList.contains("ml-auto")).toBe(true);
  expect(dialog()?.textContent).toContain(uiText("ui.SubagentProcessView.preparingTask"));
  expect(dialog()?.querySelector("header")?.textContent).toContain(uiText("ui.SubagentDrawer.untitled"));
  await act(async () => listener?.({ delegationId: "batch", index: 1, sessionFile: "/parent/subagents/child.jsonl",
    ev: { type: "message", sessionId: "child", seq: 1, runId: "fixture", timestamp: 1000, partial: true, blocks: [{ type: "text", text: "live draft" }] } }));
  expect(dialog()?.textContent).toContain("live draft");
  await render();
  expect(listener).toBeUndefined();
  expect(dialog()?.textContent).toContain("persisted answer");
  await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
  expect(dialog()).toBeNull();
});

it("switches persisted children, allows retry, and closes on tab change", async () => {
  const refs = ["one", "two"].map((title, index) => ({ title, index, delegationId: "batch", sessionFile: `parent/subagents/${title}.jsonl` }));
  read.mockResolvedValueOnce(disk("first answer")).mockRejectedValueOnce(new Error("read denied")).mockResolvedValueOnce(disk("second answer"));
  await render([], refs);
  await click(".msg-system-flow > button");
  expect(dialog()?.textContent).toContain("first answer");
  expect(dialog()?.textContent).not.toContain(result);
  await click('[aria-pressed="false"]');
  expect(dialog()?.textContent).not.toContain("first answer");
  expect(dialog()?.querySelector('[role="alert"]')?.textContent).toContain("read denied");
  await click('[role="alert"] button');
  expect(read).toHaveBeenLastCalledWith(refs[1]!.sessionFile);
  expect(dialog()?.textContent).toContain("second answer");
  await render([], refs, false);
  expect(dialog()).toBeNull();
});

it("retains a legacy single status row without looking up an unrelated child", async () => {
  await render(); await click(".msg-system-flow > button");
  expect(dialog()?.textContent).toContain(result);
  expect(dialog()?.textContent).toContain(uiText("ui.SubagentProcessView.noMessages"));
  expect(read).not.toHaveBeenCalled();
});


it("opens from the persistent avatar with no tasks, retries a failed list, and shows only this session", async () => {
  list.mockRejectedValueOnce(new Error("unavailable"));
  await render(); await click(trigger);
  expect(list).toHaveBeenCalledWith("parent");
  expect(dialog()?.textContent).toContain("unavailable");
  await click('[role="alert"] button');
  expect(dialog()?.textContent).toContain(uiText("ui.SubagentDrawer.empty"));
  await render([], undefined, true, "other");
  expect(dialog()).toBeNull();
  await click(trigger);
  expect(list).toHaveBeenLastCalledWith("other");
});

it("loads scoped history, sends, polls to completion, stops and returns to the list", async () => {
  vi.useFakeTimers();
  list.mockResolvedValue([worker]); historyRead.mockResolvedValue(disk("saved"));
  await render(); await click(trigger); await click(".em-chat-drawer-item");
  expect(historyRead).toHaveBeenCalledWith("parent", worker.id);
  expect(dialog()?.textContent).toContain("saved");
  await type("  continue  ");
  list.mockResolvedValue([{ ...worker, running: true }]);
  await click("footer .send-btn,footer .stop-btn");
  expect(send).toHaveBeenCalledWith("parent", worker.id, "continue");
  expect(input()?.value).toBe("");
  await click("footer .send-btn,footer .stop-btn");
  expect(stop).toHaveBeenCalledWith("parent", worker.id);
  list.mockResolvedValue([worker]); historyRead.mockResolvedValue(disk("final answer"));
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  expect(dialog()?.textContent).toContain("final answer");
  const calls = list.mock.calls.length;
  await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
  expect(list).toHaveBeenCalledTimes(calls);
  await click(back);
  expect(input()).toBeNull(); expect(dialog()?.textContent).toContain(worker.title);
});

it("opens an archived child transcript without offering to continue it", async () => {
  const old = { ...worker, archived: true };
  list.mockResolvedValue([old]);
  historyRead.mockResolvedValue(disk("archived transcript"));
  await render([], [old]); await click(".msg-system-flow > button");
  expect(historyRead).toHaveBeenCalledWith("parent", old.id);
  expect(dialog()?.textContent).toContain("archived transcript");
  expect(input()).toBeNull();
});

it("matches cards by delegation and index, retains failed drafts, and ignores a late child read", async () => {
  const other = { ...worker, id: "other", index: 2 };
  list.mockResolvedValue([other, worker]);
  send.mockRejectedValueOnce(new Error("send failed"));
  await render([], [worker, other]); await click(".msg-system-flow > button");
  await type("try again"); await click("footer .send-btn,footer .stop-btn");
  expect(send).toHaveBeenCalledWith("parent", worker.id, "try again");
  expect(input()?.value).toBe("try again"); expect(dialog()?.textContent).toContain("send failed");
  let finish!:(value:unknown) => void;
  historyRead.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await click('[aria-pressed="false"]');
  expect(input()?.value).toBe("");
  expect(historyRead).toHaveBeenLastCalledWith("parent", other.id);
  await click('[aria-pressed="false"]');
  await act(async () => finish(disk("other transcript")));
  expect(dialog()?.textContent).not.toContain("other transcript");
});


it("opens the running capsule in the same drawer and stops the original delegation, not a follow-up", async () => {
  useDelegationStore.getState().setAgentTasks([{ ...worker, sessionId: "parent" }]);
  list.mockResolvedValue([{ ...worker, running: true }]);
  await render(); await click(".agent-breath"); await click(".divide-y button");
  await click("footer .send-btn,footer .stop-btn");
  expect(stopOriginal).toHaveBeenCalledWith("batch", 1);
  expect(stop).not.toHaveBeenCalled();
  list.mockResolvedValue([worker]);
  await act(async () => useDelegationStore.getState().setAgentTasks([]));
  expect(input()).toBeTruthy();
  expect(dialog()?.querySelector("header")?.textContent).not.toContain(uiText("ui.OutputWindow.finished"));
});

it("can stop an unresolved send and never leaks its eventual rejection into a new session", async () => {
  let reject!:(reason: Error) => void;
  send.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }));
  list.mockResolvedValue([worker]);
  await render(); await click(trigger); await click(".em-chat-drawer-item");
  await type("continue"); await click("footer .send-btn,footer .stop-btn");
  expect(input()?.value).toBe("");
  await click("footer .send-btn,footer .stop-btn");
  expect(stop).toHaveBeenCalledWith("parent", worker.id);
  await render([], undefined, true, "another"); await click(trigger); await click(".em-chat-drawer-item");
  await act(async () => reject(new Error("stale failure")));
  expect(dialog()?.textContent).not.toContain("stale failure");
  expect(input()?.value).toBe("");
});

it("receives private follow-up events only for the selected child and parent; keeps back navigation without duplicate details", async () => {
  list.mockResolvedValue([worker]); historyRead.mockResolvedValue(disk("saved"));
  await render([], [worker]);
  const bot = container.querySelector(`.chat-corner-actions ${trigger} .lucide-bot`);
  expect(bot?.getAttribute("width")).toBe("16");
  expect(bot?.getAttribute("stroke-width")).toBe("2");
  await click(".msg-system-flow > button");
  expect(dialog()?.textContent).toContain("saved");
  expect(dialog()?.textContent).not.toContain(uiText("ui.RunPanel.details"));
  expect(dialog()?.querySelector(`${back} .lucide-chevron-left`)).toBeTruthy();
  const push = (parentId:string, recordId:string, text:string) => act(async()=>listener?.({
    parentId,recordId,delegationId:"",index:0,sessionFile:"",ev:{type:"user_message",seq:1,runId:"fixture",timestamp:2000,text},
  }));
  await push("other",worker.id,"wrong parent"); await push("parent","another","wrong child");
  await push("parent",worker.id,"correct child");
  expect(dialog()?.textContent).not.toContain("wrong");
  expect(dialog()?.textContent).toContain("correct child");
  await click(back);
  expect(dialog()?.querySelector(".em-chat-drawer-item .lucide-chevron-right")).toBeTruthy();
});

it("uses the MiBo capsule composer and the latest actual child model in the header",async()=>{
  list.mockResolvedValue([worker]);
  historyRead.mockResolvedValue(["first-model","gpt-6.2-sol"].map((model,i)=>({...disk("reply")[0],uuid:`row-${i}`,message:{...disk("reply")[0]!.message,model,thinkingLevel:i?"high":"low",timestamp:2000+i}})));
  await render(); await click(trigger); await click(".em-chat-drawer-item");
  expect(dialog()?.querySelector("header [data-subagent-model]")?.textContent).toBe("gpt-6.2-sol");
  expect(dialog()?.querySelector("header .composer-thinking-level")?.textContent).toBe(uiText("thinking.high"));
  expect(dialog()?.querySelector("header")?.textContent).not.toContain(uiText("ui.OutputWindow.finished"));
  expect(dialog()?.querySelector(".input-card.mintbot-card.subagent-composer .chat-input")).toBe(input());
  expect(input()?.placeholder).toBe("给子智能体发消息…");
  expect(dialog()?.querySelector<HTMLButtonElement>(".send-btn")?.disabled).toBe(true);
  await type("继续");
  expect(dialog()?.querySelector<HTMLButtonElement>(".send-btn")?.disabled).toBe(false);
  await act(async()=>input()!.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",shiftKey:true,bubbles:true})));
  expect(send).not.toHaveBeenCalled();
});

it("records a draft while its child is still running without interrupting or sending",async()=>{
  list.mockResolvedValue([{...worker,running:true}]);
  const stopAudio=vi.fn(async()=>new ArrayBuffer(46));
  vi.stubGlobal("navigator",{mediaDevices:{getUserMedia:vi.fn()}});
  vi.mocked(startVoiceCapture).mockResolvedValue({stop:stopAudio,level:()=>0});
  Object.assign(window.electronAPI,{voiceInput:{onConfigured:()=>()=>{},configured:async()=>true,
    transcribe:async()=>({ok:true,text:"等上一轮完成再看这一段"}),cancel:async()=>{}}});
  await render();await click(trigger);await click(".em-chat-drawer-item");
  expect(dialog()?.querySelector(".stop-btn")).toBeTruthy();
  expect(dialog()?.querySelector<HTMLButtonElement>(".voice-input-trigger")?.disabled).toBe(false);
  await click(".voice-input-trigger");
  expect(dialog()?.querySelector(".voice-input-controls")?.getAttribute("data-phase")).toBe("recording");
  await click(".voice-input-trigger");
  expect(stopAudio).toHaveBeenCalledOnce();
  expect(input()?.value).toBe("等上一轮完成再看这一段");
  expect(send).not.toHaveBeenCalled();
  expect(stop).not.toHaveBeenCalled();
});

it("sends a recorded follow-up with the picked document only to its child, exactly once",async()=>{
  list.mockResolvedValue([worker]);
  const stopAudio=vi.fn(async()=>new ArrayBuffer(46));
  vi.stubGlobal("navigator",{mediaDevices:{getUserMedia:vi.fn()}});
  vi.mocked(startVoiceCapture).mockResolvedValue({stop:stopAudio,level:()=>0});
  let finish!:(value:unknown)=>void;
  Object.assign(window.electronAPI,{voiceInput:{onConfigured:()=>()=>{},configured:async()=>true,
    transcribe:()=>new Promise(resolve=>{finish=resolve;}),cancel:async()=>{}}});
  await render();await click(trigger);await click(".em-chat-drawer-item");
  const picker=dialog()!.querySelector<HTMLInputElement>('input[accept*=".pdf"]')!;
  const file=new File(["hello"],"资料.md");
  Object.defineProperty(picker,"files",{value:[file]});
  await act(async()=>picker.dispatchEvent(new Event("change",{bubbles:true})));
  expect(dialog()?.textContent).toContain("资料.md");
  await click(".voice-input-trigger");await click(".send-btn");await click(".send-btn");
  expect(stopAudio).toHaveBeenCalledTimes(1);expect(send).not.toHaveBeenCalled();
  expect(dialog()?.querySelector(".send-btn")?.getAttribute("aria-busy")).toBe("true");
  await act(async()=>finish({ok:true,text:"总结这份资料"}));
  expect(send).toHaveBeenCalledExactlyOnceWith("parent",worker.id,"总结这份资料",[{name:"资料.md",data:new TextEncoder().encode("hello")}]);
});

it("allows image-only drops, rejects archives and restores attachments on send failure",async()=>{
  list.mockResolvedValue([worker]);send.mockRejectedValueOnce(new Error("offline"));
  await render();await click(trigger);await click(".em-chat-drawer-item");
  async function drop(name:string){
    const event=new Event("drop",{bubbles:true,cancelable:true});
    Object.defineProperty(event,"dataTransfer",{value:{files:[new File(["test"],name)]}});
    await act(async()=>input()!.dispatchEvent(event));
  }
  await drop("unexpected.zip"); expect(dialog()?.querySelector(".send-btn")?.hasAttribute("disabled")).toBe(true);
  await drop("photo.png");await click(".send-btn");
  expect(send).toHaveBeenCalledWith("parent",worker.id,"",[expect.objectContaining({name:"photo.png"})]);
  expect(dialog()?.textContent).toContain("offline");
  expect(dialog()?.querySelector('img[alt="photo.png"]')).not.toBeNull();
  await click('footer button[aria-label*="photo.png"]');
  expect(dialog()?.querySelector('img[alt="photo.png"]')).toBeNull();
});

it.each(["darwin","win32"])("routes busy %s Enter, modified Enter and Send to the same live child", async platform=>{
  Object.assign(window.electronAPI,{platform});
  list.mockResolvedValue([{...worker,running:true}]);
  await render();await click(trigger);await click(".em-chat-drawer-item");
  const enter=async(modified=false)=>act(async()=>input()!.dispatchEvent(new KeyboardEvent("keydown",{
    key:"Enter",metaKey:modified && platform==="darwin",ctrlKey:modified && platform==="win32",bubbles:true})));
  await type("插话");await enter();
  await type("稍后");await enter(true);
  await type("再补充");await click(".send-btn");
  expect(send.mock.calls).toEqual([["parent",worker.id,"插话",[],"steer"],["parent",worker.id,"稍后",[],"followUp"],
    ["parent",worker.id,"再补充",[],"steer"]]);
  expect(stop).not.toHaveBeenCalled();expect(stopOriginal).not.toHaveBeenCalled();
});

it("unlocks dictation at persisted child prompt acceptance and keeps the modifier through transcription",async()=>{
  list.mockResolvedValue([worker]);
  let release!:()=>void;
  send.mockImplementationOnce(()=>new Promise<void>(resolve=>{release=resolve;}));
  vi.stubGlobal("navigator",{mediaDevices:{getUserMedia:vi.fn()}});
  vi.mocked(startVoiceCapture).mockResolvedValue({stop:async()=>new ArrayBuffer(46),level:()=>0});
  Object.assign(window.electronAPI,{platform:"darwin",voiceInput:{onConfigured:()=>()=>{},configured:async()=>true,
    transcribe:async()=>({ok:true,text:"录音跟进"}),cancel:async()=>{}}});
  await render();await click(trigger);await click(".em-chat-drawer-item");
  await type("开始");await click(".send-btn");
  await act(async()=>listener?.({parentId:"parent",recordId:worker.id,delegationId:"",index:0,sessionFile:"",
    ev:{type:"user_message",text:"开始",sessionId:worker.id,seq:1,runId:"fixture",timestamp:1000}}));
  await click(".voice-input-trigger");
  await act(async()=>input()!.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",metaKey:true,bubbles:true})));
  expect(send.mock.calls).toEqual([["parent",worker.id,"开始"],["parent",worker.id,"录音跟进",[],"followUp"]]);
  await act(async()=>release());
});
