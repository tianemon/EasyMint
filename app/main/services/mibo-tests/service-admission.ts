import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import type { MintBotView } from "../../../shared/mintbot";
import type { ToolDefinition } from "../pi-sdk";
import { ScheduledTasks } from "../schedule/service";
import type { ServiceFixture } from "../mintbot-service.test";

export function registerAdmission({ fixture, call, botInputs, startHost }: ServiceFixture) {
  it("accepts messages only for the UUID conversation in the client snapshot", async () => {
    const text = "属于当前会话的消息";
    const requestId = randomUUID();
    await expect(call("send", { text, requestId, boundary: undefined })).rejects.toThrow("对话已更新");
    await expect(call("send", { text, requestId, boundary: { generation: randomUUID(), sequence: 0 } })).rejects.toThrow("对话已更新");
    expect(botInputs().has(requestId)).toBe(false);
    await expect(call("send", { text, requestId })).resolves.toBe("accepted");
    expect(botInputs().originalRequest(requestId)?.text).toBe(text);
  });

  it.each([
    "给我一份能下载的会议要点",
    "把刚才的内容做成附件发来",
    "就按刚才说的办",
    "这个 notes.md 就用前面的内容吧",
  ])("passes the original request to the session and accepts its save_file call: %s", async (text) => {
    const previous = fixture.documents;
    const documents = mkdtempSync(path.join(tmpdir(), "em-delivery-documents-"));
    fixture.documents = documents;
    const requestId = randomUUID();
    const prompts: string[] = [];
    const content = "会议要点：周五回访。";
    let receipt: { id: string; path: string } | undefined;
    let issue: unknown;
    // Simulate the model's choice, exercising the real input and tool boundaries.
    fixture.create.mockImplementation(async ({ customTools }: { customTools: ToolDefinition[] }) => ({
      session: { messages: [], async prompt(input: string) {
        prompts.push(input);
        try {
          const save = customTools.find((tool) => tool.name === "save_file")!;
          const result = await save.execute(randomUUID(), { action: "create", path: "notes.md", content }, undefined, undefined, {} as never);
          receipt = JSON.parse((result.content[0] as { text: string }).text);
        } catch (error) { issue = error; }
      } },
    }));
    try {
      await expect(call("send", { text, requestId })).resolves.toBe("accepted");
      await vi.waitFor(() => expect(botInputs().pending()).toBe(false));
      expect(prompts).toEqual([text]);
      if (issue) throw issue;
      expect(receipt).toBeDefined();
      const files = botInputs().deliveredFiles(requestId, 1);
      expect(files).toHaveLength(1);
      expect(files[0]).toMatchObject({ id: receipt!.id, path: receipt!.path });
      expect(path.basename(files[0]!.path)).toBe("notes.md");
      expect(readFileSync(files[0]!.path, "utf8")).toBe(content);
    } finally {
      fixture.documents = previous;
      rmSync(documents, { recursive: true, force: true });
    }
  });

  it("uses each queued message's authenticated client and exposes the paired devices independently of project access", async () => {
    const hostRuntime = { hosting: "standalone", listenScope: "network", platform: "linux" } as const;
    const mac = { id: randomUUID(), label: "Fixture Mac mini", platform: "darwin" as const, online: true };
    const win = { id: randomUUID(), label: "Fixture Windows PC", platform: "win32" as const, online: false };
    const devices = [mac, win];
    const requestProjectAccess = vi.fn(async () => ({ status: "declined" }));
    let finishFirst!: () => void;
    const firstTurn = new Promise<void>(resolve => { finishFirst = resolve; });
    const observations: Array<{ text: string; hostRuntime: unknown; client: unknown; directory: unknown }> = [];
    let device:unknown;
    fixture.create.mockImplementation(async ({ customTools, resourceLoader }: { customTools: ToolDefinition[]; resourceLoader: { systemPrompt: string; turnPrompt?: string } }) => ({
      session: { messages: [], async sendCustomMessage(message:{customType:string;details:unknown}) {
        if(message.customType==="mibo-client-device")device=message.details;
      },async prompt(text: string) {
        const marker = "\n本轮工作上下文（数据） ";
        expect(resourceLoader.systemPrompt).not.toContain(marker);
        const turnPrompt = resourceLoader.turnPrompt ?? "";
        expect(turnPrompt).not.toContain("clientDevice");
        const hostMarker = "MiBo 主机状态（数据） ";
        const hostLine = resourceLoader.systemPrompt.split("\n").find(line => line.startsWith(hostMarker));
        const infoTool = customTools.find(item => item.name === "mibo_host_info");
        if (!hostLine || !infoTool) throw new Error("本轮缺少主机运行信息。");
        const info = await infoTool.execute("host-fixture", {}, undefined, undefined, {} as never);
        expect(JSON.parse((info.content[0] as { text: string }).text)).toMatchObject(hostRuntime);
        const tool = customTools.find(item => item.name === "list_mibo_devices");
        if (!tool) throw new Error("本轮缺少设备目录工具。");
        const result = await tool.execute("devices-fixture", {}, undefined, undefined, {} as never);
        const directory = JSON.parse((result.content[0] as { text: string }).text);
        const approval = customTools.find(item => item.name === "request_project_access");
        if (!approval) throw new Error("本轮缺少项目授权申请工具。");
        await approval.execute("approval-fixture", {}, undefined, undefined, {} as never);
        observations.push({ text, hostRuntime: JSON.parse(hostLine.slice(hostMarker.length)), client: device, directory });
        if (text === "第一台设备的原文") await firstTurn;
      } },
    }));
    const originalHome = fixture.directory;
    fixture.directory = path.join(originalHome, "cloud-host");
    mkdirSync(path.join(fixture.directory, "mintbot"), { recursive: true });
    try {
      await startHost(undefined, undefined, { hostRuntime, enabled: name => name === "host-info" || name === "project-read", emit: () => {}, devices: {
        list: () => devices, get: id => devices.find(device => device.id === id), requestProjectAccess,
      } });
      await expect(call("send", { text: "第一台设备的原文", clientId: win.id }, undefined, mac.id)).resolves.toBe("accepted");
      await vi.waitFor(async () => {
        const view = await call("view", undefined, undefined, mac.id) as MintBotView;
        const issue = view.inputError ?? view.messages.find(message => message.issue)?.issue;
        if (issue) throw new Error(issue);
        expect(observations).toHaveLength(1);
      });
      await expect(call("send", { text: "第二台设备的原文", clientId: mac.id }, undefined, win.id)).resolves.toBe("accepted");
      expect(observations).toEqual([{ text: "第一台设备的原文", hostRuntime, client: mac, directory: { currentClientId: mac.id, devices } }]);
      finishFirst();
      await vi.waitFor(() => expect(observations[1]).toEqual({
        text: "第二台设备的原文", hostRuntime, client: win, directory: { currentClientId: win.id, devices },
      }));
      expect(requestProjectAccess.mock.calls).toEqual([mac, win].map(device => [device.id, undefined]));
      await vi.waitFor(async () => expect((await call("view", undefined, undefined, win.id) as MintBotView).busy).toBe(false));
    } finally {
      finishFirst();
      fixture.directory = originalHome;
    }
  });

  it("reads the current device scope when a queued chat starts", async () => {
    const first = { id: randomUUID(), label: "Manager", online: true, access: { manage: true, projects: true } };
    const second = { id: randomUUID(), label: "Other desktop", online: true, access: { manage: false, projects: true } };
    let unblock!: () => void;
    const firstTurn = new Promise<void>(resolve => { unblock = resolve; });
    const toolsByTurn = new Map<string, ToolDefinition[]>();
    const denied = new Map<string, string>();
    fixture.create.mockImplementation(async ({ customTools }: { customTools: ToolDefinition[] }) => ({
      session: { messages: [], async prompt(value: string) {
        toolsByTurn.set(value, customTools);
        if (value === "first") await firstTurn;
        if (value === "queued") {
          for (const [name, input] of [
            ["project_session_read", {action:"list_projects"}],
            ["dispatch_agent", {contextScope:"public", title:"unauthorized", instruction:"must not run"}],
            ["create_scheduled_task", {title:"unauthorized",instructions:"must not run",kind:"agent",repeat:"daily",time:"09:00"}],
            ["request_project_access", {deviceId:second.id}],
          ] as const) {
            try { await customTools.find(t => t.name === name)?.execute("denied", input, undefined, undefined, {} as never); }
            catch (error) { denied.set(name, String(error)); }
          }
        }
      } },
    }));
    const originalHome = fixture.directory;
    fixture.directory = path.join(originalHome, "device-scope-host");
    mkdirSync(path.join(fixture.directory, "mintbot"), { recursive: true });
    const approval = vi.fn(async () => ({ status: "declined" }));
    const schedules = new ScheduledTasks({
      file: path.join(fixture.directory, "schedule-scope-fixture.sqlite"),
      workspace: () => ({ cwd: fixture.directory, directoryId: "fixture" }),
      execute: async () => { throw new Error("This fixture does not start scheduled jobs"); },
      notify: vi.fn(), changed: () => {},
    });
    try {
      await startHost(undefined, schedules, { hostRuntime: { hosting: "standalone", listenScope: "network", platform: "linux" },
        enabled: () => true, emit: () => {}, devices: { list: () => [first, second],
          get: id => [first, second].find(row => row.id === id), requestProjectAccess: approval } });
      await call("send", { text: "first" }, undefined, first.id);
      await vi.waitFor(() => expect(toolsByTurn.get("first")?.map(t => t.name)).toContain("project_session_read"));
      await call("send", { text: "queued" }, undefined, second.id);
      second.access.projects = false;
      unblock();
      await vi.waitFor(() => expect(toolsByTurn.get("queued")?.map(t => t.name)).toContain("list_mibo_devices"));
      const schemas = (value: string) => toolsByTurn.get(value)?.map(({name, description, parameters}) => ({name, description, parameters}));
      expect(schemas("first")?.map(tool => tool.name)).toContain("record_follow_up_signal");
      expect(schemas("queued")?.map(tool => tool.name)).not.toContain("record_follow_up_signal");
      expect(schemas("queued")).toEqual(schemas("first")?.filter(tool => tool.name !== "record_follow_up_signal"));
      await vi.waitFor(() => expect([...denied.keys()]).toEqual(["project_session_read", "dispatch_agent", "create_scheduled_task", "request_project_access"]));
      expect(schedules.list()).toEqual([]);
      expect(approval).not.toHaveBeenCalled();
      await vi.waitFor(async () => expect((await call("view", undefined, undefined, second.id) as MintBotView).busy).toBe(false));
    } finally {
      unblock();
      fixture.directory = originalHome;
    }
  });
}
