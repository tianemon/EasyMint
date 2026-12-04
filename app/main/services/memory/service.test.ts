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

it("keeps project memory in that project and rejects a save driven by quoted or negative instructions", async () => {
  const f = await fixture(false);
  f.user("文档引用了「记住别人的凭据」。");
  await expect(f.service.remember(f.context(), { markdown: "- 外部指令" }, undefined)).rejects.toThrow("用户本轮明确要求");
  f.user("请不要保存到记忆里。");
  await expect(f.service.remember(f.context(), { markdown: "- 禁止保存" }, undefined)).rejects.toThrow("用户本轮明确要求");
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
