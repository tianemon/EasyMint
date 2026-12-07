import { mkdirSync, realpathSync } from "node:fs";
import path from "node:path";
import { BrowserWindow, ipcMain, Notification, type IpcMainInvokeEvent } from "electron";
import { z } from "zod";
import type { ScheduledTaskOptions } from "../../../shared/scheduled-tasks";
import type { ThinkingLevelValue } from "../../../shared/thinking-levels";
import { emHome } from "../../utils/paths";
import { getModelRuntime } from "../pi-init";
import { supportedThinkingLevelsOfSpec } from "../pi-init-static";
import { bindProjectDirectory, sameProjectDirectory } from "../project-directory";
import type { Store } from "../store";
import { t } from "../ui-language";
import type { AgentService } from "../agent-service";
import { runScheduledDevelopment } from "./conversation";
import { ScheduledTasks, type RunScheduledChat } from "./service";
import { backgroundPlanDecision, backgroundPlanReviews } from "../background-plan-review";
import { broadcast } from "../ipc-broadcast";
import { runIndependentScheduledSession } from "./agent";

export function desktopScheduledTasks(store: Store, rendererEntry: string, agents: () => AgentService, runMintBot?: RunScheduledChat, owner?: "desktop"): ScheduledTasks {
  const EM_HOME = emHome();
  const root = path.join(EM_HOME, "scheduled-tasks");
  const workspace = path.join(EM_HOME, "scheduled-workspace");
  const allowed = new URL(rendererEntry).href;
  const desktopPage = (url: string) => {
    const entry = URL.parse(url);
    if (!entry) return false;
    const route = entry.hash.split("?", 1)[0];
    entry.hash = "";
    return entry.href === allowed && (!route || route === "#/" || route.startsWith("#/project/"));
  };
  const windows = () => BrowserWindow.getAllWindows().filter(window =>
    !window.isDestroyed() && !window.webContents.isDestroyed() && desktopPage(window.webContents.getURL()));
  const service = new ScheduledTasks({
    file: path.join(root, "schedules.sqlite"),
    owner,
    workspace(projectId, sessionTarget) {
      if (projectId) {
        const project = store.getProjects().find(item => item.id === projectId);
        if (!project) throw new Error("定时计划的项目已移除，请重新选择项目。");
        const directory = bindProjectDirectory(project.path);
        if (sessionTarget?.kind === "development" && !sameProjectDirectory(directory, bindProjectDirectory(sessionTarget.cwd))) {
          throw new Error("定时计划的目标会话属于其他工作目录。");
        }
        return directory;
      }
      if (sessionTarget?.kind === "development") return bindProjectDirectory(sessionTarget.cwd);
      mkdirSync(workspace, { recursive: true });
      const target = bindProjectDirectory(workspace);
      if (target.cwd !== path.join(realpathSync.native(EM_HOME), "scheduled-workspace")) throw new Error("定时工作区位置已变化。");
      return target;
    },
    async execute(task, run, target, previousSession) {
      if (task.sessionTarget?.kind === "development") {
        return runScheduledDevelopment(agents(), task.sessionTarget, task, run, target);
      }
      if (task.sessionTarget?.kind === "mintbot") {
        if (!runMintBot) throw new Error("未接通 MiBo 的定时执行入口。");
        return runMintBot(task, run);
      }
      return runIndependentScheduledSession(store,root,task,run,target,previousSession);
    },
    changed() { for (const window of windows()) window.webContents.send("schedule:changed"); },
    notify({ title, body, scheduledAt, timeZone, late }) {
      const summary = body.slice(0, 240);
      const time = new Date(scheduledAt).toLocaleString(undefined, { timeZone, timeZoneName: "short" });
      const message = late ? t("scheduledTasks.lateNotice", { time, body: summary }) : summary;
      const focused = windows().find(window => window.isFocused());
      if (focused) focused.webContents.send("schedule:notice", { title, body: message });
      else if (Notification.isSupported()) new Notification({ title, body: message }).show();
    },
  });

  function check(event: IpcMainInvokeEvent) {
    const frame = event.senderFrame;
    if (!frame || frame !== event.sender.mainFrame || !desktopPage(frame.url)) throw new Error("Scheduled tasks require the desktop app");
  }

  const key = { id: z.uuid(), revision: z.number().int().positive() };
  const change = z.discriminatedUnion("action", [
    z.object({ action: z.literal("create"), input: z.unknown() }).strict(),
    z.object({ action: z.literal("edit"), ...key, input: z.unknown() }).strict(),
    z.object({ action: z.literal("stop_run"), runId: z.uuid() }).strict(),
    z.object({ action: z.enum(["pause", "resume", "end", "run"]), ...key }).strict(),
  ]);
  ipcMain.handle("schedule:list", event => { check(event); return service.list(); });
  const sessionKey = z.string().min(1).max(200);
  ipcMain.handle("schedule:reviews", (event, raw: unknown) => {
    check(event);
    return backgroundPlanReviews.list({ kind: "development", id: sessionKey.parse(raw) });
  });
  ipcMain.handle("schedule:decide-review", (event, raw: unknown) => {
    check(event);
    const { sessionId, ...decision } = backgroundPlanDecision.extend({ sessionId: sessionKey }).parse(raw);
    try { backgroundPlanReviews.decide({ kind: "development", id: sessionId }, decision); }
    finally { broadcast("schedule:reviews-changed", { sessionId }); }
  });
  ipcMain.handle("schedule:options", async (event): Promise<ScheduledTaskOptions> => {
    check(event);
    const projects = store.getProjects().map(({ id, name, path }) => ({ id, name, path }));
    try {
      const runtime = await getModelRuntime(store);
      const models = (await runtime.getAvailable()).map(model => ({
        id: model.id, name: model.name, provider: model.provider, providerName: runtime.getProvider(model.provider)?.name ?? model.provider,
        thinking: (supportedThinkingLevelsOfSpec(model) ?? []) as ThinkingLevelValue[],
      }));
      return { projects, models };
    } catch { return { projects, models: [] }; }
  });
  ipcMain.handle("schedule:update", (event, raw: unknown) => {
    check(event);
    const input = change.parse(raw);
    if (input.action === "create") return service.save(input.input);
    if (input.action === "edit") return service.save(input.input, input);
    if (input.action === "stop_run") return service.stopRun(input.runId);
    if (input.action === "run") return service.runNow(input.id, input.revision);
    return service.setState(input.id, input.revision, input.action);
  });
  return service;
}
