import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { getCurrentTools } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { desktopScheduledTasks } from "./desktop";
import { AgentService } from "../agent-service";
import { getActiveModel, getModelRuntime } from "../pi-init";
import { getNativeConfig } from "../native-config";
import { Store } from "../store";

const { notice, handlers } = vi.hoisted(() => ({ notice: vi.fn(), handlers: new Map<string, (...args: never[]) => unknown>() }));
vi.mock("electron", () => ({
  app: { isPackaged: false, getPath: () => os.tmpdir() },
  BrowserWindow: { getAllWindows: () => [], getFocusedWindow: () => null },
  ipcMain: { handle: (channel: string, handler: (...args: never[]) => unknown) => handlers.set(channel, handler) },
  Notification: class {
    static isSupported() { return true; }
    constructor(private data: object) {}
    show() { notice(this.data); }
  },
}));
vi.mock("../pi-init", async original => ({ ...await original<object>(), getActiveModel: vi.fn(), getModelRuntime: vi.fn() }));
vi.mock("../native-config", async original => ({ ...await original<object>(), getNativeConfig: vi.fn() }));
vi.mock("../mcp-runtime", () => ({ createMcpSessionExtensions: async () => [], disposeMcpSession: async () => {} }));

it("restores the originating Pi conversation, then queues a single repeat behind a live user turn", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-schedule-desktop-"));
  const cwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  fs.mkdirSync(cwd);
  fs.mkdirSync(agentDir);
  fs.writeFileSync(path.join(cwd, "release.txt"), "fixture-version=3.0.0");
  vi.stubEnv("EASYMINT_HOME", root);
  vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
  const home = vi.spyOn(os, "homedir").mockReturnValue(root);
  const time = Date.parse("2026-12-06T01:00:00Z");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(time - 60_000);
  const store = new Store(root);
  store.saveSettings({ ...store.getSettings(), memory: { enabled: false, background: false } });
  store.saveProjects([{ id: "fixture-project", path: cwd, name: "夹具", createdAt: "2026-12-01", lastOpenedAt: "2026-12-01", status: "development", description: "" }]);
  const runMintBot = vi.fn(async () => ({ text: "本测试的执行目标是开发会话或独立会话。", failed: true }));
  const service = desktopScheduledTasks(store, "https://example.invalid/", (): AgentService => host, runMintBot);
  const host = new AgentService(store, service);
  let releaseBusy!: () => void;
  const userReply = new Promise<void>(resolve => { releaseBusy = resolve; });
  try {
    const runtime = await ModelRuntime.create({ modelsPath: null, authPath: path.join(root, "auth.json"), allowModelNetwork: false });
    const faux = fauxProvider({ provider: "schedule-fixture", models: [{ id: "fixture" }], tokensPerSecond: 0 });
    runtime.registerNativeProvider(faux.provider);
    await runtime.refresh({ allowNetwork: false });
    const model = runtime.getModel("schedule-fixture", "fixture")!;
    vi.mocked(getActiveModel).mockResolvedValue(model);
    vi.mocked(getModelRuntime).mockResolvedValue(runtime);
    vi.mocked(getNativeConfig).mockResolvedValue({ modelConfigRevision: () => "fixture", getRuntime: async () => runtime } as never);
    const requirements = "检查发布文件并给出版本。";
    let chatTools: string[];
    faux.setResponses([
      context => {
        chatTools = getCurrentTools(context.messages).map(tool => tool.name).sort();
        expect(chatTools).toContain("create_scheduled_task");
        return fauxAssistantMessage(fauxToolCall("create_scheduled_task", {
          kind: "agent", title: "检查发布", instructions: requirements, repeat: "once", date: "2026-12-06", timeZone: "Asia/Shanghai", time: "09:00",
        }), { stopReason: "toolUse" });
      },
      context => {
        expect(JSON.stringify(context.messages)).toContain("awaiting_confirmation");
        return fauxAssistantMessage("九点的检查已拟好，等你确认。");
      },
      context => {
        expect(getCurrentTools(context.messages).map(tool => tool.name).sort()).toEqual(chatTools);
        expect(JSON.stringify(context.messages)).toContain(requirements);
        expect(JSON.stringify(context.messages)).toContain("九点的检查已拟好");
        return fauxAssistantMessage(fauxToolCall("read", { path: "release.txt" }), { stopReason: "toolUse" });
      },
      context => {
        expect(JSON.stringify(context.messages)).toContain("fixture-version=3.0.0");
        return fauxAssistantMessage(fauxToolCall("mark_important_update", {}), { stopReason: "toolUse" });
      },
      fauxAssistantMessage("已经核对发布文件。版本为 3.0.0。"),
      async context => {
        expect(JSON.stringify(context.messages)).toContain("先回答我的另一件事");
        await userReply;
        return fauxAssistantMessage("已正常回答另一件事。");
      },
      context => {
        expect(getCurrentTools(context.messages).map(tool => tool.name).sort()).toEqual(chatTools);
        expect(JSON.stringify(context.messages)).toContain("版本为 3.0.0");
        expect(JSON.stringify(context.messages)).toContain("已正常回答另一件事");
        return fauxAssistantMessage("版本仍为 3.0.0，本次无变化。");
      },
      context => {
        expect(getCurrentTools(context.messages).map(tool => tool.name).sort()).toEqual(chatTools);
        expect(JSON.stringify(context.messages)).toContain("版本仍为 3.0.0");
        expect(JSON.stringify(context.messages)).toContain("在 B 继续核对导出。");
        return fauxAssistantMessage("B 已按计划核对导出。");
      },
      context => {
        expect(JSON.stringify(context.messages)).toContain("按计划内容提醒用户");
        expect(JSON.stringify(context.messages)).toContain("B 已按计划核对导出");
        return fauxAssistantMessage("记得回来看导出结果。");
      },
      context => {
        const input = JSON.stringify(context.messages);
        expect(input).toContain("用独立会话做一次复核。");
        expect(input).not.toContain("B 已按计划核对导出");
        return fauxAssistantMessage("独立会话已完成核对。secret: false");
      },
    ]);
    service.start();
    const chat = await host.sendMessage(cwd, "请九点在这条会话检查发布。", null, "standard", {} as never);
    await host.findActiveChat(chat.sessionId)?.promptDone;
    expect(service.list()).toEqual([]);
    const frame = { url: "https://example.invalid/" };
    const event = { senderFrame: frame, sender: { mainFrame: frame } };
    const invoke = (channel: string, value: unknown) => (handlers.get(channel) as (...args: unknown[]) => unknown)(event, value);
    const [review] = invoke("schedule:reviews", chat.sessionId) as import("../../../shared/background-plan-review").BackgroundPlanReview[];
    expect(review).toMatchObject({ title: "检查发布", description: requirements, target: cwd });
    const decision = { id: review.id, sessionId: chat.sessionId, approved: true };
    expect(() => invoke("schedule:decide-review", { ...decision, sessionId: "other-session" })).toThrow("已失效");
    expect(service.list()).toEqual([]);
    invoke("schedule:decide-review", decision);
    expect(() => invoke("schedule:decide-review", decision)).toThrow("已失效");
    const plan = service.list()[0].task;
    expect(plan).toMatchObject({ projectId: "fixture-project", nextAt: time, notification: "important", sessionTarget: { kind: "development", sessionId: chat.sessionId } });
    await host.killChat(chat.chatId);
    expect(host.findActiveChat(chat.sessionId)).toBeUndefined();
    expect(notice).not.toHaveBeenCalled();
    vi.setSystemTime(time);
    service.wake();
    await vi.waitFor(() => expect(service.list()[0].runs[0]).toMatchObject({ state: "completed", result: "已经核对发布文件。版本为 3.0.0。" }));
    expect(notice).toHaveBeenCalledExactlyOnceWith({ title: "检查发布", body: "已经核对发布文件。版本为 3.0.0。" });
    expect(host.findActiveChat(chat.sessionId)?.sessionId).toBe(chat.sessionId);
    const ended = service.list()[0].task;
    expect(ended.state).toBe("ended");
    await host.sendMessage(cwd, "先回答我的另一件事。", chat.sessionId, "standard", undefined);
    service.runNow(ended.id, ended.revision);
    service.runNow(ended.id, ended.revision);
    expect(service.list()[0].runs.map(run => run.state)).toEqual(["queued", "completed"]);
    releaseBusy();
    await vi.waitFor(() => expect(service.list()[0].runs[0]).toMatchObject({ state: "completed", result: "版本仍为 3.0.0，本次无变化。" }));
    expect(notice).toHaveBeenCalledTimes(1);
    const manager = host.findActiveChat(chat.sessionId)?.session?.sessionManager;
    expect(manager?.getSessionId()).toBe(chat.sessionId);
    expect(manager?.getBranch().filter(entry => entry.type === "custom_message" && (entry.details as { kind?: string } | undefined)?.kind === "scheduled")).toHaveLength(2);
    expect(fs.existsSync(path.join(root, "scheduled-tasks", "sessions", plan.id))).toBe(false);

    const origin = { kind: "mintbot", generation: "initial", requestId: "mibo-user-request" } as const;
    const target = { kind: "development", sessionId: chat.sessionId, projectId: "fixture-project", cwd } as const;
    const once = { repeat: "once", date: "2026-12-06", timeZone: "Asia/Shanghai" } as const;
    const direct = service.createForBot({ kind: "agent", title: "定时核对导出", instructions: "在 B 继续核对导出。",
      schedule: { ...once, time: "09:10" }, notification: "all" }, origin, "direct", target);
    const reminder = service.createForBot({ kind: "reminder", title: "在 B 提醒", instructions: "提醒用户看导出结果。",
      schedule: { ...once, time: "09:20" } }, origin, "reminder", target);
    const independent = service.createForBot({ kind: "agent", title: "独立复核", instructions: "用独立会话做一次复核。",
      schedule: { ...once, time: "09:30" }, newSession: true }, origin, "independent");
    await host.killChat(host.findActiveChat(chat.sessionId)!.chatId);

    for (const [task, reply] of [
      [direct, "B 已按计划核对导出。"],
      [reminder, "记得回来看导出结果。"],
      [independent, "独立会话已完成核对。secret: false"],
    ] as const) {
      vi.setSystemTime(task.nextAt!);
      service.wake();
      await vi.waitFor(() => expect(service.read(task.id, origin.generation)?.runs[0]).toMatchObject({ state: "completed", result: reply }));
    }
    const resumed = host.findActiveChat(chat.sessionId)?.session?.sessionManager;
    expect(resumed?.getSessionId()).toBe(chat.sessionId);
    expect(resumed?.getBranch().filter(entry => entry.type === "custom_message" && (entry.details as { kind?: string } | undefined)?.kind === "scheduled")).toHaveLength(4);
    expect(notice).toHaveBeenCalledWith({ title: "在 B 提醒", body: "记得回来看导出结果。" });
    expect(fs.readdirSync(path.join(root, "scheduled-tasks", "sessions"))).toEqual([independent.id]);
    expect(runMintBot).not.toHaveBeenCalled();
  } finally {
    releaseBusy();
    await Promise.all([host.shutdown(), service.close()]);
    vi.useRealTimers();
    vi.unstubAllEnvs();
    home.mockRestore();
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 25_000);
