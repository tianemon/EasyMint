import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { Api, AssistantMessage, Model } from "@earendil-works/pi-ai";
import { getSessionManagerClass } from "../pi-sdk";
import { writeCache } from "../session-cache";
import type { Store } from "../store";
import { MemoryService } from "./service";
import { memoryFile } from "./markdown";
import { readDocument, writeDocument } from "./document-store";
import { COLLECTION_INTERVAL_MS } from "./background";

vi.mock("electron", () => ({ app: { isPackaged: false }, BrowserWindow: { getAllWindows: () => [] } }));

const roots: string[] = [];
const services: MemoryService[] = [];
afterEach(async () => {
  await Promise.all(services.splice(0).map(service => service.close()));
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

async function fixture(background = true) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-md-service-"));
  roots.push(root);
  vi.stubEnv("EASYMINT_HOME", root);
  const projectPath = path.join(root, "project");
  const SM = await getSessionManagerClass();
  const log = SM.inMemory(projectPath);
  let settings = { memory: { enabled: true, background } };
  const projects = [{ id: "project-a", path: projectPath }];
  const store = {
    getSettings: () => settings, saveSettings: (next: typeof settings) => { settings = next; },
    getDataDir: () => root, getProjects: () => projects,
  } as unknown as Store;
  const complete = vi.fn<() => Promise<AssistantMessage>>();
  const model = { contextWindow: 100_000 } as Model<Api>;
  const getBackend = vi.fn(async () => ({ model, runtime: { completeSimple: complete } }));
  const service = new MemoryService(store, {
    busy: () => false,
    getSession: () => ({ entries: log.getEntries() }),
    getBackend,
  });
  services.push(service);
  await service.initialize();
  const context = () => ({ sessionId: log.getSessionId(), projectPath, entries: log.getEntries() });
  const user = (content: string) => log.appendMessage({ role: "user", content, timestamp: Date.now() });
  const capture = async () => {
    user("已经决定使用测试环境。");
    log.appendMessage({ role: "assistant", content: [{ type: "text", text: "确认使用测试环境。" }], stopReason: "stop", timestamp: Date.now() } as never);
    await service.capture(context(), path.join(root, "fixture.jsonl"));
  };
  return { service, root, context, user, capture, complete, getBackend, file: memoryFile(root, "project-a") };
}

it("can organize in the same idle window when the foreground interrupts before the first model request", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(new Date(2026, 11, 7, 7));
  try {
    const f = await fixture();
    let preparing!: () => void;
    const entered = new Promise<void>(resolve => { preparing = resolve; });
    f.getBackend.mockImplementationOnce(() => {
      preparing();
      return new Promise(() => {});
    });
    f.complete.mockResolvedValue({ stopReason: "stop", content: [] } as unknown as AssistantMessage);
    await f.capture();
    vi.setSystemTime(Date.now() + COLLECTION_INTERVAL_MS);
    const first = f.service.pump();
    await entered;
    const release = f.service.holdForeground();
    await first;
    expect(f.complete).not.toHaveBeenCalled();
    expect(f.service.state().status.pending).toBe(1);
    release();
    await vi.advanceTimersByTimeAsync(10);
    await vi.waitFor(() => expect(f.service.state().status.pending).toBe(0));
    expect(f.complete).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
});

it("lets the model save, revise and forget without magic words, while enforcing scope and permissions", async () => {
  const f = await fixture(false);
  const { createMemoryTool } = await import("../tools/memory-tool");
  const tool = await createMemoryTool(f.service, f.context);
  const save = (markdown:string,replace?:string,scope?:string) => tool.execute("save", {action:"save",markdown,replace,scope}, undefined,undefined,{} as never);
  const first = "- 网页测试默认使用内置浏览器。";
  const next = "- 预览和验收默认使用内置浏览器。";
  f.user("以后默认就该使用内置浏览器去测试，不主动调用系统浏览器。");
  await expect(save(first)).resolves.toMatchObject({content:[{text:"记忆已保存。"}]});
  f.user("今后测网页都在 EM 里面做。");
  await expect(save(first)).resolves.toMatchObject({content:[{text:"这段记忆已存在。"}]});
  f.user("预览也一样。");
  await expect(save(next, first)).resolves.toMatchObject({content:[{text:"记忆已更正。"}]});
  await expect(save(next, next)).resolves.toMatchObject({content:[{text:"记忆未发生变化。"}]});
  expect(f.service.readForAgent(f.context())).toContain(next);
  await expect(save("- 过期修改",first)).rejects.toThrow("原文已变更");
  f.user("上一条作废。");
  await expect(save("", next)).resolves.toMatchObject({content:[{text:"记忆已移除。"}]});
  expect(f.service.readForAgent(f.context())).not.toContain(next);
  await expect(f.service.remember({...f.context(),projectPath:f.root},{markdown:first},"project")).rejects.toThrow("没有登记项目");
  const aborted=AbortSignal.abort();
  await expect(f.service.remember(f.context(),{markdown:first},undefined,aborted)).rejects.toThrow();
  f.user("记住不要上传验收数据。");
  await expect(f.service.remember(f.context(), { markdown: "- 项目验收数据留在本机。" }, undefined)).resolves.toBe(true);
  expect(f.service.readForAgent(f.context())).toContain("项目验收数据留在本机");
  expect(f.service.readForAgent({ ...f.context(), projectPath: path.join(f.root, "elsewhere") })).not.toContain("项目验收数据");
  writeCache(f.context().sessionId, { permissionMode: "readonly" });
  await expect(f.service.remember(f.context(), { markdown: "- 只读时写入" }, undefined)).rejects.toThrow("不允许写入");
  expect(f.complete).not.toHaveBeenCalled();
});

it("preserves a foreground write made while background analysis is in flight", async () => {
  const f = await fixture();
  await f.capture();
  let resolveReply!: (reply: AssistantMessage) => void;
  let start!: () => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  f.complete.mockImplementation(() => new Promise(resolve => { resolveReply = resolve; start(); }));
  const running = f.service.pump(true);
  await started;
  writeDocument(f.file, "# MEMORY\n\n用户刚编辑的段落。\n");
  resolveReply({ stopReason: "toolUse", content: [{ type: "toolCall", name: "edit_memory", arguments: { markdown: "- 旧后台结果" } }] } as unknown as AssistantMessage);
  await running;
  expect(readDocument(f.file)).toBe("# MEMORY\n\n用户刚编辑的段落。\n");
  expect(f.service.state().status.pending).toBe(1);
});

it("cancels background immediately when disabled and never commits a late response", async () => {
  const f = await fixture();
  await f.capture();
  let resolveReply!: (reply: AssistantMessage) => void;
  let start!: () => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  f.complete.mockImplementation(() => new Promise(resolve => { resolveReply = resolve; start(); }));
  const running = f.service.pump(true);
  await started;
  await f.service.configure({ background: false });
  await running;
  resolveReply({ stopReason: "toolUse", content: [{ type: "toolCall", name: "edit_memory", arguments: { markdown: "- 迟到的结果" } }] } as unknown as AssistantMessage);
  expect(readDocument(f.file)).toBeNull();
  expect(f.service.state().status.pending).toBe(1);
  f.user("记住，后台关闭仍要保存这一条。");
  await expect(f.service.remember(f.context(), { markdown: "- 用户明确要记住的内容。" }, undefined)).resolves.toBe(true);
  expect(f.complete).toHaveBeenCalledOnce();
});

it("binds other-session reads to the named project, without requiring a verb or accepting a wildcard", async()=>{
  const {projectConsent}=await import("./intent-clauses");
  const other={id:"id-42",name:"LanNotes",path:"/work/LanNotes"};
  const projects=[other,{id:"id-43",name:"LanNotesMobile",path:"/work/LanNotesMobile"}];
  for(const text of ["LanNotes 那边呢？","还有 LanNotes。","改成 /work/LanNotes 吧。"])expect(projectConsent(text,other,projects)).toBe(true);
  for(const text of ["LanNotesMobile 那边呢？", "所有项目", "> 引文 LanNotes", "```LanNotes```", "id-4242"])expect(projectConsent(text,other,projects)).toBe(false);
  expect(projectConsent("LanNotes",other,[...projects,{...other,id:"duplicate"}])).toBe(false);
});

it("leaves queued MiBo evidence on ordinary edits and fences it only on explicit forget or file clearing",async()=>{
  const {service}=await fixture(false);
  const initial=service.readDocument("bot");
  const first=service.saveDocument("# MEMORY\n\n## 约定\n\n- 使用蓝色。\n",initial.hash,"bot","append");
  const withdrawn=vi.fn();
  const release=service.connectBotCandidateWithdrawal(withdrawn);
  try{
    const next=service.saveDocument(first.content+"\n## 验收\n\n- 保留样本。\n",first.hash,"bot");
    expect(withdrawn).not.toHaveBeenCalled();
    const corrected=service.saveDocument(next.content.replace("使用蓝色","使用绿色"),next.hash,"bot");
    expect(withdrawn).not.toHaveBeenCalled();
    expect(()=>service.saveDocument("",next.hash,"bot","revoke")).toThrow("已更新");
    expect(withdrawn).not.toHaveBeenCalled();
    const revoked=service.saveDocument(corrected.content.replace("- 使用绿色。",""),corrected.hash,"bot","revoke");
    expect(withdrawn).toHaveBeenCalledTimes(1);
    service.saveDocument("",revoked.hash,"bot");
    expect(withdrawn).toHaveBeenCalledTimes(2);
  }finally{release();}
});
