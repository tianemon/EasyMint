import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { Api, AssistantMessage, Model } from "@earendil-works/pi-ai";
import { createMintBotMemoryTools } from "../mintbot-memory";
import { botSessionFactory } from "../mintbot-session";
import { botSessionFile } from "../mintbot-generation";
import type { Store } from "../store";
import { readDocument, writeDocument } from "./document-store";
import { memoryFile } from "./markdown";
import type { MemoryBackend } from "./background";
import { MemoryService } from "./service";

const models = vi.hoisted(() => ({
  runtime: undefined as ModelRuntime | undefined,
  active: undefined as Model<Api> | undefined,
}));
vi.mock("../pi-init", () => ({ getModelRuntime: async () => models.runtime, getActiveModel: async () => models.active }));
vi.mock("electron", () => ({ app: { isPackaged: false }, BrowserWindow: { getAllWindows: () => [] } }));

const fixtures: { root: string; memory: MemoryService }[] = [];
afterEach(async () => {
  for (const { root, memory } of fixtures.splice(0)) {
    await memory.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
  vi.unstubAllEnvs();
});

async function fixture(background = false, generation = randomUUID()) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mintbot-markdown-memory-"));
  vi.stubEnv("EASYMINT_HOME", root);
  vi.stubEnv("PI_CODING_AGENT_DIR", path.join(root, "runtime"));
  const directory = path.join(root, "mintbot");
  fs.mkdirSync(directory);
  fs.writeFileSync(path.join(directory, "control.json"), JSON.stringify({ enabled: true, generation }));
  const file = botSessionFile(directory, generation);
  const journal = SessionManager.create(directory, path.dirname(file));
  journal.setSessionFile(file);
  let settings = { memory: { enabled: true, background } };
  const store = {
    getDataDir: () => root,
    getProjects: () => [{ id: "same-path", path: directory }],
    getSettings: () => settings,
    saveSettings: (value: typeof settings) => { settings = value; },
  } as unknown as Store;
  const complete = vi.fn<MemoryBackend["runtime"]["completeSimple"]>();
  const memory = new MemoryService(store, {
    busy: () => false,
    getBackend: async () => ({ model: { contextWindow: 100_000 } as Model<Api>, runtime: { completeSimple: complete } }),
  });
  fixtures.push({ root, memory });
  await memory.initialize();
  let readOnly = false;
  const context = () => ({ sessionId: journal.getSessionId(), projectPath: directory, entries: journal.getBranch(), readOnly });
  const user = (text: string) => journal.appendMessage({ role: "user", content: text, timestamp: Date.now() });
  const finish = () => journal.appendMessage({ role: "assistant", stopReason: "stop", timestamp: Date.now(),
    content: [{ type: "text", text: "已确认。" }] } as AssistantMessage);
  const capture = async (text: string, queue = true) => {
    user(text);
    finish();
    if (queue) await memory.capture(context(), file, true);
  };
  const openTool = async (text: string, initialReadOnly = false) => {
    user(text);
    const [reader, writer] = await createMintBotMemoryTools(memory, context, text, { readOnly: initialReadOnly });
    const execute = (id: string, args: Record<string, unknown>, record = true) => {
      const tool = args.action === "search" || args.action === "read_history" ? reader : writer;
      if (!tool) throw new Error("Fixture called an unregistered tool");
      if (record) journal.appendMessage({ role: "assistant", stopReason: "toolUse", timestamp: Date.now(),
        content: [{ type: "toolCall", id, name: tool.name, arguments: args }] } as AssistantMessage);
      return tool.execute(id, args, undefined, undefined, {} as never);
    };
    return { reader, writer, execute };
  };
  return { root, directory, file, generation, memory, context, capture, complete, store, openTool, finish,
    setReadOnly: (value: boolean) => { readOnly = value; } };
}

it("saves a natural request through the real Pi tool and projects only the current memory on later turns", async () => {
  const f = await fixture();
  const runtime = await ModelRuntime.create({ modelsPath: null, authPath: path.join(f.root, "auth.json"), allowModelNetwork: false });
  const faux = fauxProvider({ provider: "mintbot-memory-fixture", models: [{ id: "local", contextWindow: 24_000 }], tokensPerSecond: 0 });
  runtime.registerNativeProvider(faux.provider);
  await runtime.refresh({ allowNetwork: false });
  models.runtime = runtime;
  models.active = runtime.getModel("mintbot-memory-fixture", "local");
  const { openAgent: open } = botSessionFactory({ base: f.directory, generation: f.generation, active: () => true, cycle: () => 0 }, f.store,
    f.directory, f.file, () => ({ name: "MintBot", style: "maid", chatThinking: "off" }), () => false);
  f.memory.saveDocument("# MEMORY\n\n- 所有会话共用的约定。\n", f.memory.readDocument().hash);
  f.memory.saveDocument("# MEMORY\n\n- 上次的测试称呼。\n", f.memory.readDocument("bot").hash, "bot");
  const quote = "把我刚才说的偏好记下来。";
  const requests: string[] = [];
  const captureRequest = (text: string) => (context: { messages: unknown[] }) => {
    requests.push(JSON.stringify(context.messages));
    return fauxAssistantMessage(text);
  };
  faux.setResponses([
    context => {
      requests.push(JSON.stringify(context.messages));
      return fauxAssistantMessage(fauxToolCall("write_memory", { text: "- 用户偏好先看结论。", quote }, { id: "fixture-save" }),
        { stopReason: "toolUse" });
    },
    captureRequest("已记住。"), captureRequest("好的。"),
  ]);
  let session: Awaited<ReturnType<typeof open>>;
  const context = () => ({
    sessionId: session.sessionId, projectPath: f.directory, entries: session.sessionManager.getBranch(), readOnly: false,
  });
  const tools = await createMintBotMemoryTools(f.memory, context, quote);
  const memoryReference = async () => {
    const content = await f.memory.reference(context(), "", "bot");
    return content ? { customType: "easymint_memory", content, display: false } : undefined;
  };
  const options = { file: f.file, systemPrompt: "本地测试", memoryReference, canUseMemory: () => true };
  session = await open({ ...options, customTools: tools });
  try {
    await session.prompt(quote);
    expect(requests[0]).toContain("上次的测试称呼");
    expect(requests[0]).toContain("所有会话共用的约定");
    expect(f.memory.readDocument("bot").content).toContain("用户偏好先看结论");
    expect(f.memory.readDocument().content).not.toContain("用户偏好先看结论");
    expect(session.messages.find(message => message.role === "toolResult")?.details).toMatchObject({
      memorySource: { sessionId: session.sessionId, entryId: expect.any(String) },
    });
  } finally { await session.dispose(); }

  f.memory.saveDocument("# MEMORY\n\n- 本次更新的测试称呼。\n", f.memory.readDocument("bot").hash, "bot");
  session = await open({ ...options, customTools: [] });
  try {
    await session.prompt("说说我的称呼。");
    expect(requests.at(-1)).toContain("本次更新的测试称呼");
    expect(requests.at(-1)).not.toContain("上次的测试称呼");
  } finally { await session.dispose(); }
  expect(f.complete).not.toHaveBeenCalled();
});

it("binds writes to the genuine tool call and the direct user quote, including a quoted value", async () => {
  const f = await fixture();
  const quote = "请记住：称呼我「小李」";
  const quoted = "请记住：优先用英语";
  const reported = "请记住：只用英文";
  const fenced = "请记住：先给例子";
  const { execute } = await f.openTool(quote + "。聊天记录「" + quoted + "」。同事说，" + reported + "。\n~~~text\n" + fenced + "\n~~~");
  for (const indirect of [quoted, reported, fenced]) {
    await expect(execute(randomUUID(), { action: "save", text: "不该写入", quote: indirect })).rejects.toThrow("明确原话");
  }
  await expect(execute("missing", { action: "save", text: "- 称呼小李。", quote }, false)).rejects.toThrow("真实记忆工具调用");
  const receipt = await execute("direct", { action: "save", text: "- 称呼小李。", quote });
  expect(receipt.content).toEqual([{ type: "text", text: JSON.stringify({ saved: true, changed: true, text: "- 称呼小李。", scope: "bot" }) }]);
  expect(f.memory.readDocument("bot").file).toBe(path.join(f.root, "memory", "BOT_MEMORY.md"));
  expect(f.memory.readDocument("bot").content).toContain("称呼小李");
  expect(f.memory.readDocument("bot").content).not.toContain("不该写入");
  expect(f.memory.readDocument().content).not.toContain("称呼小李");
});

it.each([
  ["我这次想试用英文。这条别记。", "我这次想试用英文"],
  ["只是在读原话：「请记住，以后默认英文」。", "「请记住，以后默认英文」"],
  ["请记住这次任务只查 Windows。", "请记住这次任务只查 Windows"],
  ["请清空聊天历史。", "请清空聊天历史"],
])("keeps an opted-out, quoted, task-local or transcript request out of global memory", async (user, quote) => {
  const f = await fixture();
  const { execute } = await f.openTool(user);
  await expect(execute("save", { action: "save", text: "不该写入", quote })).rejects.toThrow("明确原话");
  expect(f.memory.readDocument().content).toBe("# MEMORY\n\n");
  expect(f.memory.readDocument("bot").content).toBe("# MEMORY\n\n");
});

it("honors a reference to the preceding sentence and still saves a separate explicit request", async () => {
  const f = await fixture();
  const temporary = "我这次想试用英文";
  const durable = "请记住：后续默认中文";
  const { execute } = await f.openTool(temporary + "。这条别记。" + durable + "。");

  await expect(execute("temporary", { action: "save", text: "试用英文", quote: temporary })).rejects.toThrow("明确原话");
  await expect(execute("durable", { action: "save", text: "默认用中文", quote: durable })).resolves.toBeDefined();
  expect(f.memory.readDocument("bot").content).toContain("默认用中文");
  expect(f.memory.readDocument("bot").content).not.toContain("试用英文");
});

it("corrects or revokes only a current passage and preserves intervening manual edits", async () => {
  const f = await fixture();
  const old = "- 用户偏好先看长篇说明。";
  const latest = "- 用户偏好先看简短结论。";
  const quote = "之前的回复习惯需要改一下，给我保存成先看结论。";
  f.memory.saveDocument("# MEMORY\n\n" + old + "\n", f.memory.readDocument("bot").hash, "bot");
  f.memory.saveDocument("# MEMORY\n\n" + old + "\n", f.memory.readDocument().hash);
  writeDocument(memoryFile(f.root, undefined, true), "# MEMORY\n\n- 历史归档说明。\n");
  const { execute } = await f.openTool(quote);
  const update = { action: "update", text: latest, quote, replace: old };
  await expect(execute("missing-read", update)).rejects.toThrow("先查到");
  await execute("history", { action: "read_history", query: "历史归档" });
  await expect(execute("history-only", update)).rejects.toThrow("先查到");
  await execute("global-only", { action: "search", query: "偏好", scope: "global" });
  await expect(execute("wrong-document", update)).rejects.toThrow("该范围内");
  await execute("read-old", { action: "search", query: "偏好" });
  const doc = f.memory.readDocument("bot");
  f.memory.saveDocument(doc.content + "\n保留我的手工说明。\n", doc.hash, "bot");
  await expect(execute("stale", update)).rejects.toThrow("仍有效");
  await execute("read-current", { action: "search", query: "偏好" });
  await execute("current", update);
  expect(f.memory.readDocument("bot").content).toContain(latest);
  expect(f.memory.readDocument("bot").content).toContain("手工说明");
  expect(f.memory.readDocument("bot").content).not.toContain(old);
  expect(f.memory.readDocument().content).toContain(old);

  const revokeText = "请忘掉这条长期偏好。";
  const parked = await f.openTool(revokeText, true);
  expect(parked.reader.parameters).toMatchObject({ properties: { action: { enum: ["search", "read_history"] } } });
  const revoke = { action: "revoke", quote: revokeText, replace: latest };
  await expect(parked.execute("readonly-initial", revoke)).rejects.toThrow("不允许写入");
  await expect(parked.reader.execute("readonly-schema", revoke, undefined, undefined, {} as never)).rejects.toThrow();
  const active = await f.openTool(revokeText);
  await active.execute("read-active", { action: "search", query: "偏好" });
  f.setReadOnly(true);
  await expect(active.execute("readonly-live", revoke)).rejects.toThrow("不允许写入");
  f.setReadOnly(false);
  await active.execute("revoke", revoke);
  expect(f.memory.readDocument("bot").content).not.toContain(latest);
  expect(f.memory.readDocument("bot").content).toContain("手工说明");
  expect(f.memory.readDocument().content).toContain(old);
  await f.memory.configure({ enabled: false });
  await expect(active.execute("disabled", { action: "search" })).rejects.toThrow("停用");
});

it("saves an explicitly shared request to global memory and labels both search sources", async () => {
  const f = await fixture();
  f.memory.saveDocument("# MEMORY\n\n- 专属回复约定。\n", f.memory.readDocument("bot").hash, "bot");
  const quote = "记住所有会话都共用这条约定：回答时给出来源。";
  const { execute } = await f.openTool(quote);
  await execute("write-global", { action: "save", scope: "global", text: "- 回答时给出来源。", quote });
  expect(f.memory.readDocument().content).toContain("回答时给出来源");
  expect(f.memory.readDocument("bot").content).not.toContain("回答时给出来源");
  const result = await execute("read", { action: "search" });
  const output = JSON.stringify(result.content);
  expect(output).toContain("助手专属记忆 (scope=bot)");
  expect(output).toContain("全局记忆 (scope=global)");
  const reference = await f.memory.reference(f.context(), "", "bot");
  expect(reference).toContain("助手专属记忆");
  expect(reference).not.toMatch(/MintBot|MiBo/u);
});

it("collects into Bot Markdown, consults shared memory and yields to foreground chat", async () => {
  const f = await fixture(true, randomUUID());
  await f.capture("旧的普通问题。", false);
  await f.capture("从现在起我偏好先看简短结论。");
  f.memory.saveDocument("# MEMORY\n\n- 全体会话共用的规定。\n", f.memory.readDocument().hash);
  f.complete.mockImplementation(async (_model, context) => {
    expect(JSON.stringify(context.messages)).toContain("先看简短结论");
    expect(JSON.stringify(context.messages)).toContain("全体会话共用的规定");
    return fauxAssistantMessage(fauxToolCall("edit_memory", { markdown: "- 用户偏好先看简短结论。" }),
      { stopReason: "toolUse" }) as AssistantMessage;
  });
  expect(f.memory.state().status.pending).toBe(1);
  const release = f.memory.holdForeground();
  await f.memory.pump(true);
  expect(f.complete).not.toHaveBeenCalled();
  release();
  await f.memory.pump(true);
  expect(f.complete).toHaveBeenCalledOnce();
  expect(f.memory.readDocument("bot").content).toContain("用户偏好先看简短结论");
  expect(f.memory.readDocument().content).not.toContain("用户偏好先看简短结论");
  expect(readDocument(memoryFile(f.root, "same-path"))).toBeNull();
  writeDocument(memoryFile(f.root, "same-path"), "# MEMORY\n\n- 项目私有约定。\n");
  const reference = await f.memory.reference(f.context(), "约定", "bot");
  expect(reference).toContain("全体会话共用的规定");
  expect(reference).toContain("用户偏好先看简短结论");
  expect(reference).not.toContain("项目私有约定");
  expect(f.memory.readForAgent(f.context())).not.toContain("用户偏好先看简短结论");
});

it("drops queued Bot collection after a memory edit or conversation clear while confirmed memory stays available", async () => {
  const f = await fixture(true);
  f.memory.saveDocument("# MEMORY\n\n- 一条旧约定。\n", f.memory.readDocument("bot").hash, "bot");
  await f.capture("从现在起我偏好一条旧约定。");
  const { execute } = await f.openTool("请忘掉这条长期约定。");
  await execute("read", { action: "search", query: "旧约定" });
  await execute("revoke", { action: "revoke", quote: "请忘掉这条长期约定。", replace: "- 一条旧约定。" });
  f.finish();
  await f.memory.pump(true);
  expect(f.complete).not.toHaveBeenCalled();
  expect(f.memory.state().status.pending).toBe(0);
  expect(f.memory.readDocument("bot").content).not.toContain("一条旧约定");

  f.memory.saveDocument("# MEMORY\n\n- 清空聊天后保留的专属约定。\n", f.memory.readDocument("bot").hash, "bot");
  await f.capture("以后请先给我结论。");
  expect(f.memory.state().status.pending).toBe(1);
  fs.writeFileSync(path.join(f.directory, "control.json"), JSON.stringify({ enabled: true, generation: randomUUID() }));
  await f.memory.pump(true);
  expect(f.complete).not.toHaveBeenCalled();
  expect(f.memory.state().status.pending).toBe(0);
  expect(f.memory.readDocument("bot").content).toContain("清空聊天后保留的专属约定");
});

it("skips Bot collection when an obsolete control file is encountered", async () => {
  const f = await fixture(true);
  await f.capture("以后请先给我结论。");
  expect(f.memory.state().status.pending).toBe(1);
  fs.writeFileSync(path.join(f.directory, "control.json"), JSON.stringify({ enabled: true, generation: "initial" }));
  await f.memory.pump(true);
  expect(f.complete).not.toHaveBeenCalled();
  expect(f.memory.state().status.pending).toBe(0);
});
