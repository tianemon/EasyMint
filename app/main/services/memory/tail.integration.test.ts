import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vitest";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { getCurrentTools, type Context } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { AgentService } from "../agent-service";
import { getActiveModel, getModelRuntime } from "../pi-init";
import { getNativeConfig } from "../native-config";
import { Store } from "../store";
import { COLLECTION_INTERVAL_MS } from "./background";
import { memoryFile, memoryPath } from "./markdown";
import { writeDocument } from "./document-store";
import { createProjectMemoryReadTool } from "../mintbot-project-memory";
import { getDefineToolFn } from "../pi-sdk";
import { readProjectSession } from "../project-session-read";
import { ProjectService } from "../project-service";
import { createTaskTool } from "../task/tool";
import { getDelegation } from "../task/registry";
import { ensureSessionManagerClass } from "../pi-session-dir";

vi.mock("electron", () => ({
  app: { isPackaged: false, getPath: () => os.tmpdir() },
  BrowserWindow: { getAllWindows: () => [], getFocusedWindow: () => null },
}));
vi.mock("../pi-init", async original => ({ ...await original<object>(), getActiveModel: vi.fn(), getModelRuntime: vi.fn() }));
vi.mock("../native-config", async original => ({ ...await original<object>(), getNativeConfig: vi.fn() }));
vi.mock("../mcp-runtime", () => ({ createMcpSessionExtensions: async () => [], disposeMcpSession: async () => {} }));

const roots: string[] = [];
const hosts: AgentService[] = [];
afterEach(async () => {
  await Promise.all(hosts.splice(0).map(host => host.shutdown()));
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

async function setup(background: boolean) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-markdown-memory-"));
  roots.push(root);
  const cwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  fs.mkdirSync(cwd);
  fs.mkdirSync(agentDir);
  vi.stubEnv("EASYMINT_HOME", root);
  vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
  vi.spyOn(os, "homedir").mockReturnValue(root);
  const runtime = await ModelRuntime.create({ modelsPath: null, authPath: path.join(root, "auth.json"), allowModelNetwork: false });
  const faux = fauxProvider({ provider: "memory-fixture", models: [{ id: "fixture" }], tokensPerSecond: 0 });
  runtime.registerNativeProvider(faux.provider);
  await runtime.refresh({ allowNetwork: false });
  const model = runtime.getModel("memory-fixture", "fixture")!;
  vi.mocked(getActiveModel).mockResolvedValue(model);
  vi.mocked(getModelRuntime).mockResolvedValue(runtime);
  vi.mocked(getNativeConfig).mockResolvedValue({
    modelConfigRevision: () => "fixture",
    getRuntime: async () => runtime,
  } as never);
  const store = new Store(root);
  store.saveSettings({ ...store.getSettings(), memory: { enabled: true, background } });
  const now = new Date().toISOString();
  store.saveProjects([{ id: "fixture-project", path: cwd, name: "合成项目", createdAt: now, lastOpenedAt: now, status: "development", description: "" }]);
  const startHost = () => {
    const service = new AgentService(store);
    hosts.push(service);
    return service;
  };
  const send = async (service: AgentService, text: string, sessionId: string | null = null) => {
    const reply = await service.sendMessage(cwd, text, sessionId, "standard", {} as never);
    await service.findActiveChat(reply.sessionId)?.promptDone;
    return reply;
  };
  return { root, cwd, faux, store, startHost, send };
}

it("gives each delegated Pi task only its selected memory on demand", async () => {
  const f = await setup(false);
  await ensureSessionManagerClass();
  writeDocument(memoryFile(f.root), "- SHARED_MEMORY_SENTINEL");
  writeDocument(memoryFile(f.root, "fixture-project"), "- TARGET_MEMORY_SENTINEL");
  writeDocument(memoryFile(f.root, "other-project"), "- OTHER_MEMORY_SENTINEL");
  const received: Array<{ names: string[]; body: string }> = [];
  const step = (read = false) => (ctx: Context) => {
    received.push({ names: getCurrentTools(ctx.messages).map(t => t.name), body: JSON.stringify(ctx.messages) });
    return read ? fauxAssistantMessage(fauxToolCall("memory", { action: "read" }), { stopReason: "toolUse" }) : fauxAssistantMessage("已核对");
  };
  const tool = await createTaskTool({ cwd:f.cwd, agentDir:path.join(f.root, "agent"), store:f.store,
    parentSessionId:"fixture-parent", canUseTool:async()=>({behavior:"allow"}) });
  const run = async (args: Record<string, unknown>) => {
    const ack = await tool.execute("dispatch", {readOnly:true,concurrency:1,...args}, undefined, undefined, {} as never);
    const record = getDelegation((ack.details as {delegationId:string}).delegationId)!;
    const result = await record.completion;
    expect(result.results.map(item => item.error)).toEqual(record.tasks.map(() => undefined));
    return record;
  };
  f.faux.setResponses([step(true),step(),step(true),step(),step()]);
  const batch = await run({ memoryScopes:["global"], tasks:[
    {agent:"builder",description:"检查本次目标",memoryScopes:["project"]},
    {agent:"evaluator",description:"查看共用约定"},
    {agent:"evaluator",description:"独立检查",memoryScopes:[]},
  ]});
  expect(batch.tasks.map(t => t.preparedRole?.memory?.scopes ?? [])).toEqual([["project"],["global"],[]]);
  expect(received).toHaveLength(5);
  for (const index of [0,2,4]) expect(received[index].body).not.toMatch(/MEMORY_SENTINEL/u);
  expect(received[1].body).toContain("TARGET_MEMORY_SENTINEL");
  expect(received[1].body).not.toMatch(/SHARED_MEMORY_SENTINEL|OTHER_MEMORY_SENTINEL/u);
  expect(received[3].body).toContain("SHARED_MEMORY_SENTINEL");
  expect(received[3].body).not.toMatch(/TARGET_MEMORY_SENTINEL|OTHER_MEMORY_SENTINEL/u);
  expect(received[4].names).not.toContain("memory");
  f.faux.setResponses([step()]);
  const single = await run({agent:"builder",description:"使用角色默认范围"});
  expect(single.tasks[0].preparedRole?.memory).toMatchObject({scopes:["project"],projectId:"fixture-project"});
  expect(received[5].names).toContain("memory");
}, 25_000);

it("saves an explicit remember request through the real chat tool while background is off and recalls it in a new chat", async () => {
  const f = await setup(false);
  const service = f.startHost();
  const userNote = "- 蓝色记忆测试使用午后模式。";
  const seen: string[] = [];
  f.faux.setResponses([
    context => {
      const names = getCurrentTools(context.messages).map(tool => tool.name);
      expect(names.filter(name => name === "memory")).toHaveLength(1);
      const descriptions = new Map(getCurrentTools(context.messages).map(tool => [tool.name, tool.description]));
      expect(descriptions.get("memory")).toContain("用户明确要求记住、更正或忘记");
      expect(descriptions.get("other_sessions")).toContain("需要已授权的会话正文时，用 read 按引用取回");
      expect(names).not.toContain("experience");
      expect(names).not.toContain("project_memory_read");
      return fauxAssistantMessage(fauxToolCall("memory", { action: "save", markdown: userNote }), { stopReason: "toolUse" });
    },
    context => {
      expect(JSON.stringify(context.messages)).toContain("记忆已保存");
      return fauxAssistantMessage("已记住。");
    },
    context => {
      seen.push(JSON.stringify(context.messages));
      return fauxAssistantMessage("午后模式。");
    },
  ]);
  const first = await service.sendMessage(f.cwd, "记住，蓝色记忆测试使用午后模式。", null, "standard", {} as never);
  await service.findActiveChat(first.sessionId)?.promptDone;
  const file = memoryFile(f.root, "fixture-project");
  expect(fs.readFileSync(file, "utf8")).toBe("# MEMORY\n\n" + userNote + "\n");
  expect(service.memory.state().status.pending).toBe(0);
  const next = await f.send(service, "合成项目采用什么模式？");
  expect(next.sessionId).not.toBe(first.sessionId);
  expect(seen).toHaveLength(1);
  expect(seen[0]).toContain(userNote);
  expect(seen[0]).not.toContain("memory:project:");
  expect(fs.existsSync(memoryPath(f.root, "memory.sqlite"))).toBe(false);
  const log = service.findActiveChat(next.sessionId)?.session?.sessionManager.getSessionFile();
  expect(fs.readFileSync(log!, "utf8")).not.toContain(userNote);
}, 25_000);

it("resumes queued work from the actual chat log, collects on the idle timer and avoids duplicate notes", async () => {
  const f = await setup(true);
  let service = f.startHost();
  const existing = "- 合成项目用本地数据验收。";
  const addition = "- 验收截图使用深色主题。";
  const outcome = "客户甲本次确认深色验收截图，交付日期待定。";
  f.faux.setResponses([
    fauxAssistantMessage(fauxToolCall("memory", { action: "save", markdown: existing }), { stopReason: "toolUse" }),
    fauxAssistantMessage("已记住。"),
    fauxAssistantMessage("已确认用深色主题截验收图。"),
  ]);
  const first = await service.sendMessage(f.cwd, "记住，合成项目用本地数据验收。", null, "standard", {} as never);
  await service.findActiveChat(first.sessionId)?.promptDone;
  const reply = await service.sendMessage(f.cwd, "验收截图确定用深色主题。", first.sessionId, "standard", {} as never);
  await service.findActiveChat(reply.sessionId)?.promptDone;
  expect(service.memory.state().status.pending).toBe(2);
  const progress = fs.readFileSync(memoryPath(f.root, "collection.json"), "utf8");
  expect(progress).not.toContain("深色主题");
  expect(progress).not.toContain("本地数据");
  await service.shutdown();
  hosts.pop();

  const received: string[] = [];
  f.faux.setResponses([
    context => {
      received.push(JSON.stringify(context.messages));
      return fauxAssistantMessage([
        fauxToolCall("edit_memory", { markdown: "合成项目用本地数据验收" }),
        fauxToolCall("edit_memory", { markdown: addition }),
        fauxToolCall("edit_memory", { markdown: addition }),
        fauxToolCall("edit_memory", { markdown: outcome, historyRound: 2 }),
        fauxToolCall("edit_memory", { markdown: outcome, historyRound: 2 }),
      ], { stopReason: "toolUse" });
    },
  ]);
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  service = f.startHost();
  await vi.advanceTimersByTimeAsync(COLLECTION_INTERVAL_MS + 5);
  await vi.waitFor(() => expect(service.memory.state().status.pending).toBe(0));
  const document = fs.readFileSync(memoryFile(f.root, "fixture-project"), "utf8");
  expect(received).toHaveLength(1);
  expect(received[0]).toContain(existing);
  expect(received[0]).toContain("验收截图确定用深色主题");
  expect(document).toBe("# MEMORY\n\n" + existing + "\n\n" + addition + "\n");
  const history = fs.readFileSync(memoryFile(f.root, "fixture-project", true), "utf8");
  expect(history.split(outcome)).toHaveLength(2);
  expect(history).toContain(reply.sessionId);
  const projects = new ProjectService(f.store);
  const reader = createProjectMemoryReadTool(await getDefineToolFn(), projects, () => f.root, () => true, ids => ({ ids }));
  const result = await reader.execute("lookup", { query: "客户甲 深色" }, undefined, undefined, {} as never);
  const hits = JSON.parse((result.content[0] as {text:string}).text).hits;
  expect(hits).toHaveLength(1);
  expect(hits[0]).toMatchObject({ projectId:"fixture-project", file:"MEMORY_HISTORY.md", text:expect.stringContaining(outcome),
    source:{ sessionId: reply.sessionId, turnRef:expect.any(String) } });
  expect(result.details).toEqual({ ids: ["fixture-project"] });
  const original = await readProjectSession(projects, {action:"read_turns", project:hits[0].projectId, ...hits[0].source}, undefined, f.root);
  expect(original).toMatchObject({ text:expect.stringContaining("验收截图确定用深色主题") });
  expect(service.memory.botReference("bot")).toBeUndefined();
  await vi.advanceTimersByTimeAsync(COLLECTION_INTERVAL_MS * 2);
  expect(received).toHaveLength(1);
  expect(JSON.parse(fs.readFileSync(memoryPath(f.root, "collection.json"), "utf8")).pending).toEqual([]);
}, 25_000);

it("keeps a failed source queued across restarts while other sessions update Markdown and history", async () => {
  const f = await setup(true);
  const existing = "- 当前交付用旧脚本。";
  const manual = "- 人工维护的备注继续保留。";
  const current = "- 当前交付改用验收脚本。";
  const history = "旧交付脚本已被验收脚本替代。";
  const file = memoryFile(f.root, "fixture-project");
  const progressFile = memoryPath(f.root, "collection.json");
  writeDocument(file, `# MEMORY\n\n${existing}\n\n${manual}\n`);
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(new Date(2026, 11, 7, 7));
  let host = f.startHost();
  f.faux.setResponses([fauxAssistantMessage("暂时搁置。"), fauxAssistantMessage("已确认采用验收脚本。")]);
  const failed = await f.send(host, "等有证据再决定实验配置。");
  const healthy = await f.send(host, "交付统一改用验收脚本，已发布。");
  await host.shutdown();
  hosts.pop();
  const requests: string[] = [];
  const pending = () => JSON.parse(fs.readFileSync(progressFile, "utf8")).pending as Array<{ sessionId: string; retryAt?: number }>;
  f.faux.setResponses([
    context => {
      requests.push(JSON.stringify(context.messages));
      return fauxAssistantMessage("", { stopReason: "error", errorMessage: "该会话的提供商暂时不可用" });
    },
    context => {
      requests.push(JSON.stringify(context.messages));
      return fauxAssistantMessage([
        fauxToolCall("edit_memory", { replace: existing, markdown: current }),
        fauxToolCall("edit_memory", { markdown: history, historyRound: 1 }),
      ], { stopReason: "toolUse" });
    },
    context => { requests.push(JSON.stringify(context.messages)); return fauxAssistantMessage("本轮没有长期内容可记。"); },
  ]);
  host = f.startHost();
  await vi.advanceTimersByTimeAsync(COLLECTION_INTERVAL_MS + 100);
  await vi.waitFor(() => expect(pending()).toMatchObject([{ sessionId: failed.sessionId, retryAt: expect.any(Number) }]));
  expect(requests).toHaveLength(2);
  expect(requests[0]).toContain("实验配置");
  expect(requests[1]).not.toContain("实验配置");
  expect(fs.readFileSync(file, "utf8")).toBe(`# MEMORY\n\n${current}\n\n${manual}\n`);
  const saved = fs.readFileSync(memoryFile(f.root, "fixture-project", true), "utf8");
  expect(saved).toContain(history);
  expect(saved).toContain(healthy.sessionId);
  const retryAt = pending()[0].retryAt!;
  const afternoon = new Date(2026, 11, 7, 12).valueOf();
  expect(retryAt).toBeLessThan(afternoon);
  await host.shutdown();
  hosts.pop();
  host = f.startHost();
  await vi.advanceTimersByTimeAsync(afternoon - Date.now() - 1);
  expect(requests).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(2);
  await vi.waitFor(() => expect(pending()).toEqual([]));
  expect(requests).toHaveLength(3);
  expect(requests[2]).toContain("实验配置");
  expect(fs.readFileSync(memoryFile(f.root, "fixture-project", true), "utf8")).toBe(saved);

  f.faux.setResponses([fauxAssistantMessage("已验证交付文件。"), context => {
    requests.push(JSON.stringify(context.messages));
    return fauxAssistantMessage("本轮没有新的长期内容。");
  }]);
  const lastReply = await f.send(host, "交付补了一项已验证的改动。");
  expect(pending()).toMatchObject([{ sessionId: lastReply.sessionId }]);
  await vi.advanceTimersByTimeAsync(COLLECTION_INTERVAL_MS * 2);
  expect(requests).toHaveLength(3);
  const tomorrow = new Date(2026, 11, 8).valueOf();
  await vi.advanceTimersByTimeAsync(tomorrow - Date.now() + 1);
  await vi.waitFor(() => expect(pending()).toEqual([]));
  expect(requests).toHaveLength(4);
}, 25_000);

it("exposes migrated facts and history as readable Markdown through the real chat entry", async () => {
  const f = await setup(false);
  const original = [
    "# MEMORY", "", "## 全局",
    "- 使用中文沟通 <!-- memory:global/preference r:1 -->",
    '  <!-- memory-meta {"scope":"global","confidence":"confirmed","lifecycle":"active"} -->',
    "- 这个项目使用本机验收 <!-- memory:project:fixture-project/fact r:1 -->",
    "", "## 待生效", "- 将来再更换设置 <!-- memory:global/pending r:1 -->", "",
  ].join("\n");
  writeDocument(memoryFile(f.root), original);
  const experience = path.join(f.root, "experiences", "old.md");
  const priorExperience = "# 经验\n\n- 先对照新进程 <!-- memory:project:fixture-project/lesson r:1 -->\n  详情：只验证过当前模块。\n";
  writeDocument(experience, priorExperience);
  writeDocument(path.join(f.root, "experiences", "archive", "global.md"), "# 旧经验\n\n全局历史里的经验。\n");
  writeDocument(path.join(f.cwd, ".easymint", "experiences", "archive", "project.md"),
    "# 旧项目经验\n\n- 旧项目专属步骤 <!-- m:legacy -->\n");
  const database = new DatabaseSync(memoryPath(f.root, "memory.sqlite"));
  database.exec("PRAGMA application_id=1162693937; PRAGMA user_version=5; CREATE TABLE memory(key TEXT, json TEXT)");
  const insert = database.prepare("INSERT INTO memory VALUES (?, ?)");
  insert.run("global/preference", JSON.stringify({ revision: 1, scope: "global", confidence: "confirmed", lifecycle: "active" }));
  insert.run("project:fixture-project/fact", JSON.stringify({ revision: 1, scope: "project", projectId: "fixture-project", confidence: "confirmed", lifecycle: "active" }));
  database.close();
  const requests: string[] = [];
  f.faux.setResponses([
    context => {
      requests.push(JSON.stringify(context.messages));
      return fauxAssistantMessage(fauxToolCall("memory", { action: "read", history: true }), { stopReason: "toolUse" });
    },
    context => {
      requests.push(JSON.stringify(context.messages));
      return fauxAssistantMessage("已读取。");
    },
  ]);
  const service = f.startHost();

  await f.send(service, "请回顾当前记忆和历史。");

  expect(requests).toHaveLength(2);
  expect(requests[0]).toContain("使用中文沟通");
  expect(requests[0]).toContain("这个项目使用本机验收");
  expect(requests[0]).not.toContain("将来再更换设置");
  expect(requests[1]).toContain("先对照新进程");
  expect(requests[1]).toContain("只验证过当前模块");
  expect(requests[1]).toContain("将来再更换设置");
  expect(requests[1]).toContain("全局历史里的经验");
  expect(requests[1]).toContain("旧项目专属步骤");
  for (const request of requests) expect(request).not.toMatch(/<!--\s*(?:m:|memory[:-])|memory:global\/|memory:project:/u);
  expect(service.memory.readDocument().content).toContain("使用中文沟通");
  expect(service.memory.readDocument().content).not.toContain("<!-- memory");
  expect(fs.existsSync(experience)).toBe(false);
  expect(fs.existsSync(memoryPath(f.root, "memory.sqlite"))).toBe(false);

  await service.shutdown();
  hosts.pop();
  fs.writeFileSync(memoryPath(f.root, "memory.sqlite"), "旧数据库不可用");
  let reopenedRequest = "";
  f.faux.setResponses([context => {
    reopenedRequest = JSON.stringify(context.messages);
    return fauxAssistantMessage("已读取转换后的记忆。");
  }]);
  const reopened = f.startHost();
  await f.send(reopened, "请继续使用已有记忆。");
  expect(reopenedRequest).toContain("使用中文沟通");
  expect(reopenedRequest).toContain("这个项目使用本机验收");
  expect(reopenedRequest).not.toMatch(/<!--\s*(?:m:|memory[:-])|memory:global\/|memory:project:/u);
}, 25_000);
