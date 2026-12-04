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

it("registers from a development turn and runs a separate Pi conversation on each due slot", async () => {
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
  const service = desktopScheduledTasks(store, "https://example.invalid/");
  const host = new AgentService(store, service);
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
    faux.setResponses([
      context => {
        expect(getCurrentTools(context.messages).map(tool => tool.name)).toContain("create_scheduled_task");
        return fauxAssistantMessage(fauxToolCall("create_scheduled_task", {
          kind: "agent", title: "检查发布", instructions: requirements, repeat: "daily", timeZone: "Asia/Shanghai", time: "09:00",
        }), { stopReason: "toolUse" });
      },
      context => {
        expect(JSON.stringify(context.messages)).toContain("fixture-project");
        return fauxAssistantMessage("已安排每天九点检查。");
      },
      context => {
        const tools = getCurrentTools(context.messages).map(tool => tool.name);
        expect(tools).toContain("mark_important_update");
        expect(tools).not.toContain("create_scheduled_task");
        expect(JSON.stringify(context.messages)).toContain(requirements);
        expect(JSON.stringify(context.messages)).not.toContain("已安排每天九点检查");
        return fauxAssistantMessage(fauxToolCall("read", { path: "release.txt" }), { stopReason: "toolUse" });
      },
      context => {
        expect(JSON.stringify(context.messages)).toContain("fixture-version=3.0.0");
        return fauxAssistantMessage(fauxToolCall("mark_important_update", {}), { stopReason: "toolUse" });
      },
      fauxAssistantMessage("已经核对发布文件。版本为 3.0.0。"),
      context => {
        expect(JSON.stringify(context.messages)).toContain("版本为 3.0.0");
        return fauxAssistantMessage("版本仍为 3.0.0，本次无变化。");
      },
    ]);
    service.start();
    const chat = await host.sendMessage(cwd, "请每天九点检查发布。", null, "standard", {} as never);
    await host.findActiveChat(chat.sessionId)?.promptDone;
    const plan = service.list()[0].task;
    expect(plan).toMatchObject({ projectId: "fixture-project", nextAt: time, notification: "important" });
    expect(notice).not.toHaveBeenCalled();
    vi.setSystemTime(time);
    service.wake();
    await vi.waitFor(() => expect(service.list()[0].runs[0]).toMatchObject({ state: "completed", result: "已经核对发布文件。版本为 3.0.0。" }));
    expect(notice).toHaveBeenCalledExactlyOnceWith({ title: "检查发布", body: "已经核对发布文件。版本为 3.0.0。" });
    vi.setSystemTime(time + 86_400_000);
    service.wake();
    await vi.waitFor(() => expect(service.list()[0].runs[0]).toMatchObject({ state: "completed", result: "版本仍为 3.0.0，本次无变化。" }));
    expect(notice).toHaveBeenCalledTimes(1);
    expect(fs.readdirSync(path.join(root, "scheduled-tasks", "sessions", plan.id)).filter(file => file.endsWith(".jsonl"))).toHaveLength(1);
  } finally {
    await Promise.all([host.shutdown(), service.close()]);
    vi.useRealTimers();
    vi.unstubAllEnvs();
    home.mockRestore();
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 25_000);
