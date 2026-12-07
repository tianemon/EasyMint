import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { AgentSession, ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import { getCurrentSystemMessage, getCurrentTools, getSystemMessageText } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider, fauxThinking, fauxToolCall, type FauxResponseFactory } from "@earendil-works/pi-ai/providers/faux";
import type { BotHost } from "./mintbot-lifecycle";
import {seedLegacyPublication} from "./__fixtures__/mintbot-published-history";
import { MintBotHandoff } from "./mintbot-handoff";
import { MintBotInputs } from "./mintbot-inputs";
import { botSessionFile, botTaskFile } from "./mintbot-generation";
import { MintBotFollowUps } from "./mintbot-follow-ups";
import { MintBotTimeline } from "./mintbot-timeline";
import { beginMintBotEvent, mintBotReactionType, mintBotTaskEventMessage, readMintBotEventDisposition, readMintBotReaction, recordMintBotEventDisposition } from "./mintbot-event-journal";
import type { MintBotRoleSnapshot, MintBotTopicSummary, MintBotTopicView, MintBotView } from "../../shared/mintbot";
import { MintBotTopics } from "./mintbot-topics";
import { MemoryService } from "./memory/service";
import type { MemoryBackend } from "./memory/background";
import { ScheduledTasks, type RunScheduledChat } from "./schedule/service";

const fixtureGeneration = randomUUID();

it("does not count a queued turn's visible acknowledgement as a final answer", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "mibo-history-reply-boundary-"));
  vi.useFakeTimers({ toFake: ["Date"] });
  const start = Date.parse("2026-12-06T01:00:00Z"), firstId = randomUUID(), followupId = randomUUID();
  const file = botSessionFile(root, fixtureGeneration);
  const inputs = new MintBotInputs(root, fixtureGeneration);
  const ledger = new MintBotHandoff(botTaskFile(root, fixtureGeneration), () => {});
  const journal = SessionManager.create(root, root);
  journal.setSessionFile(file);
  try {
    vi.setSystemTime(start);
    inputs.accept({ id: firstId, text: "核对报告。", files: [] });
    inputs.claimNext();
    journal.appendCustomEntry("mintbot-input", firstId);
    journal.appendMessage({ role: "user", content: "核对报告。", timestamp: Date.now() });
    vi.setSystemTime(start + 100);
    journal.appendMessage(fauxAssistantMessage([{ type: "text", text: "我先核对。" }, fauxToolCall("read", { path: "fixture" })], { stopReason: "toolUse" }));
    vi.setSystemTime(start + 200);
    inputs.accept({ id: followupId, text: "结论出来了吗？", files: [] });
    vi.setSystemTime(start + 300);
    journal.appendMessage(fauxAssistantMessage("报告符合要求。"));
    journal.appendCustomEntry("mintbot-input-end", firstId);
    inputs.finish(firstId, "done");
    const tool = await new MintBotTimeline(file, root, fixtureGeneration, inputs, ledger).tool(followupId, start + 200, 0, () => {});
    const result = await tool.execute("probe-latest", { action: "latest" }, undefined, undefined, {} as never);
    const latest = JSON.parse((result.content[0] as { text: string }).text);
    expect(latest.messages.map((message: { text: string }) => message.text)).toEqual(["核对报告。", "我先核对。"]);
    expect(latest.answered).toBe(false);
  } finally {
    vi.useRealTimers();
    rmSync(root, { recursive: true, force: true });
  }
});

const fixture = vi.hoisted(() => ({
  model: undefined as ReturnType<ReturnType<typeof fauxProvider>["getModel"]>,
  models: undefined as ModelRuntime | undefined,
  handlers: new Map<string, (event: { sender: unknown; senderFrame: unknown }, ...args: unknown[]) => unknown>(),
  pause: undefined as undefined | ((retire: boolean) => Promise<void>),
  resume: undefined as undefined | (() => void),
  fetchPage: undefined as undefined | ((url: string) => Promise<string>),
  onChange: undefined as (() => void) | undefined,
}));

vi.mock("electron", async () => {
  const { EventEmitter: Emitter } = await import("node:events");
  class TestWindow extends Emitter {
    id = 2;
    webContents = Object.assign(new Emitter(), {
      id: 2, isDestroyed: () => false, setWindowOpenHandler: () => {},
      send(channel: string) { if (channel === "mintbot:changed") fixture.onChange?.(); },
    });
    isDestroyed = () => false;
    loadURL = async () => {};
    setTitle = () => {};
    show = () => {};
    removeMenu = () => {};
    destroy = () => {};
    static getAllWindows = () => [];
    static fromWebContents = (sender: { owner?: unknown }) => sender.owner;
  }
  return { app: { once: () => {}, removeListener: () => {}, isPackaged: false }, BrowserWindow: TestWindow, dialog: {}, shell: {} };
});

vi.mock("./mintbot-lifecycle", () => ({
  registerBotHost(base: string, create: (host: BotHost) => { pause(retire: boolean): Promise<void>; resume(): void }) {
    mkdirSync(path.dirname(botTaskFile(base, fixtureGeneration)), { recursive: true });
    const control = path.join(base, "control.json");
    if (!existsSync(control)) writeFileSync(control, JSON.stringify({ enabled: true, generation: fixtureGeneration }));
    const host = {
      base, generation: fixtureGeneration, cycle: () => 0, active: () => true, registerBotWindow: () => {},
      handle(name: string, fn: (event: {sender: unknown;senderFrame: unknown}, ...args: unknown[]) => unknown) {
        fixture.handlers.set(name, fn);
      },
    } as unknown as BotHost;
    const runtime = create(host);
    fixture.pause = runtime.pause;
    fixture.resume = runtime.resume;
  },
}));
vi.mock("./pi-init", () => ({ getActiveModel: async () => fixture.model, getModelRuntime: async () => fixture.models }));
vi.mock("./window-manager", () => ({ getWindowProjectId: () => undefined }));
vi.mock("./builtin-mcp", () => ({ createWebTools: async () => fixture.fetchPage ? [{
  name: "web_fetch", label: "Fixture webpage", description: "Returns a local test document",
  parameters: { type: "object", required: ["url"], properties: { url: { type: "string" } } },
  async execute(_id: string, { url }: { url: string }) {
    return { content: [{ type: "text", text: await fixture.fetchPage!(url) }] };
  },
}] : [] }));
vi.mock("./ipc-broadcast", () => ({ broadcast: () => {} }));

function fixtureIpc() {
  const owner = Object.assign(new EventEmitter(), { id: 1, webContents: Object.assign(new EventEmitter(), { isDestroyed: () => false }) });
  const frame = {};
  const event = { sender: { id: 2, owner, mainFrame: frame }, senderFrame: frame };
  return async (name: string, ...args: unknown[]) => {
    const input = args[0];
    if (name === "send" && input && typeof input === "object" && !("boundary" in input)) {
      const { generation, sequence } = await fixture.handlers.get("mintbot:view")!(event) as MintBotView;
      args[0] = { ...input, boundary: { generation, sequence } };
    }
    return fixture.handlers.get("mintbot:" + name)!(event, ...args);
  };
}

function gate() {
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  return { ready, release };
}

function toolNames(context: Parameters<FauxResponseFactory>[0]) {
  return getCurrentTools(context.messages).map(tool => tool.name).sort();
}

async function openTopicFixture(home:string, schedules?: ScheduledTasks, completeMemory?: MemoryBackend["runtime"]["completeSimple"]) {
  vi.stubEnv("EASYMINT_HOME",home);
  vi.stubEnv("PI_CODING_AGENT_DIR",path.join(home,"agent"));
  const runtime=await ModelRuntime.create({modelsPath:null,authPath:path.join(home,"auth.json"),allowModelNetwork:false});
  const faux=fauxProvider({provider:"mibo-topic-fixture",models:[{id:"local",contextWindow:64000,maxTokens:800}],tokensPerSecond:0});
  runtime.registerNativeProvider(faux.provider);await runtime.refresh({allowNetwork:false});
  fixture.models=runtime;fixture.model=faux.getModel();
  const {registerMintBot}=await import("./__fixtures__/mintbot-test-host");
  const store = { getSettings: () => completeMemory ? { memory: { enabled: true, background: true } } : {},
    getDataDir: () => home, getProjects: () => [] } as unknown as Parameters<typeof registerMintBot>[0];
  const memory = completeMemory && new MemoryService(store, { busy: () => false,
    getBackend: async () => ({ model: faux.getModel(), runtime: { completeSimple: completeMemory } }) });
  await memory?.initialize();
  const runScheduled = registerMintBot(store,
    {} as Parameters<typeof registerMintBot>[1],{list:()=>[],get:()=>undefined} as unknown as Parameters<typeof registerMintBot>[2],
    { memory } as Parameters<typeof registerMintBot>[3],"http://localhost:5173","/preload", undefined, schedules);
  const ipc = fixtureIpc();
  await ipc("open",undefined);
  const base=path.join(home,"mintbot");
  return {ipc,faux,base,memory,runScheduled,inputs:new MintBotInputs(base, fixtureGeneration),ledger:new MintBotHandoff(botTaskFile(base, fixtureGeneration),()=>{})};
}

it("publishes a timed reminder in MiBo's original Pi conversation after the current reply", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "mibo-schedule-reminder-"));
  const busy = gate(), release = gate();
  const notify = vi.fn();
  let runScheduled: RunScheduledChat;
  const schedules = new ScheduledTasks({
    file: path.join(home, "schedules.sqlite"), notify, changed() {},
    workspace() { throw new Error("This reminder needs no workspace"); },
    execute: (task, run) => runScheduled(task, run),
  });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.parse("2026-12-06T07:59:00Z"));
  try {
    const { ipc, faux, runScheduled: run, inputs } = await openTopicFixture(home, schedules);
    runScheduled = run;
    const view = async () => await ipc("view") as MintBotView;
    const generation = (await view()).generation;
    const boundary = { generation, sequence: 0 };
    const reminder = "四点到了，记得联系印厂。";
    let chatTools: string[];
    faux.setResponses([
      context => {
        chatTools = toolNames(context);
        return fauxAssistantMessage(fauxToolCall("create_scheduled_task", {
          title: "联系印厂", instructions: "提醒我联系印厂。", kind: "reminder", repeat: "once", time: "16:00",
          date: "2026-12-06", timeZone: "Asia/Shanghai",
        }), { stopReason: "toolUse" });
      },
      fauxAssistantMessage("下午四点提醒你联系印厂。"),
      async () => {
        busy.release();
        await release.ready;
        return fauxAssistantMessage("另一件事说完了。");
      },
      context => {
        expect(JSON.stringify(context.messages)).toContain("用户登记的定时提醒已触发");
        expect(toolNames(context)).toEqual(chatTools);
        return fauxAssistantMessage(reminder);
      },
      context => {
        const messages = JSON.stringify(context.messages);
        expect(messages).toContain(reminder);
        expect(messages).not.toContain("用户登记的定时提醒已触发");
        return fauxAssistantMessage("可以，接着聊。");
      },
    ]);
    schedules.start();
    await ipc("send", { text: "下午四点提醒我联系印厂。", boundary });
    await vi.waitFor(() => expect(inputs.pending()).toBe(false));
    const [{ task }] = schedules.list();

    await ipc("send", { text: "先聊聊另一件事。", boundary });
    await busy.ready;
    vi.setSystemTime(task.nextAt!);
    schedules.wake();
    schedules.wake();
    expect(schedules.list()[0].runs).toMatchObject([{ state: "queued", result: null }]);
    expect((await view()).messages.some(message => message.text === reminder)).toBe(false);
    release.release();
    await vi.waitFor(() => expect(schedules.list()[0].runs).toMatchObject([{ state: "completed", result: reminder }]));
    expect((await view()).messages.slice(-2)).toMatchObject([
      { role: "assistant", text: "另一件事说完了。" }, { role: "assistant", text: reminder },
    ]);
    expect(notify).not.toHaveBeenCalled();

    await ipc("send", { text: "继续聊。", boundary });
    await vi.waitFor(async () => expect((await view()).messages.at(-1)?.text).toBe("可以，接着聊。"));
    expect(faux.state.callCount).toBe(5);
  } finally {
    release.release();
    await schedules.close();
    await fixture.pause?.(true);
    fixture.pause = undefined;
    fixture.handlers.clear();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});

it("wakes the original Pi session with the chat tools and delivers scheduled reactions to the originating message", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "mibo-scheduled-reaction-"));
  const notify = vi.fn();
  let execute: RunScheduledChat;
  const schedules = new ScheduledTasks({
    file: path.join(home, "schedules.sqlite"), notify, changed() {},
    workspace() { throw new Error("This plan uses the original chat"); },
    execute: (task, run) => execute(task, run),
  });
  const at = Date.parse("2026-12-06T01:00:00Z");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(at - 60_000);
  fixture.fetchPage = async () => "本地测试页面";
  try {
    const { ipc, faux, base, inputs, runScheduled } = await openTopicFixture(home, schedules);
    execute = runScheduled;
    const view = async () => await ipc("view") as MintBotView;
    const generation = (await view()).generation;
    const boundary = { generation, sequence: 0 };
    const requestId = randomUUID();
    const file = botSessionFile(base, fixtureGeneration);
    let chatTools: string[];
    const react = (emoji: string) => fauxAssistantMessage(fauxToolCall("react_to_message", { emoji }), { stopReason: "toolUse" });
    // Pi converts a custom input to user-role text at the provider boundary.
    const wakeText = (context: Parameters<FauxResponseFactory>[0]) => context.messages.flatMap(message =>
      message.role === "user" && Array.isArray(message.content)
        ? message.content.flatMap(part => part.type === "text" && part.text.startsWith("[系统消息]-[定时任务]") ? [part.text] : [])
        : []);
    const assertWake = (context: Parameters<FauxResponseFactory>[0], important = true) => {
      const tools = important ? [...chatTools, "mark_important_update"].sort() : chatTools;
      expect(toolNames(context)).toEqual(tools);
      const event = wakeText(context);
      expect(event).toHaveLength(1);
      expect(event[0]).toContain(planId);
      return event[0];
    };
    faux.setResponses([
      context => {
        chatTools = toolNames(context);
        expect(chatTools).toEqual(expect.arrayContaining(["create_scheduled_task", "read_scheduled_tasks",
          "update_scheduled_task", "mintbot_follow_up", "react_to_message", "project_session_read", "web_fetch"]));
        return fauxAssistantMessage(fauxToolCall("create_scheduled_task", {
          title: "给原消息贴表情", instructions: "给登记计划的消息贴一个表情。", kind: "agent",
          repeat: "once", date: "2026-12-06", timeZone: "Asia/Shanghai", time: "09:00", newSession: false,
        }), { stopReason: "toolUse" });
      },
      fauxAssistantMessage("九点给这条消息贴表情。"),
      fauxAssistantMessage("这件事也可以。"),
      context => {
        const wake = assertWake(context);
        expect(wake).toContain("2026-12-06 09:00（Asia/Shanghai）");
        return fauxAssistantMessage(fauxToolCall("read_scheduled_tasks", { id: planId }), { stopReason: "toolUse" });
      },
      context => {
        const result = context.messages.at(-1);
        const body = result?.role === "toolResult" ? result.content.find(block => block.type === "text")?.text : undefined;
        expect(JSON.parse(body ?? "{}")).toMatchObject({ id: planId, latest: { state: "running" } });
        return react("😺");
      },
      context => {
        const wake = assertWake(context);
        expect(wake).toContain("上一次同一计划的结果");
        expect(wake).toContain("😺");
        return react("🎉");
      },
      context => { assertWake(context, false); return react("✅"); },
      context => {
        expect(toolNames(context)).toEqual(chatTools);
        expect(wakeText(context)).toEqual([]);
        return fauxAssistantMessage("可以接着聊。");
      },
    ]);
    schedules.start();
    await ipc("send", { text: "九点给这条消息贴一个表情。", requestId, boundary });
    await vi.waitFor(() => expect(inputs.pending()).toBe(false));
    const { task } = schedules.list()[0];
    const planId = task.id;
    const sessionId = SessionManager.open(file, base).getSessionId();
    await ipc("send", { text: "先聊另一件事。", boundary });
    await vi.waitFor(() => expect(inputs.pending()).toBe(false));

    vi.setSystemTime(at);
    schedules.wake();
    await vi.waitFor(() => expect(schedules.read(planId, generation)?.runs[0]).toMatchObject({ state: "completed", result: "😺" }));
    expect((await view()).messages.map(message => message.reaction)).toEqual(["😺", undefined, undefined, undefined]);
    expect((await view()).replyCount).toBe(3);

    schedules.runNow(planId);
    await vi.waitFor(() => expect(schedules.read(planId, generation)?.runs[0]).toMatchObject({ state: "completed", result: "🎉" }));
    expect((await view()).messages[0]).toMatchObject({ requestId, reaction: "🎉" });
    expect((await view()).replyCount).toBe(4);

    schedules.patch(planId, { notification: "none" }, generation);
    schedules.runNow(planId);
    await vi.waitFor(() => expect(schedules.read(planId, generation)?.runs[0]).toMatchObject({ state: "completed", result: "✅" }));
    expect((await view()).messages[0]).toMatchObject({ requestId, reaction: "🎉" });
    expect((await view()).replyCount).toBe(4);
    expect(notify).not.toHaveBeenCalled();

    await ipc("send", { text: "继续聊。", boundary });
    await vi.waitFor(async () => expect((await view()).messages.at(-1)?.text).toBe("可以接着聊。"));
    const reopened = SessionManager.open(file, base);
    expect(reopened.getSessionId()).toBe(sessionId);
    const receipts = reopened.getBranch().filter(entry => entry.type === "custom_message" && entry.customType === "mintbot-scheduled");
    expect(receipts).toMatchObject(Array.from({ length: 3 }, () => ({ display: false, details: { planId } })));
    expect(JSON.stringify(receipts)).not.toContain("上一次同一计划的结果");
    expect(reopened.getBranch().flatMap(entry => readMintBotReaction(entry) ?? [])).toEqual([
      { requestId, emoji: "😺" }, { requestId, emoji: "🎉" },
    ]);
  } finally {
    await schedules.close();
    await fixture.pause?.(true);
    fixture.pause = undefined;
    fixture.handlers.clear();
    fixture.fetchPage = undefined;
    vi.useRealTimers();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
}, 15_000);

it("keeps explicit follow-up checks quiet until there is progress, and delivers after the current reply", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "mibo-follow-up-roundtrip-"));
  const fetching = gate(), releaseFetch = gate(), foreground = gate(), finishForeground = gate();
  const url = "https://example.test/releases", unchanged = "当前发行说明仍未列出目标量化。", progress = "新版支持导入目标量化的两个分片。";
  const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) => fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
  vi.useFakeTimers({ toFake: ["Date"] });
  fixture.fetchPage = async () => unchanged;
  try {
    const { ipc, faux, base, inputs } = await openTopicFixture(home);
    const view = async () => await ipc("view") as MintBotView;
    const topicId = randomUUID();
    inputs.topics.record(topicId, { id: "watch-topic", title: "Strata 的量化兼容性" }, []);
    const boundary = { generation: (await view()).generation, sequence: 0, topicId };
    const ack = "我会留意 Strata 对这份量化的支持。";
    faux.setResponses([
      call("mintbot_follow_up", { action: "record", title: "Strata 格式支持", condition: "确认能否直接导入现有量化分片。", sources: [url] }),
      fauxAssistantMessage(ack),
      call("web_fetch", { url }),
      call("record_follow_up_check", { kind: "unchanged", summary: unchanged, evidence: [{ url, excerpt: unchanged }] }),
    ]);
    await ipc("send", { text: "等 Strata 确定支持我已有的量化时告诉我。", boundary });
    await vi.waitFor(async () => expect((await view()).messages.at(-1)?.text).toBe(ack));
    await vi.waitFor(() => expect(inputs.followUps.list()[0]?.verified?.summary).toBe(unchanged));
    const watch = inputs.followUps.list()[0]!;
    expect(faux.state.callCount).toBe(4);
    expect((await view()).messages.filter(message => message.role === "assistant").map(message => message.text)).toEqual([ack]);
    expect(readFileSync(botSessionFile(base, fixtureGeneration), "utf8")).not.toContain(unchanged);

    const asked = "刚查过发布说明，目标量化暂时没有新的支持证据。";
    faux.setResponses([context => {
      const messages = JSON.stringify(context.messages);
      expect(messages).toContain("后台关注核查（供本轮参考）");
      expect(messages).toContain(unchanged);
      return call("mintbot_follow_up", { action: "read", id: watch.id });
    }, context => {
      expect(JSON.stringify(context.messages)).toContain(unchanged);
      return fauxAssistantMessage(asked);
    }]);
    await ipc("send", { text: "之前那条最近查过吗？", boundary });
    await vi.waitFor(async () => expect((await view()).messages.at(-1)?.text).toBe(asked));
    await vi.waitFor(async () => expect((await view()).busy).toBe(false));

    fixture.fetchPage = async () => { fetching.release(); await releaseFetch.ready; return progress; };
    const unrelated = "我们继续聊别的话题。";
    const report = "之前你问的 Strata 有进展了。发布说明确认可以导入这两个分片。";
    faux.setResponses([
      call("web_fetch", { url }),
      async context => {
        expect(JSON.stringify(context.messages)).not.toContain("后台关注核查（供本轮参考）");
        foreground.release();
        await finishForeground.ready;
        return fauxAssistantMessage(unrelated);
      },
      call("record_follow_up_check", { kind: "progress", summary: progress, fact: "两份分片可以导入", complete: true,
        evidence: [{ url, excerpt: progress }] }),
      context => {
        expect(JSON.stringify(context.messages)).toContain(progress);
        expect(getCurrentTools(context.messages).map(tool => tool.name)).toEqual(["note_follow_up"]);
        return fauxAssistantMessage(report);
      },
    ]);
    vi.setSystemTime(new Date(watch.nextAt! + 1000));
    fixture.resume!();
    await fetching.ready;
    await ipc("send", { text: "中午好，聊聊别的吧。" });
    await foreground.ready;
    releaseFetch.release();
    await vi.waitFor(() => expect(inputs.followUps.read(watch.id)?.notice?.state).toBe("ready"));
    expect((await view()).messages.some(message => message.text === report)).toBe(false);
    finishForeground.release();
    await vi.waitFor(async () => expect((await view()).messages.at(-1)?.text).toBe(report));
    expect((await view()).messages.filter(message => message.role === "assistant").map(message => message.text))
      .toEqual([ack, asked, unrelated, report]);
    expect(inputs.followUps.read(watch.id)).toMatchObject({ closed: true, lastReported: { fact: "两份分片可以导入" } });
    expect(readFileSync(botSessionFile(base, fixtureGeneration), "utf8")).not.toContain(progress);

    await fixture.pause!(true);
    const reopened = await openTopicFixture(home);
    await vi.waitFor(async () => {
      const history = await reopened.ipc("view") as MintBotView;
      expect(history.messages.filter(message => message.text === report)).toHaveLength(1);
    });
    expect(reopened.faux.state.callCount).toBe(0);
    const nextReply = "我们继续聊之前的话题。";
    reopened.faux.setResponses([context => {
      const tools = getCurrentTools(context.messages).map(tool => tool.name);
      expect(tools).toContain("mintbot_follow_up");
      expect(tools).not.toContain("note_follow_up");
      expect(getSystemMessageText(getCurrentSystemMessage(context.messages)!)).not.toContain("当前是后台关注取得新证据后的回报");
      expect(JSON.stringify(context.messages)).not.toContain(progress);
      return fauxAssistantMessage(nextReply);
    }]);
    await reopened.ipc("send", { text: "回到刚才那个话题吧。" });
    await vi.waitFor(async () => expect((await reopened.ipc("view") as MintBotView).messages.at(-1)?.text).toBe(nextReply));
  } finally {
    releaseFetch.release();
    finishForeground.release();
    await fixture.pause?.(true);
    fixture.fetchPage = undefined;
    vi.useRealTimers();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
}, 10_000);

it("finds a short-term research lead in memory, checks it twice in one online period, and delivers real progress once", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "mibo-memory-research-"));
  const hour = 3_600_000;
  const opened = new Date(2026, 11, 6, 8).getTime();
  const question = "Strata 是否支持导入我已下载的量化分片？";
  const source = "https://example.test/strata/releases";
  const unchanged = "当前官方说明暂未列出目标量化。";
  const supported = "当前发行说明确认能直接导入目标量化分片。";
  const answer = "之前那份量化可以试了，Strata 已明确支持直接导入。";
  const completeMemory = vi.fn<MemoryBackend["runtime"]["completeSimple"]>(async (_model, context) => {
    expect(context.tools?.map(tool => tool.name)).toContain("note_for_research");
    expect(JSON.stringify(context.messages)).toContain("如果支持，我就复用现有文件");
    return fauxAssistantMessage(fauxToolCall("note_for_research", {
      action: "track", round: 1, title: "Strata 量化导入", condition: question,
      baseline: "已下载分片，尚未核实兼容性。", decision: "决定能否复用现有分片。", sources: [source],
    }), { stopReason: "toolUse" });
  });
  let memory: MemoryService | undefined;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(opened);
  try {
    const f = await openTopicFixture(home, undefined, completeMemory);
    const { ipc, faux, inputs, base } = f;
    memory = f.memory!;
    const view = async () => await ipc("view") as MintBotView;
    const voice = "这要看官方发行说明里的支持范围。";
    const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) => fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
    await ipc("save-profile", { preferences: { automaticFollowUps: true } });
    faux.setResponses([context => {
      const watch = getCurrentTools(context.messages).find(tool => tool.name === "mintbot_follow_up")!;
      expect(watch.parameters).not.toMatchObject({ properties: { action: { enum: expect.arrayContaining(["observe"]) } } });
      return fauxAssistantMessage(voice);
    }]);
    await ipc("send", { text: "我想试 Strata，还不知道这个量化能不能导入。如果支持，我就复用现有文件。" });
    await vi.waitFor(async () => expect((await view()).messages.at(-1)?.text).toBe(voice));
    await vi.waitFor(() => expect(inputs.pending()).toBe(false));
    expect(inputs.followUps.list()).toEqual([]);
    vi.setSystemTime(opened + hour - 1);
    await memory.pump();
    expect(completeMemory).not.toHaveBeenCalled();

    fixture.fetchPage = async () => unchanged;
    faux.setResponses([call("web_fetch", { url: source }),
      call("record_follow_up_check", { kind: "unchanged", summary: unchanged, evidence: [{ url: source, excerpt: unchanged }] })]);
    vi.setSystemTime(opened + hour);
    await memory.pump();
    await vi.waitFor(() => expect(completeMemory).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(inputs.followUps.list()[0]).toMatchObject({ condition: question,
      sourceRef: expect.stringContaining("pi/"), verified: { summary: unchanged } }));
    expect((await view()).messages.at(-1)?.text).toBe(voice);

    fixture.fetchPage = async () => supported;
    faux.setResponses([call("web_fetch", { url: source }), call("record_follow_up_check", {
      kind: "progress", summary: supported, fact: "官方明确支持目标量化", complete: true,
      evidence: [{ url: source, excerpt: supported }],
    }), context => {
      expect(JSON.stringify(context.messages)).toContain(supported);
      return fauxAssistantMessage(answer);
    }]);
    vi.setSystemTime(opened + 7 * hour + 500);
    fixture.resume?.();
    await vi.waitFor(async () => expect((await view()).messages.at(-1)?.text).toBe(answer));
    expect(inputs.followUps.list()[0]).toMatchObject({ closed: true, lastReported: { fact: "官方明确支持目标量化" } });
    fixture.resume?.();
    expect((await view()).messages.filter(message => message.text === answer)).toHaveLength(1);
    expect(readFileSync(botSessionFile(base, fixtureGeneration), "utf8")).not.toContain(supported);
    vi.setSystemTime(opened + 8 * hour);
    await memory.pump();
    expect(completeMemory).toHaveBeenCalledOnce();
  } finally {
    await fixture.pause?.(true);
    await memory?.close();
    fixture.fetchPage = undefined;
    fixture.handlers.clear();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
}, 10_000);

it("saves and updates an explicit follow-up by its returned ID without any confirmation or lookup", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "mibo-direct-follow-up-"));
  try {
    const { ipc, faux, inputs } = await openTopicFixture(home);
    const view = async () => await ipc("view") as MintBotView;
    let id: string;
    const revised = "确认 Windows 上已经支持导入。";
    faux.setResponses([
      fauxAssistantMessage(fauxToolCall("mintbot_follow_up", { action: "record", title: "版本", condition: "核对版本变化。" }), { stopReason: "toolUse" }),
      context => {
        const result = [...context.messages].reverse().find(entry => entry.role === "toolResult");
        const content = result?.role === "toolResult" ? result.content[0] : undefined;
        id = JSON.parse(content?.type === "text" ? content.text : "{}").id;
        expect(id).toBe(inputs.followUps.list()[0]?.id);
        return fauxAssistantMessage("我会留意这个版本。");
      },
      () => fauxAssistantMessage(fauxToolCall("mintbot_follow_up", { action: "update", id, condition: revised }), { stopReason: "toolUse" }),
      fauxAssistantMessage("我改成只留意 Windows 上的支持情况了。"),
      fauxAssistantMessage(fauxToolCall("read_bot_history", { action: "search", query: "版本更新了告诉我" }), { stopReason: "toolUse" }),
      context => {
        const result = [...context.messages].reverse().find(entry => entry.role === "toolResult");
        const content = result?.role === "toolResult" ? result.content[0] : undefined;
        expect(JSON.parse(content?.type === "text" ? content.text : "{}").matches[0].plans).toEqual([{ kind: "follow_up", id }]);
        return fauxAssistantMessage("找到了原来的关注事项。" );
      },
    ]);
    await ipc("send", { text: "版本更新了告诉我。" });
    await vi.waitFor(() => expect(inputs.pending()).toBe(false));
    await ipc("send", { text: "刚才那个关注改一下，只要 Windows 上已经支持导入。" });
    await vi.waitFor(async () => expect((await view()).messages.at(-1)?.text).toBe("我改成只留意 Windows 上的支持情况了。"));
    expect(inputs.followUps.list()).toMatchObject([{ id: id!, condition: revised, version: 2 }]);
    await ipc("send", { text: "回查我们第一次登记那条关注的消息。" });
    await vi.waitFor(async () => expect((await view()).messages.at(-1)?.text).toBe("找到了原来的关注事项。"));
  } finally {
    await fixture.pause?.(true);
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});

it("retries a failed follow-up in the same process and leaves a user-stopped reply closed after restart", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "mibo-follow-up-retry-"));
  const entered = gate(), release = gate();
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  try {
    const { ipc, faux, base, inputs } = await openTopicFixture(home);
    const view = async () => await ipc("view") as MintBotView;
    const stageProgress = (title: string) => {
      const url = "https://example.test/release";
      const item = inputs.followUps.add({ title, condition: "核对公开支持。", sources: [url] }, { requestId: randomUUID(), operation: "fixture" });
      const check = inputs.followUps.claimCheck(item.nextAt!)!;
      expect(inputs.followUps.finishCheck(check, { kind: "progress", summary: title, fact: title, complete: true,
        evidence: [{ url, excerpt: "已核对的原文。" }] }, Date.now())).toBe(true);
      return { item, id: check.checkId };
    };
    const found = stageProgress("待交付的支持信息");
    const reply = "之前关注的功能已经有官方支持。";
    faux.setResponses([
      fauxAssistantMessage("先回答你刚才的话。"),
      fauxAssistantMessage("", { stopReason: "error", errorMessage: "本地模拟一次失败" }),
      context => {
        expect(JSON.stringify(context.messages)).toContain("待交付的支持信息");
        return fauxAssistantMessage(reply);
      },
    ]);
    await ipc("send", { text: "普通聊天。" });
    await vi.waitFor(() => expect(inputs.followUps.read(found.item.id)?.notice).toMatchObject({ id: found.id, state: "ready", failures: 1 }));
    expect((await view()).messages.some(message => message.text === reply)).toBe(false);
    const retryAt = inputs.followUps.read(found.item.id)!.notice!.retryAt!;
    await vi.advanceTimersByTimeAsync(retryAt - Date.now());
    await vi.waitFor(async () => expect((await view()).messages.filter(message => message.text === reply)).toHaveLength(1));
    expect(inputs.followUps.read(found.item.id)).toMatchObject({ closed: true, lastReported: { fact: "待交付的支持信息" } });

    const acknowledged = stageProgress("已发布但回执未写入");
    const acknowledgedReply = "已经发布的回报只应该出现一次。";
    const beforeAcknowledged = faux.state.callCount;
    const failedWrite = vi.spyOn(MintBotFollowUps.prototype, "finishNotice").mockImplementationOnce(() => { throw new Error("本地模拟回执写入失败"); });
    try {
      faux.setResponses([fauxAssistantMessage("先接一下当前消息。"), fauxAssistantMessage(acknowledgedReply)]);
      await ipc("send", { text: "继续验证投递回执。" });
      await vi.waitFor(() => expect(inputs.followUps.read(acknowledged.item.id)?.notice).toMatchObject({ id: acknowledged.id, failures: 1 }));
      const reconcileAt = inputs.followUps.read(acknowledged.item.id)!.notice!.retryAt!;
      await vi.advanceTimersByTimeAsync(reconcileAt - Date.now());
      await vi.waitFor(() => expect(inputs.followUps.read(acknowledged.item.id)?.notice).toBeUndefined());
      expect(faux.state.callCount).toBe(beforeAcknowledged + 2);
      expect((await view()).messages.filter(message => message.text === acknowledgedReply)).toHaveLength(1);
    } finally { failedWrite.mockRestore(); }

    const stopped = stageProgress("停止的回报");
    faux.setResponses([fauxAssistantMessage("接着普通聊天。"), async () => {
      entered.release();
      await release.ready;
      return fauxAssistantMessage("这条回报已被停止。");
    }]);
    await ipc("send", { text: "接着聊。" });
    await vi.advanceTimersByTimeAsync(1);
    await entered.ready;
    await ipc("stop-reply", stopped.id);
    release.release();
    await vi.waitFor(async () => expect((await view()).busy).toBe(false));
    expect(inputs.followUps.read(stopped.item.id)?.notice).toBeUndefined();

    await fixture.pause!(true);
    const reopened = await openTopicFixture(home);
    const history = await reopened.ipc("view") as MintBotView;
    expect(history.messages.filter(message => message.text === reply)).toHaveLength(1);
    expect(history.messages.filter(message => message.text === acknowledgedReply)).toHaveLength(1);
    expect(history.messages.some(message => message.text === "这条回报已被停止。")).toBe(false);
    expect(reopened.faux.state.callCount).toBe(0);
    const journal = SessionManager.open(botSessionFile(base, fixtureGeneration), base).getBranch();
    expect(journal.filter(entry => entry.type === "custom" && entry.customType === "mintbot-follow-up-end"
      && (entry.data as { runId?: string } | undefined)?.runId === found.id)).toHaveLength(1);
  } finally {
    release.release();
    await fixture.pause?.(true);
    vi.useRealTimers();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
}, 12_000);

const topicCall = (id:string,args:Parameters<typeof fauxToolCall>[1]) =>
  fauxAssistantMessage(fauxToolCall("mintbot_topic",args,{id}),{stopReason:"toolUse"});

it("links topic replies to the real main chat, deduplicates retries and recovers a read after compaction", async () => {
  const home=mkdtempSync(path.join(os.tmpdir(),"mibo-topic-roundtrip-"));
  try {
    const {ipc,faux,base,inputs}=await openTopicFixture(home);
    const waitForReply=(text:string)=>vi.waitFor(async()=>{
      const view=await ipc("view") as MintBotView;
      expect(view.busy).toBe(false);
      expect(view.messages.at(-1)?.text).toBe(text);
    });
    const oldAnswer="我们采用蓝杉协议，因为离线设备只接受 8197 端口。";
    const first="我查到了原决定，离线设备只接受 8197 端口。";
    faux.setResponses([topicCall("new",{action:"record",title:"接口选型",state:"completed",summary:"已确定接口方案"}),fauxAssistantMessage(oldAnswer)]);
    await ipc("send",{text:"把接口选型这件事整理一下。"});
    await waitForReply(oldAnswer);
    const [topic]=await ipc("topics") as MintBotTopicSummary[];
    expect(topic).toMatchObject({title:"接口选型",state:"completed"});
    const another=randomUUID();
    inputs.topics.record(another,{id:"fixture",title:"另一件事"},[]);
    faux.setResponses([fauxAssistantMessage("这只是无关聊天。")]);
    await ipc("send",{text:"中午好。"});
    await waitForReply("这只是无关聊天。");
    const file=botSessionFile(base, fixtureGeneration);
    const old=SessionManager.open(file,base);
    old.appendCompaction("选型工作已经记录。",old.getBranch().at(-1)!.id,1200);
    const priorView=await ipc("topic",{topicId:topic.id,historyLimit:80}) as MintBotTopicView;
    expect(priorView.messages.map(row=>row.text)).toEqual(["把接口选型这件事整理一下。",oldAnswer]);

    faux.setResponses([
      context=>{
        const system=getCurrentSystemMessage(context.messages);
        expect(system && getSystemMessageText(system)).toContain(topic.id);
        expect(JSON.stringify(context.messages)).not.toContain("8197");
        return topicCall("lookup",{action:"read",query:"端口"});
      },
      context=>{
        expect(JSON.stringify(context.messages.at(-1)?.content)).toContain("8197");
        return fauxAssistantMessage(first);
      },
    ]);
    const requestId=randomUUID();
    const send=(id:string,topicId:string)=>ipc("send",{requestId:id,text:"继续",boundary:{generation:fixtureGeneration,sequence:0,topicId}});
    await expect(send(requestId,topic.id)).resolves.toBe("accepted");
    await expect(send(requestId,topic.id)).resolves.toBe("accepted");
    await expect(send(requestId,another)).rejects.toThrow("绑定另一个回复入口");
    await waitForReply(first);

    const writeFailure=vi.spyOn(MintBotTopics.prototype,"record").mockImplementationOnce(()=>{throw new Error("主题记录暂时写失败");});
    try {
      faux.setResponses([
        topicCall("record-again",{action:"record",topicId:topic.id}),
        context=>{
          expect(context.messages.at(-1)).toMatchObject({role:"toolResult",isError:true});
          return fauxAssistantMessage("这是你再问一次的回复。");
        },
      ]);
      await send(randomUUID(),topic.id);
      await waitForReply("这是你再问一次的回复。");
    } finally { writeFailure.mockRestore(); }
    faux.setResponses([fauxAssistantMessage("这是另一个主题的回复。")]);
    await send(randomUUID(),another);
    await waitForReply("这是另一个主题的回复。");

    const before=readFileSync(file,"utf8");
    const failure=vi.spyOn(MintBotTopics.prototype,"references").mockImplementationOnce(()=>{throw new Error("主题视图暂时读失败");});
    try { await expect(ipc("topic",{topicId:topic.id,historyLimit:80})).rejects.toThrow("主题视图暂时读失败"); }
    finally { failure.mockRestore(); }
    const main=await ipc("view") as MintBotView;
    expect(main.messages.filter(row=>row.text==="继续").map(row=>row.replyTopic?.id)).toEqual([topic.id,topic.id,another]);
    const result=await ipc("topic",{topicId:topic.id,historyLimit:80}) as MintBotTopicView;
    expect(result.topic).toMatchObject({state:"completed",updatedAt:topic.updatedAt});
    expect(result.messages.map(row=>row.text)).toEqual(["把接口选型这件事整理一下。",oldAnswer,"继续",first,"继续","这是你再问一次的回复。"]);
    expect((await ipc("topic",{topicId:another,historyLimit:80}) as MintBotTopicView).messages.map(row=>row.text))
      .toEqual(["继续","这是另一个主题的回复。"]);
    expect(readFileSync(file,"utf8")).toBe(before);
  } finally {
    await fixture.pause?.(true);fixture.pause=undefined;fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
  }
});

it("keeps obsolete report updates out of a topic after the requirement changes", async () => {
  const home=mkdtempSync(path.join(os.tmpdir(),"mibo-topic-report-version-"));
  const release=gate();
  let claimed=false;
  try {
    const {ipc,faux,inputs,ledger}=await openTopicFixture(home);
    const topicId=randomUUID(), requestId=randomUUID(), taskId=randomUUID();
    inputs.topics.record(topicId,{id:fixtureGeneration,title:"核对导出格式",summary:"等待核对"},[{kind:"request",ref:requestId}]);
    inputs.accept({id:requestId,text:"帮我核对导出格式。",topicId,files:[]});
    inputs.claimNext();inputs.finish(requestId,"done");
    // Resolve the topic from the original request even without a separate task link.
    const run={id:taskId,runId:taskId,revision:1,kind:"research" as const,title:"导出格式",instruction:"核对两种格式",requestId,state:"running" as const};
    ledger.record(run);
    faux.setResponses([
      topicCall("old-progress",{action:"record",topicId,state:"completed",summary:"旧版核对已经完成"}),
      async ()=>{claimed=true;await release.ready;return fauxAssistantMessage("旧版核对答复。");},
    ]);
    ledger.transition({runId:taskId,state:"result",result:"旧版工作已结束"},1);
    await ipc("refresh-tasks");
    await vi.waitFor(()=>expect(claimed).toBe(true),{timeout:2500});
    expect((await ipc("topics") as MintBotTopicSummary[])[0]).toMatchObject({state:"running",summary:"等待核对"});
    const revised={...run,runId:randomUUID(),revision:2,instruction:"现在只核对 CSV"};
    ledger.record(revised);
    inputs.topics.record(topicId,{id:"revise",state:"running",summary:"已改为核对 CSV"},[]);
    release.release();
    await vi.waitFor(async()=>expect((await ipc("view") as MintBotView).busy).toBe(false));
    expect((await ipc("topics") as MintBotTopicSummary[])[0]).toMatchObject({state:"running",summary:"已改为核对 CSV"});
    expect((await ipc("topic",{topicId,historyLimit:80}) as MintBotTopicView).messages.some(row=>row.text==="旧版核对答复。")).toBe(false);

    faux.setResponses([
      topicCall("new-progress",{action:"record",topicId,state:"completed",summary:"已核对 CSV"}),
      fauxAssistantMessage("CSV 的实际导出已经核对。"),
    ]);
    ledger.transition({runId:revised.runId,state:"result",result:"新版 CSV 验证结果"},1);
    await ipc("refresh-tasks");
    await vi.waitFor(async()=>{
      const detail=await ipc("topic",{topicId,historyLimit:80}) as MintBotTopicView;
      expect(detail.topic).toMatchObject({state:"completed",summary:"已核对 CSV"});
      expect(detail.messages.filter(row=>row.role==="assistant").map(row=>row.text)).toEqual(["CSV 的实际导出已经核对。"]);
    });
  } finally {
    release.release();await fixture.pause?.(true);fixture.pause=undefined;fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
  }
});

it("settles an explicit emoji action without a chat bubble and reopens it on the original message after compaction", async () => {
  const home=mkdtempSync(path.join(os.tmpdir(),"mibo-reaction-"));
  vi.stubEnv("EASYMINT_HOME",home);
  vi.stubEnv("PI_CODING_AGENT_DIR",path.join(home,"agent"));
  try {
    const {registerMintBot}=await import("./__fixtures__/mintbot-test-host");
    const runtime=await ModelRuntime.create({modelsPath:null,authPath:path.join(home,"auth.json"),allowModelNetwork:false});
    const faux=fauxProvider({provider:"mibo-emoji-fixture",models:[{id:"local",contextWindow:64000,maxTokens:800}],tokensPerSecond:0});
    runtime.registerNativeProvider(faux.provider);
    await runtime.refresh({allowNetwork:false});
    fixture.models=runtime;
    fixture.model=faux.getModel();
    registerMintBot({getSettings:()=>({}),getDataDir:()=>home} as unknown as Parameters<typeof registerMintBot>[0],
      {} as Parameters<typeof registerMintBot>[1],{list:()=>[],get:()=>undefined} as unknown as Parameters<typeof registerMintBot>[2],
      {} as Parameters<typeof registerMintBot>[3],"http://localhost:5173","/preload");
    const ipc = fixtureIpc();
    const text="给这条只回一个表情";
    const first=randomUUID(), second=randomUUID();
    let requests = 0;
    faux.setResponses([
      context=>{
        requests++;
        expect(getCurrentTools(context.messages).some(tool=>tool.name==="react_to_message")).toBe(true);
        expect(getSystemMessageText(getCurrentSystemMessage(context.messages)!)).toContain("当一个表情就能接住这句话时");
        return fauxAssistantMessage(fauxToolCall("react_to_message",{emoji:"👩‍💻"},{id:"emoji"}),{stopReason:"toolUse"});
      },
      context=>{
        requests++;
        expect(JSON.stringify(context.messages)).not.toContain(mintBotReactionType);
        return fauxAssistantMessage("😄");
      },
    ]);
    await ipc("open",undefined);
    await ipc("send",{text,requestId:first});
    await vi.waitFor(async()=>{
      const view=await ipc("view") as MintBotView;
      expect(view.busy).toBe(false);
      expect(view.replyCount).toBe(0);
      expect(view.messages).toEqual([expect.objectContaining({ref:fixtureGeneration + ":input/"+first,reaction:"👩‍💻",role:"user"})]);
    });
    expect(requests).toBe(1);
    await ipc("send",{text,requestId:second});
    await vi.waitFor(async()=>{
      const view=await ipc("view") as MintBotView;
      expect(view.busy).toBe(false);
      expect(view.messages.map(row=>[row.role,row.reaction])).toEqual([["user","👩‍💻"],["user",undefined],["assistant",undefined]]);
      expect(view.messages.at(-1)?.text).toBe("😄");
    });
    expect(requests).toBe(2);
    const directory=path.join(home,"mintbot");
    const file=botSessionFile(directory, fixtureGeneration);
    const manager=SessionManager.open(file,directory);
    expect(manager.getBranch().flatMap(entry=>readMintBotReaction(entry) ?? [])).toEqual([{requestId:first,emoji:"👩‍💻"}]);
    const retained=manager.getBranch().filter(e=>e.type==="message" && e.message.role==="user").at(-1)!;
    manager.appendCompaction("早期对话摘要",retained.id,1000);
    const inputs=new MintBotInputs(directory, fixtureGeneration), ledger=new MintBotHandoff(botTaskFile(directory, fixtureGeneration),()=>{});
    const reopened=new MintBotTimeline(file,directory,fixtureGeneration,inputs,ledger);
    expect((await reopened.page()).messages).toMatchObject([{requestId:first,reaction:"👩‍💻"},{requestId:second},{text:"😄"}]);
    const cleared=new MintBotTimeline(file,directory,"next",new MintBotInputs(directory,"next"),ledger);
    expect((await cleared.page()).messages.every(message=>message.reaction===undefined)).toBe(true);
  } finally {
    await fixture.pause?.(true);
    fixture.handlers.clear();
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
  }
});

it("uses saved role edits on the next turn of the same chat and exposes the direct private memory writer", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "mibo-role-host-"));
  vi.stubEnv("EASYMINT_HOME", home);
  vi.stubEnv("PI_CODING_AGENT_DIR", path.join(home, "runtime"));
  const { registerMintBot } = await import("./__fixtures__/mintbot-test-host");
  const store = { getSettings: () => ({ memory: { enabled: true, background: false } }), getProjects: () => [],
    getDataDir: () => home } as unknown as Parameters<typeof registerMintBot>[0];
  const memory = new MemoryService(store, { busy: () => false, getBackend: async () => { throw new Error("Unexpected model request"); } });
  try {
    await memory.initialize();
    const runtime = await ModelRuntime.create({ modelsPath: null, authPath: path.join(home, "auth.json"), allowModelNetwork: false });
    const faux = fauxProvider({ provider: "mibo-role-fixture", models: [{ id: "local", contextWindow: 64000, maxTokens: 800 }], tokensPerSecond: 0 });
    runtime.registerNativeProvider(faux.provider);
    await runtime.refresh({ allowNetwork: false });
    fixture.models = runtime;
    fixture.model = faux.getModel();
    registerMintBot(store, {} as Parameters<typeof registerMintBot>[1], { list: () => [], get: () => undefined } as unknown as Parameters<typeof registerMintBot>[2],
      { memory } as Parameters<typeof registerMintBot>[3], "http://localhost:5173", "/preload");
    const ipc = fixtureIpc();
    const view = async () => await ipc("view", 10) as MintBotView;
    const save = async (personality: string, rules: string) => {
      const { revision } = await ipc("role-settings") as MintBotRoleSnapshot;
      await ipc("save-role-settings", { role: { personality, rules }, revision });
    };
    const send = async (text: string, reply: string) => {
      const { generation, sequence } = await view();
      expect(await ipc("send", { text, boundary: { generation, sequence } })).toBe("accepted");
      await vi.waitFor(async () => expect((await view()).messages.some(message => message.text === reply)).toBe(true));
    };
    const prompts: string[] = [];
    const quote = "请记住：我喜欢图注带日期。";
    faux.setResponses([context => {
      prompts.push(getSystemMessageText(getCurrentSystemMessage(context.messages)!));
      expect(getCurrentTools(context.messages).map(tool => tool.name)).toEqual(expect.arrayContaining(["memory", "write_memory"]));
      return fauxAssistantMessage(fauxToolCall("write_memory", { text: "图注带日期。", quote }, { id: "write-fixture" }), { stopReason: "toolUse" });
    }, () => fauxAssistantMessage("第一轮已写入"), context => {
      prompts.push(getSystemMessageText(getCurrentSystemMessage(context.messages)!));
      expect(JSON.stringify(context.messages)).toContain("第一轮已写入");
      return fauxAssistantMessage("第二轮完成");
    }]);
    await ipc("open", undefined);
    await save("ROLE_FIRST", "RULE_FIRST");
    await send("临时调试目录不用记住。" + quote, "第一轮已写入");
    expect(memory.readDocument("bot").content).toContain("图注带日期。");
    expect(memory.readDocument("bot").content).not.toContain("临时调试目录");
    expect(memory.readDocument("global").content).not.toContain("图注带日期。");
    await save("ROLE_SECOND", "");
    await send("我们继续。", "第二轮完成");
    expect(prompts[0]).toContain("ROLE_FIRST");
    expect(prompts[0]).toContain("RULE_FIRST");
    expect(prompts[1]).toContain("ROLE_SECOND");
    expect(prompts[1]).not.toMatch(/ROLE_FIRST|RULE_FIRST/u);

    const withheld = "请记住：图注用斜体";
    faux.setResponses([
      fauxAssistantMessage(fauxToolCall("write_memory",{text:"图注用斜体。",quote:withheld},{id:"withheld-memory"}),{stopReason:"toolUse"}),
      context=>{
        expect(context.messages.at(-1)).toMatchObject({role:"toolResult",toolCallId:"withheld-memory",isError:true});
        return fauxAssistantMessage("这条先不记。");
      },
    ]);
    await send("这条先不要记住，" + withheld + "。", "这条先不记。");
    expect(memory.readDocument("bot").content).not.toContain("图注用斜体");
  } finally {
    await fixture.pause?.(true);
    fixture.handlers.clear();
    await memory.close();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});

it("starts and finishes a user reply while an aborted idle summary is still blocked", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "mintbot-compaction-host-"));
  vi.stubEnv("EASYMINT_HOME", home);
  vi.stubEnv("PI_CODING_AGENT_DIR", path.join(home,"runtime"));
  const directory = path.join(home, "mintbot");
  mkdirSync(directory);
  const file = botSessionFile(directory, fixtureGeneration);
  const summaryStarted = gate(), lateSummary = gate(), finishReply = gate();
  const dispose = vi.spyOn(AgentSession.prototype, "dispose");
  const draftDisposed = () => dispose.mock.contexts.some(session => session instanceof AgentSession && !session.sessionManager.isPersisted());
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const runtime = await ModelRuntime.create({modelsPath:null,authPath:path.join(home,"auth.json"),allowModelNetwork:false});
    const faux = fauxProvider({provider:"mintbot-host-fixture",models:[{id:"local",contextWindow:16000,maxTokens:800}],tokensPerSecond:0});
    runtime.registerNativeProvider(faux.provider);
    await runtime.refresh({allowNetwork:false});
    fixture.models = runtime;
    fixture.model = faux.getModel();
    const manager = SessionManager.create(directory,directory);
    manager.setSessionFile(file);
    for (let index = 0; index < 55; index++) {
      const requestId = randomUUID();
      manager.appendCustomEntry("mintbot-input",requestId);
      manager.appendMessage({role:"user",content:"fixture past question " + index,timestamp:Date.now()});
      manager.appendMessage(fauxAssistantMessage("fixture past answer " + index));
      manager.appendCustomEntry("mintbot-input-end",requestId);
    }
    const leaf = [...manager.buildSessionProjection().entries].reverse().find(entry => entry.messages.length > 0)?.sourceEntry.id;
    manager.appendCustomEntry("mintbot-budget",{model:fixture.model!.provider+"/"+fixture.model!.id,window:16000,projectedLeaf:leaf,tokens:14000});
    let summarySignal: AbortSignal | undefined, foregroundRequest = "";
    faux.setResponses([async (_context, options) => {
      summarySignal = options?.signal;
      summaryStarted.release();
      await lateSummary.ready;
      return fauxAssistantMessage("LATE_SUMMARY_MUST_NOT_COMMIT");
    }, async context => {
      foregroundRequest = JSON.stringify(context.messages);
      await finishReply.ready;
      return fauxAssistantMessage("FOREGROUND_WHILE_SUMMARY_WAITS");
    }]);
    vi.useFakeTimers();
    const {registerMintBot} = await import("./__fixtures__/mintbot-test-host");
    const store = {getSettings:()=>({}),getProjects:()=>[]} as unknown as Parameters<typeof registerMintBot>[0];
    registerMintBot(store, {} as Parameters<typeof registerMintBot>[1], {list:()=>[],get:()=>undefined} as unknown as Parameters<typeof registerMintBot>[2],
      {} as Parameters<typeof registerMintBot>[3],"http://localhost:5173","/preload");
    const ipc = fixtureIpc();
    await ipc("open",undefined);
    const before = readFileSync(file, "utf8");
    await vi.advanceTimersByTimeAsync(180_000);
    await summaryStarted.ready;
    expect(readFileSync(file, "utf8")).toBe(before);
    const ledger = new MintBotHandoff(botTaskFile(directory, fixtureGeneration),()=>{});
    const report = (body:string) => {
      const id = randomUUID();
      ledger.record({id,runId:id,agentId:id,revision:1,kind:"research",researchScope:"public",state:"running",title:"测试报告",instruction:"查资料"});
      ledger.transition({runId:id,state:"result",result:body},1);
      seedLegacyPublication(botTaskFile(directory, fixtureGeneration),id,body);
    };
    report("FIRST_VISIBLE_REPORT");
    await ipc("refresh-tasks");
    await vi.waitFor(() => expect(ledger.notices().length).toBe(1));
    const visible = await ipc("view",5) as MintBotView;
    expect(visible.messages.filter(message=>message.text==="FIRST_VISIBLE_REPORT")).toHaveLength(1);
    const user = "第一份报告请给我第二点";
    expect(await ipc("send",{text:user,boundary:{generation:visible.generation,sequence:visible.sequence,replyToNotice:ledger.notices()[0]!.id}})).toBe("accepted");
    expect(summarySignal?.aborted).toBe(true);
    await vi.waitFor(() => expect(foregroundRequest).toContain(user));
    expect(faux.state.callCount).toBe(2);
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining("闲时压缩取消后"));
    report("LATER_REPORT_AFTER_ACCEPTANCE");
    await ipc("refresh-tasks");
    const running = await ipc("view",5) as MintBotView;
    expect(running.messages.some(message => message.text === user)).toBe(true);
    expect(running.turnId).toBeDefined();
    finishReply.release();
    await vi.waitFor(async () => {
      const view = await ipc("view",5) as MintBotView;
      expect(view.busy).toBe(false);
      expect(view.messages.filter(message => message.text === "FOREGROUND_WHILE_SUMMARY_WAITS")).toHaveLength(1);
      expect(view.messages.filter(message=>message.text==="LATER_REPORT_AFTER_ACCEPTANCE")).toHaveLength(1);
    });
    expect(foregroundRequest.match(/FIRST_VISIBLE_REPORT/gu)).toHaveLength(1);
    expect(foregroundRequest.indexOf("FIRST_VISIBLE_REPORT")).toBeLessThan(foregroundRequest.indexOf(user));
    expect(foregroundRequest).not.toMatch(/LATE_SUMMARY_MUST_NOT_COMMIT|LATER_REPORT_AFTER_ACCEPTANCE/u);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("闲时压缩取消后"));
    const retired = vi.fn();
    const retire = fixture.pause!(true).then(retired);
    await vi.waitFor(() => expect(retired).toHaveBeenCalledOnce());
    await retire;
    expect(draftDisposed()).toBe(false);
    const replied = readFileSync(file, "utf8");
    lateSummary.release();
    await vi.waitFor(() => expect(draftDisposed()).toBe(true));
    expect(faux.state.callCount).toBe(2);
    expect(readFileSync(file, "utf8")).toBe(replied);
    expect(SessionManager.open(file,directory).getBranch().some(entry => entry.type === "compaction")).toBe(false);
  } finally {
    finishReply.release();
    lateSummary.release();
    await fixture.pause?.(true);
    dispose.mockRestore();
    warn.mockRestore();
    fixture.handlers.clear();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
  }
});

it.each([false, true])("finishes a promised device recheck in the original MiBo journal (separate revisions: %s)", async revised => {
  const home=mkdtempSync(path.join(os.tmpdir(),"mibo-main-event-"));
  vi.stubEnv("EASYMINT_HOME",home);
  vi.stubEnv("PI_CODING_AGENT_DIR",path.join(home,"agent"));
  const {registerMintBot}=await import("./__fixtures__/mintbot-test-host");
  const project={id:"project-b",name:"B",path:home,exists:true};
  const store={getSettings:()=>({}),getDataDir:()=>home} as unknown as Parameters<typeof registerMintBot>[0];
  const ids={user:randomUUID(),task:randomUUID()};
  const tasks = revised ? [ids.task, randomUUID()] : [ids.task];
  const otherStarted=gate(),releaseOther=gate();
  let reads=0;
  try {
    const runtime=await ModelRuntime.create({modelsPath:null,authPath:path.join(home,"auth.json"),allowModelNetwork:false});
    const faux=fauxProvider({provider:"mibo-device-fixture",models:[{id:"local",contextWindow:64000,maxTokens:800}],tokensPerSecond:0});
    runtime.registerNativeProvider(faux.provider);
    await runtime.refresh({allowNetwork:false});
    fixture.models=runtime;fixture.model=faux.getModel();
    const directory=path.join(home,"mintbot");mkdirSync(directory,{recursive:true});
    registerMintBot(store,{} as Parameters<typeof registerMintBot>[1],{list:()=>[project],get:()=>project} as unknown as Parameters<typeof registerMintBot>[2],
      {} as Parameters<typeof registerMintBot>[3],"http://localhost:5173","/preload",{projectHistory:{read:async()=>({
        projectId:project.id,projectName:project.name,sessions:[],total:++reads===1?27:28,nextOffset:null,
      })}});
    const ipc = fixtureIpc();
    await ipc("open",undefined);
    const ledger=new MintBotHandoff(botTaskFile(directory, fixtureGeneration),()=>{});
    const work = tasks.map((id,index) => ({id,runId:id,agentId:id,revision:1,kind:"research" as const,
      state:"running" as const,requestId:randomUUID(),title:"样本 " + (index + 1),instruction:"检查本地样本",
      researchScope:"project" as const,projectId:project.id}));
    for (const task of work) ledger.record(task);
    const tool=(name:string,args:Parameters<typeof fauxToolCall>[1],id:string)=>fauxAssistantMessage(fauxToolCall(name,args,{id}),{stopReason:"toolUse"});
    const query={action:"list_sessions",project:project.id};
    const retryBoundRead: FauxResponseFactory = context => {
      expect(context.messages.at(-1)).toMatchObject({role:"toolResult",isError:true});
      return tool("project_session_read",query,"after-worker-bound");
    };
    faux.setResponses([
      tool("project_session_read",query,"baseline"),
      tool("wait_for_task_reports",{taskIds:tasks,when:"results",instruction:"文件结束后，再查 B 的会话列表并比较。",
        evidenceRequired:"reports",recheckRef:"baseline"},"wait"),
      fauxAssistantMessage("我会在文件检查结束后再核对列表。"),
      async()=>{otherStarted.release();await releaseOther.ready;return fauxAssistantMessage("B 的另一条答复。");},
      context=>{
        const names = getCurrentTools(context.messages).map(t=>t.name);
        expect(names).toContain("project_session_read");
        if (revised) expect(names).not.toContain("send_to_project_session");
        expect(JSON.stringify(context.messages)).toContain("B 的另一条答复。");
        const eventBody=context.messages.flatMap(message=>message.role === "user" && Array.isArray(message.content) ? message.content : [])
          .find(block=>block.type === "text" && block.text.includes("任务系统交回的待办"));
        expect(eventBody).toMatchObject({type:"text",text:expect.stringContaining('"total":27')});
        expect(eventBody).toMatchObject({type:"text",text:expect.stringContaining('"projectId":"project-b"')});
        expect(getSystemMessageText(getCurrentSystemMessage(context.messages)!)).not.toContain("taskProjects");
        expect(JSON.stringify(context.messages)).toContain("检查结束后再看 B 的列表。");
        expect(getCurrentTools(context.messages).find(tool=>tool.name==="finish_task_report")?.parameters).not.toHaveProperty("properties.text");
        return tool("finish_task_report",{outcome:"delivered"},"premature");
      },
      context=>{
        const last=context.messages.at(-1);
        expect(last).toMatchObject({role:"toolResult",isError:true});
        return tool("project_session_read",revised ? {...query,project:"project-unrelated"} : query,"after-worker");
      },
      ...(revised ? [retryBoundRead] : []),
      context=>{
        expect(JSON.stringify(context.messages.at(-1)?.content)).toContain("28");
        return tool("finish_task_report",{outcome:"delivered"},"deliver");
      },
      fauxAssistantMessage("文件已读回。B 的会话列表从 27 条变成 28 条。"),
    ]);
    await ipc("send",{text:"检查结束后再看 B 的列表。",requestId:ids.user});
    await vi.waitFor(async()=>{
      const view=await ipc("view") as MintBotView;
      expect({lines:view.messages.map(m=>m.issue ?? m.text),reads:reads,calls:faux.state.callCount}).toMatchObject({
        lines:expect.arrayContaining(["我会在文件检查结束后再核对列表。"]),reads:1,calls:3,
      });
    },{timeout:3500});
    await ipc("send",{text:"先聊 B 的另一个问题。"});
    await vi.waitFor(()=>expect(faux.state.callCount).toBe(4));
    await otherStarted.ready;
    for (const task of work) {
      const run = revised ? {...task,runId:randomUUID(),requestId:randomUUID(),revision:2} : task;
      if (revised) ledger.record(run);
      ledger.report(run.runId,1,"terminal","final","仅供主会话的执行端报告");
      ledger.transition({runId:run.runId,state:"result",result:"仅供主会话的执行端报告"},1);
    }
    await ipc("refresh-tasks");
    expect(ledger.notices()).toEqual([]);
    expect(reads).toBe(1);
    releaseOther.release();
    await vi.waitFor(()=>expect(ledger.notices().map(n=>n.text)).toEqual(["文件已读回。B 的会话列表从 27 条变成 28 条。"]),{timeout:5000});
    const view=await ipc("view") as MintBotView;
    expect(view.messages.filter(m=>m.text.includes("28 条"))).toHaveLength(1);
    expect(view.messages.map(m=>m.text)).not.toContain("仅供主会话的执行端报告");
    expect(view.messages.filter(m=>m.role==="user")).toHaveLength(2);
    const entries=SessionManager.open(botSessionFile(directory, fixtureGeneration),directory).getBranch();
    expect(entries.some(e=>e.type==="custom_message" && e.customType==="mintbot-task-event")).toBe(true);
    expect(reads).toBe(2);
    expect(entries.some(e=>e.type==="message" && e.message.role==="assistant" && JSON.stringify(e.message.content).includes("28 条"))).toBe(true);
    expect(faux.state.callCount).toBe(revised ? 9 : 8);
  }finally{
    releaseOther.release();
    await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
  }
},12000);

it.each([true,false])("reopens a claimed MiBo review using its saved disposition, without replaying a draft (%s)",async committed=>{
  const home=mkdtempSync(path.join(os.tmpdir(),"mibo-recover-review-"));
  vi.stubEnv("EASYMINT_HOME",home);
  vi.stubEnv("PI_CODING_AGENT_DIR",path.join(home,"agent"));
  const directory=path.join(home,"mintbot"),file=botSessionFile(directory, fixtureGeneration);
  mkdirSync(directory,{recursive:true});
  const ledger=new MintBotHandoff(botTaskFile(directory, fixtureGeneration),()=>{});
  const taskId=randomUUID();
  ledger.record({id:taskId,runId:taskId,revision:1,kind:"research",state:"running",title:"资料核对",instruction:"找来源"});
  ledger.transition({runId:taskId,state:"result",result:"执行端的正文"},1);
  const claim=ledger.claimMainEvent();
  expect(claim?.taskId).toBe(taskId);
  try {
    const manager=SessionManager.create(directory,directory);
    manager.setSessionFile(file);
    manager.appendMessage({role:"user",content:"先前的普通输入",timestamp:Date.now()});
    manager.appendMessage(fauxAssistantMessage("先前的普通答复"));
    expect(existsSync(file)).toBe(true);
    beginMintBotEvent(manager,claim!.id);
    const draft=mintBotTaskEventMessage(claim!);
    manager.appendCustomMessageEntry(draft.customType,draft.content,draft.display,draft.details);
    manager.appendMessage(fauxAssistantMessage("这句话只是未公开的草稿"));
    if (committed) recordMintBotEventDisposition(manager,claim!.id,{outcome:"delivered",text:"由主会话核实并交付",projects:[]});

    const {registerMintBot}=await import("./__fixtures__/mintbot-test-host");
    const store={getSettings:()=>({})} as unknown as Parameters<typeof registerMintBot>[0];
    fixture.model=undefined;
    registerMintBot(store,{} as Parameters<typeof registerMintBot>[1],{list:()=>[],get:()=>undefined} as unknown as Parameters<typeof registerMintBot>[2],
      {} as Parameters<typeof registerMintBot>[3],"http://localhost:5173","/preload");
    const ipc = fixtureIpc();
    await ipc("open",undefined);
    await vi.waitFor(()=>expect(ledger.details(taskId)[0]?.mainReview?.outcome).toBe(committed?"delivered":"interrupted"));
    await vi.waitFor(()=>expect(ledger.notices().map(item=>item.text)).toEqual(committed?["由主会话核实并交付"]:[]));
    const view=await ipc("view") as MintBotView;
    expect(view.messages.map(item=>item.text)).not.toContain("这句话只是未公开的草稿");
    expect(view.messages.filter(item=>item.text==="由主会话核实并交付")).toHaveLength(committed?1:0);
    expect(ledger.unfinishedMainEvents()).toEqual([]);
    expect(ledger.claimMainEvent()).toBeUndefined();
  }finally{
    await fixture.pause?.(true);fixture.pause=undefined;fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
  }
});

it("excludes transient memories and unselected reports from real Pi task requests and idle summaries", async () => {
  const home=mkdtempSync(path.join(os.tmpdir(),"mibo-context-audit-"));
  vi.stubEnv("EASYMINT_HOME",home);
  vi.stubEnv("PI_CODING_AGENT_DIR",path.join(home,"agent"));
  const directory=path.join(home,"mintbot");
  mkdirSync(directory);
  const file=botSessionFile(directory, fixtureGeneration);
  const signal=new AbortController().signal;
  const {botSessionFactory}=await import("./mintbot-session");
  const store={getSettings:()=>({})} as Parameters<typeof botSessionFactory>[1];
  const pastMemory="PAST_MEMORY_PRIVATE_PROBE", previousMemory="PREVIOUS_TURN_MEMORY_PROBE";
  const oldReport="UNSELECTED_LEGACY_REPORT_PROBE", legacyNotice="RAW_FIRST_RELEASE_NOTICE_PROBE";
  const eventMarker="CURRENT_TASK_EVENT_PROBE";
  const observed:string[]=[];
  try {
    const runtime=await ModelRuntime.create({modelsPath:null,authPath:path.join(home,"auth.json"),allowModelNetwork:false});
    const faux=fauxProvider({provider:"mibo-context-audit",models:[{id:"local",contextWindow:32000,maxTokens:800}],tokensPerSecond:0});
    runtime.registerNativeProvider(faux.provider);
    await runtime.refresh({allowNetwork:false});
    fixture.models=runtime;
    fixture.model=faux.getModel();
    const manager=SessionManager.create(directory,directory);
    manager.setSessionFile(file);
    for(let i=0;i<65;i++){
      const requestId=randomUUID();
      manager.appendCustomEntry("mintbot-input",requestId);
      manager.appendMessage({role:"user",content:"fixture request "+i+" "+"baseline ".repeat(25),timestamp:Date.now()});
      if(i===2) {
        manager.appendCustomMessageEntry("easymint_memory",pastMemory,false);
        manager.appendCustomMessageEntry("mintbot-notice",legacyNotice,false,"old-notice-id");
        manager.appendCustomMessageEntry("mintbot-reports",
          "此前已向用户发布的任务结果（历史资料，操作授权以本轮用户原话为准）。截断或省略的部分可用 read_bot_history 回查。\n"+
          JSON.stringify({items:[{sequence:1,text:oldReport}]}),false,{generation:fixtureGeneration,first:1,through:1,privateProjects:["other"]});
      }
      if(i===64) manager.appendCustomMessageEntry("easymint_memory",previousMemory,false);
      manager.appendMessage(fauxAssistantMessage("fixture answer "+i+" "+"completed ".repeat(26)));
      manager.appendCustomEntry("mintbot-input-end",requestId);
    }
    faux.setResponses([
      context=>{observed.push(JSON.stringify(context.messages));return fauxAssistantMessage("task evaluation draft");},
      context=>{
        const text=JSON.stringify(context.messages);
        observed.push(text);
        return fauxAssistantMessage([pastMemory,oldReport].filter(marker=>text.includes(marker)).join(" ") || "已整理本轮对话");
      },
      context=>{observed.push(JSON.stringify(context.messages));return fauxAssistantMessage("ordinary reply");},
    ]);
    const id=randomUUID();
    const {openAgent:open,openCompaction}=botSessionFactory({base:home,generation:fixtureGeneration,active:()=>true,cycle:()=>0},store,directory,file,
      ()=>({name:"MiBo",style:"maid"}),()=>true);
    const task=await open({systemPrompt:"Local context fixture",file,customTools:[],
      memoryReference:async()=>undefined,canUseMemory:()=>true,foregroundPolicy:{signal,cutoff:1,eventId:id}});
    try{
      beginMintBotEvent(task.sessionManager,id);
      await task.sendCustomMessage({customType:"mintbot-task-event",content:eventMarker,display:false,details:{eventId:id}},{triggerTurn:true});
    }finally{task.dispose();}
    expect(observed[0]).toContain(eventMarker);
    expect(observed[0]).not.toContain(previousMemory);
    expect(observed[0]).not.toContain(legacyNotice);

    const original = readFileSync(file, "utf8");
    const draft = (await openCompaction(signal))!;
    try {
      const result = await draft.session.compact();
      expect(readFileSync(file, "utf8")).toBe(original);
      draft.commit(result);
      const journal = SessionManager.open(file, directory);
      expect(journal.getBranch().at(-1)).toMatchObject({ type: "compaction", summary: result.summary });
      expect(journal.getEntry(result.firstKeptEntryId)).toBeDefined();
      const committed = readFileSync(file, "utf8");
      draft.commit(result);
      expect(readFileSync(file, "utf8")).toBe(committed);
    } finally { draft.session.dispose(); }
    expect(observed[1]).toContain("fixture request");
    expect(observed[1]).not.toContain(pastMemory);
    expect(observed[1]).not.toContain(oldReport);
    expect(observed[1]).not.toContain(legacyNotice);
    expect(observed[1]).not.toContain(eventMarker);

    const normal=await open({systemPrompt:"Local ordinary fixture",file,customTools:[],foregroundPolicy:{signal,cutoff:1}});
    try{await normal.prompt("A separate new question");}finally{normal.dispose();}
    expect(observed[2]).not.toContain(pastMemory);
    expect(observed[2]).not.toContain(oldReport);
    expect(observed[2]).not.toContain(previousMemory);
    expect(faux.state.callCount).toBe(3);
  }finally{
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
  }
});

it("replacing the directory cannot satisfy a promised device recheck, while a new user can still read projects", async () => {
  const home=mkdtempSync(path.join(os.tmpdir(),"mibo-replaced-project-"));
  vi.stubEnv("EASYMINT_HOME",home);
  vi.stubEnv("PI_CODING_AGENT_DIR",path.join(home,"agent"));
  try {
    const [{registerMintBot},{bindProjectDirectory},{localMintBotProjectReader}]=await Promise.all([
      import("./__fixtures__/mintbot-test-host"),import("./project-directory"),import("./mintbot-history-mcp"),
    ]);
    const project={id:"project-b",name:"B",path:path.join(home,"B"),exists:true};
    const unrelated={...project,id:"project-c",name:"C",path:path.join(home,"C")};
    mkdirSync(project.path);mkdirSync(unrelated.path);
    const workspace={...bindProjectDirectory(project.path),permissionMode:"standard" as const};
    const projects={list:()=>[project,unrelated],get:(id:string)=>[project,unrelated].find(row=>row.id===id)} as unknown as Parameters<typeof registerMintBot>[2];
    const runtime=await ModelRuntime.create({modelsPath:null,authPath:path.join(home,"auth.json"),allowModelNetwork:false});
    const faux=fauxProvider({provider:"mibo-recheck-identity-fixture",models:[{id:"local",contextWindow:64000,maxTokens:800}],tokensPerSecond:0});
    runtime.registerNativeProvider(faux.provider);await runtime.refresh({allowNetwork:false});
    fixture.models=runtime;fixture.model=faux.getModel();
    const store={getSettings:()=>({}),getDataDir:()=>home} as unknown as Parameters<typeof registerMintBot>[0];
    const directory=path.join(home,"mintbot");mkdirSync(directory);
    registerMintBot(store,{} as Parameters<typeof registerMintBot>[1],projects,{} as Parameters<typeof registerMintBot>[3],
      "http://localhost:5173","/preload",{projectHistory:localMintBotProjectReader(projects,home)});
    const ipc = fixtureIpc();
    await ipc("open",undefined);
    const ledger=new MintBotHandoff(botTaskFile(directory, fixtureGeneration),()=>{});
    const task=randomUUID();
    ledger.record({id:task,runId:task,agentId:task,revision:1,kind:"research",state:"running",requestId:randomUUID(),
      title:"检查 B 样本",instruction:"检查 B 样本",researchScope:"project",projectId:project.id,workspace});
    const tool=(name:string,args:Parameters<typeof fauxToolCall>[1],id:string)=>fauxAssistantMessage(fauxToolCall(name,args,{id}),{stopReason:"toolUse"});
    const query={action:"list_sessions",project:project.id};
    const partial="文件工作已完成。B 工作区已替换，原列表复查待确认。";
    faux.setResponses([
      tool("project_session_read",query,"original"),
      tool("wait_for_task_reports",{taskIds:[task],when:"results",instruction:"结束后核对原 B 的会话清单。",recheckRef:"original"},"wait"),
      fauxAssistantMessage("收到，结束后对照原工作区。"),
      tool("project_session_read",query,"replacement"),
      tool("finish_task_report",{outcome:"delivered"},"false-completion"),
      context=>{
        expect(context.messages.at(-1)).toMatchObject({role:"toolResult",isError:true});
        return tool("finish_task_report",{outcome:"partial"},"partial");
      },
      fauxAssistantMessage(partial),
      tool("project_session_read",{action:"list_sessions",project:unrelated.id},"user-read-c"),
      context=>{
        const reply=context.messages.at(-1);
        expect(reply).toMatchObject({role:"toolResult",isError:false});
        expect(JSON.stringify(reply?.content)).toContain(unrelated.id);
        return fauxAssistantMessage("已单独查看 C 的项目会话。");
      },
    ]);
    await ipc("send",{text:"等 B 的样本回来后，再看原 B 的会话列表。"});
    await vi.waitFor(async()=>expect((await ipc("view") as MintBotView).messages.some(row=>row.text==="收到，结束后对照原工作区。")).toBe(true),{timeout:3500});
    renameSync(project.path,project.path+"-original");
    mkdirSync(project.path);
    expect(bindProjectDirectory(project.path).directoryId).not.toBe(workspace.directoryId);
    ledger.transition({runId:task,state:"result",result:"文件工作已完成。"},1);
    await ipc("refresh-tasks");
    await vi.waitFor(()=>expect(ledger.notices().map(n=>n.text)).toEqual([partial]),{timeout:4000});
    expect(ledger.all().find(run=>run.kind==="parent")?.state).toBe("attention");
    await ipc("send",{text:"另一个问题，帮我看 C 的项目会话。"});
    await vi.waitFor(async()=>expect((await ipc("view") as MintBotView).messages.some(row=>row.text==="已单独查看 C 的项目会话。")).toBe(true),{timeout:3500});
  } finally {
    await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
  }
},15000);

it("shows actual assistant text during work and keeps the final reply in Pi history", async () => {
  const home=mkdtempSync(path.join(os.tmpdir(),"mibo-create-conversation-"));
  vi.stubEnv("EASYMINT_HOME",home);
  vi.stubEnv("PI_CODING_AGENT_DIR",path.join(home,"agent"));
  const project={id:"project-b",name:"B",path:home,exists:true};
  const sessionId=randomUUID();
  const opening="我先在 B 开一个会话查天气。";
  const progress="会话已经建好，我再核对提交状态。";
  const hidden="这是工具之间的处理过程。";
  const reply="我在 B 创建了「天气查询」，已经提交查天气的要求。";
  const release=gate();
  const releaseReply=gate();
  const create=vi.fn(async()=>{
    await release.ready;
    return {projectId:project.id,sessionId,title:"天气查询"};
  });
  const send=vi.fn(async()=>({projectId:project.id,sessionId,title:"天气查询",taskId:randomUUID(),execution:1,state:"recorded" as const}));
  try {
    const {registerMintBot}=await import("./__fixtures__/mintbot-test-host");
    const runtime=await ModelRuntime.create({modelsPath:null,authPath:path.join(home,"auth.json"),allowModelNetwork:false});
    const faux=fauxProvider({provider:"mibo-create-fixture",models:[{id:"local",contextWindow:64000,maxTokens:800}],tokensPerSecond:0});
    runtime.registerNativeProvider(faux.provider);await runtime.refresh({allowNetwork:false});
    fixture.models=runtime;fixture.model=faux.getModel();
    registerMintBot({getSettings:()=>({}),getDataDir:()=>home} as unknown as Parameters<typeof registerMintBot>[0],
      {} as Parameters<typeof registerMintBot>[1],{list:()=>[project],get:()=>project} as unknown as Parameters<typeof registerMintBot>[2],
      {} as Parameters<typeof registerMintBot>[3],"http://localhost:5173","/preload",{
        projectHistory:{read:vi.fn()},projectSessions:{create,send},
      });
    const ipc = fixtureIpc();
    await ipc("open",undefined);
    const liveViews:MintBotView[]=[];
    fixture.onChange=()=>{void Promise.resolve(ipc("view") as Promise<MintBotView>).then(view=>liveViews.push(view));};
    faux.setResponses([
      context=>{
        const tools=getCurrentTools(context.messages);
        expect(tools.some(tool=>tool.name==="create_project_session")).toBe(true);
        expect(JSON.stringify(tools)).not.toMatch(/replyOnAccept|presentFinal/u);
        return fauxAssistantMessage([{type:"text",text:opening},fauxToolCall("create_project_session",{
          projectId:project.id,title:"天气查询",instruction:"查天气",
        },{id:"create"})],{stopReason:"toolUse"});
      },
      context=>{
        expect(context.messages.at(-1)).toMatchObject({role:"toolResult",toolCallId:"create",isError:false});
        expect(JSON.stringify(context.messages.at(-1)?.content)).toContain(sessionId);
        return fauxAssistantMessage([fauxThinking(hidden),{type:"text",text:progress},
          fauxToolCall("react_to_message",{emoji:"✅"},{id:"reaction-after-create"})],{stopReason:"toolUse"});
      },
      async context=>{
        expect(context.messages.at(-1)).toMatchObject({role:"toolResult",toolCallId:"reaction-after-create",isError:true});
        await releaseReply.ready;
        return fauxAssistantMessage(reply);
      },
      context=>{
        expect(context.messages.filter(message=>message.role==="assistant" && JSON.stringify(message.content).includes(reply))).toHaveLength(1);
        return fauxAssistantMessage("刚才创建的会话叫「天气查询」。");
      },
    ]);
    await ipc("send",{text:"在 B 创建开发会话查天气。"});
    await vi.waitFor(()=>expect(create).toHaveBeenCalledOnce());
    await vi.waitFor(()=>expect(liveViews.some(view=>view.busy && view.messages.filter(row=>row.role==="assistant").map(row=>row.text).join("\n")===opening)).toBe(true));
    expect(send).not.toHaveBeenCalled();
    release.release();
    await vi.waitFor(()=>expect(liveViews.some(view=>view.busy && view.messages.filter(row=>row.role==="assistant").map(row=>row.text).join("\n")===opening+"\n"+progress)).toBe(true));
    releaseReply.release();
    await vi.waitFor(async()=>expect((await ipc("view") as MintBotView).messages.filter(row=>row.role==="assistant").map(row=>row.text)).toEqual([opening,progress,reply]));
    expect(create).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledOnce();
    await ipc("send",{text:"刚才的会话叫什么？"});
    await vi.waitFor(async()=>expect((await ipc("view") as MintBotView).messages.at(-1)?.text).toContain("刚才创建"));
    const journal = botSessionFile(path.join(home,"mintbot"),fixtureGeneration);
    const manager = SessionManager.open(journal);
    expect(manager.getCwd()).toBe(path.join(home,"mintbot"));
    const entries=manager.getBranch();
    expect(entries.find(e=>e.type==="message" && e.message.role==="assistant" && JSON.stringify(e.message.content).includes(reply))).toBeTruthy();
    expect(entries.some(e=>e.type==="custom_message" && e.customType==="mintbot-ack")).toBe(false);
    const directory=path.dirname(journal);
    const reopened=new MintBotTimeline(journal,directory,fixtureGeneration,new MintBotInputs(directory, fixtureGeneration),new MintBotHandoff(botTaskFile(directory, fixtureGeneration),()=>{}));
    expect((await reopened.page()).messages.filter(row=>row.role==="assistant").map(row=>row.text)).toEqual([opening,progress,reply,"刚才创建的会话叫「天气查询」。"]);
  } finally {
    fixture.onChange=undefined;
    release.release();
    releaseReply.release();
    await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
  }
});

it("publishes a normal task reply after the current user turn and links a later foreground delivery", async () => {
  const home=mkdtempSync(path.join(os.tmpdir(),"mibo-normal-delivery-"));
  vi.stubEnv("EASYMINT_HOME",home);
  vi.stubEnv("PI_CODING_AGENT_DIR",path.join(home,"agent"));
  const directory=path.join(home,"mintbot");
  const entered=gate(), release=gate();
  try {
    const runtime=await ModelRuntime.create({modelsPath:null,authPath:path.join(home,"auth.json"),allowModelNetwork:false});
    const faux=fauxProvider({provider:"mibo-delivery-fixture",models:[{id:"local",contextWindow:64000,maxTokens:800}],tokensPerSecond:0});
    runtime.registerNativeProvider(faux.provider);
    await runtime.refresh({allowNetwork:false});
    fixture.models=runtime;
    fixture.model=faux.getModel();
    mkdirSync(directory,{recursive:true});
    const {registerMintBot}=await import("./__fixtures__/mintbot-test-host");
    const store={getSettings:()=>({}),getDataDir:()=>home} as unknown as Parameters<typeof registerMintBot>[0];
    registerMintBot(store,{} as Parameters<typeof registerMintBot>[1],{list:()=>[],get:()=>undefined} as unknown as Parameters<typeof registerMintBot>[2],
      {} as Parameters<typeof registerMintBot>[3],"http://localhost:5173","/preload");
    const ipc = fixtureIpc();
    await ipc("open",undefined);
    const ledger=new MintBotHandoff(botTaskFile(directory, fixtureGeneration),()=>{});
    const worker=(id:string,title:string)=>ledger.record({id,runId:id,revision:1,state:"running",kind:"research",title,instruction:title});
    const current=randomUUID(), pending=randomUUID();
    worker(current,"第一项核对");
    faux.setResponses([
      async()=>{ entered.release();await release.ready;return fauxAssistantMessage("先回答你刚才的另一个问题。"); },
      context=>{
        expect(JSON.stringify(context.messages)).toContain("先回答你刚才的另一个问题。");
        expect(JSON.stringify(context.messages)).toContain("执行端原始结论");
        expect(getCurrentTools(context.messages).some(tool=>tool.name==="react_to_message")).toBe(false);
        return fauxAssistantMessage("第一项查完了，样本可以读回。");
      },
    ]);
    await ipc("send",{text:"先聊另一件事。"});
    await entered.ready;
    ledger.transition({runId:current,state:"result",result:"执行端原始结论"},1);
    expect(ledger.notices()).toEqual([]);
    expect(ledger.deliveryReceipts([current],Infinity).get(current)).toMatchObject({state:"pending"});
    release.release();
    await vi.waitFor(()=>expect(ledger.notices().map(notice=>notice.text)).toEqual(["第一项查完了，样本可以读回。"]),{timeout:5000});
    expect(ledger.deliveryReceipts([current],Infinity).get(current)).toMatchObject({state:"published",noticeId:expect.any(String)});
    expect((await ipc("view") as MintBotView).messages.filter(message=>message.text==="第一项查完了，样本可以读回。")).toHaveLength(1);
    const branch = SessionManager.open(botSessionFile(directory, fixtureGeneration), directory).getBranch();
    const wakeReceipt = branch.find(entry => entry.type === "custom_message" && entry.customType === "mintbot-task-event");
    expect(wakeReceipt).toBeDefined();
    expect(JSON.stringify(wakeReceipt)).not.toContain("执行端原始结论");
    const decision = branch.find(entry => entry.type === "custom" && entry.customType === "mintbot-event-disposition");
    expect(decision).toMatchObject({ data: { replyId: expect.any(String) } });
    expect(JSON.stringify(decision)).not.toContain("第一项查完了，样本可以读回。");
    expect(readMintBotEventDisposition(branch, ledger.notices()[0]!.mainEventId!)).toMatchObject({
      outcome: "delivered", text: "第一项查完了，样本可以读回。",
    });

    worker(pending,"第二项核对");
    ledger.transition({runId:pending,state:"result",result:"另一份已取得的终稿"},1);
    const interrupted=ledger.claimMainEvent()!;
    expect(interrupted.taskId).toBe(pending);
    ledger.interruptMainEvent(interrupted.id,"旧回合缺少处置");
    faux.setResponses([
      fauxAssistantMessage(fauxToolCall("read_mintbot_tasks",{taskId:pending,deliverInReply:true},{id:"read-result"}),{stopReason:"toolUse"}),
      context=>{
        const output=context.messages.at(-1);
        if (output?.role!=="toolResult") throw new Error("Expected a task read receipt");
        const body=output.content.find(block=>block.type==="text");
        expect(body && JSON.parse(body.text)).toMatchObject({
          delivery:{state:"interrupted"},result:"另一份已取得的终稿",
        });
        return fauxAssistantMessage("第二项结果已核对，可以照此继续。");
      },
    ]);
    await ipc("send",{text:"把第二项的结果告诉我。"});
    await vi.waitFor(()=>expect(ledger.deliveryReceipts([pending],Infinity).get(pending)).toMatchObject({
      state:"published",replyEntryId:expect.any(String),
    }),{timeout:5000});
    expect(ledger.hasUnpublishedFinal(pending)).toBe(false);
    expect(ledger.publishPending()).toBe(0);
    expect(ledger.notices()).toHaveLength(1);
    expect((await ipc("view") as MintBotView).messages.filter(message=>message.text==="第二项结果已核对，可以照此继续。")).toHaveLength(1);

    const receipt=ledger.deliveryReceipts([pending],Infinity).get(pending)!;
    faux.setResponses([
      fauxAssistantMessage(fauxToolCall("read_mintbot_tasks",{taskId:pending},{id:"check-delivery"}),{stopReason:"toolUse"}),
      context=>{
        const output=context.messages.at(-1);
        if(output?.role!=="toolResult") throw new Error("Expected a delivery status");
        const body=output.content.find(block=>block.type==="text");
        expect(body && JSON.parse(body.text)).toMatchObject({
          delivery:{state:"published",replyRef:fixtureGeneration + ":pi/"+receipt.replyEntryId},pendingFinal:false,
        });
        return fauxAssistantMessage("第二项刚才已经发给你了。");
      },
    ]);
    await ipc("send",{text:"第二项已经发了吗？"});
    await vi.waitFor(async()=>expect((await ipc("view") as MintBotView).messages.at(-1)?.text)
      .toBe("第二项刚才已经发给你了。"),{timeout:5000});
    expect(ledger.notices()).toHaveLength(1);

    const noReply=randomUUID();
    worker(noReply,"第三项核对");
    faux.setResponses([
      fauxAssistantMessage(fauxToolCall("finish_task_report",{outcome:"delivered"},{id:"only-status"}),{stopReason:"toolUse"}),
      fauxAssistantMessage([]),
    ]);
    ledger.transition({runId:noReply,state:"result",result:"尚无 MiBo 答复的执行端正文"},1);
    await ipc("refresh-tasks");
    await vi.waitFor(()=>expect(ledger.deliveryReceipts([noReply],Infinity).get(noReply)).toMatchObject({state:"interrupted"}));
    expect(ledger.hasUnpublishedFinal(noReply)).toBe(true);
    expect(ledger.notices()).toHaveLength(1);
    expect((await ipc("view") as MintBotView).messages.some(row=>row.text.includes("执行端正文"))).toBe(false);

    const failed=randomUUID();
    worker(failed,"第四项核对");
    const failureReply="第四项没有完成，原始资料无法访问。";
    faux.setResponses([context=>{
      expect(JSON.stringify(context.messages)).toContain("原始资料无法访问");
      return fauxAssistantMessage(failureReply);
    }]);
    ledger.transition({runId:failed,state:"failed",error:"原始资料无法访问"},1);
    await ipc("refresh-tasks");
    await vi.waitFor(async()=>{
      expect(ledger.details(failed)[0]).toMatchObject({state:"failed",mainReview:{outcome:"partial",text:failureReply}});
      expect((await ipc("view") as MintBotView).messages.filter(message=>message.text===failureReply)).toHaveLength(1);
    });

    const incomplete=randomUUID();
    worker(incomplete,"第五项核对");
    const workerReport="已核对目录。".repeat(350)+"仍缺实际运行回执。";
    const partialReply="第五项已核对目录，实际运行还待补验。";
    faux.setResponses([context=>{
      expect(JSON.stringify(context.messages)).toContain("仍缺实际运行回执。");
      return fauxAssistantMessage(partialReply);
    }]);
    ledger.report(incomplete,1,"terminal","incomplete",workerReport);
    ledger.transition({runId:incomplete,state:"result",result:workerReport},1);
    await ipc("refresh-tasks");
    await vi.waitFor(async()=>{
      expect(ledger.details(incomplete)[0]).toMatchObject({state:"attention",mainReview:{outcome:"partial",text:partialReply}});
      expect(ledger.deliveryReceipts([incomplete],Infinity).get(incomplete)).toMatchObject({state:"published"});
      expect((await ipc("view") as MintBotView).messages.filter(message=>message.text===partialReply)).toHaveLength(1);
    });
  } finally {
    release.release();
    await fixture.pause?.(true); fixture.pause=undefined;fixture.handlers.clear();
    vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
  }
},15000);
