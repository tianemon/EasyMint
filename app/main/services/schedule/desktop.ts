import { existsSync, mkdirSync, realpathSync } from "node:fs";
import path from "node:path";
import { BrowserWindow, ipcMain, Notification, type IpcMainInvokeEvent } from "electron";
import { z } from "zod";
import type { ScheduledTaskOptions } from "../../../shared/scheduled-tasks";
import { resolveThinkingLevel, type ThinkingLevelValue } from "../../../shared/thinking-levels";
import { emAgentDir, emHome } from "../../utils/paths";
import { maskSecrets } from "../../utils/secret-mask";
import { backgroundShellRegistry } from "../background-shell/registry";
import { createWebTools } from "../builtin-mcp";
import { permissionService } from "../permission/agent-permission-service";
import { getActiveModel, getModelRuntime } from "../pi-init";
import { supportedThinkingLevelsOfSpec } from "../pi-init-static";
import { createPiSession, disposePiSession, resumePiSession } from "../pi-session";
import { bindProjectDirectory, sameProjectDirectory } from "../project-directory";
import { revokeWindowsExecutionOwners } from "../sandbox/windows-execution-manager";
import type { Store } from "../store";
import { t } from "../ui-language";
import type { AgentService } from "../agent-service";
import { runScheduledDevelopment, scheduledInstruction, scheduledReply } from "./conversation";
import { ScheduledTasks, type RunScheduledChat } from "./service";
import { createImportantUpdateTool } from "./tool";

export function desktopScheduledTasks(store: Store, rendererEntry: string, agents: () => AgentService, runMintBot?: RunScheduledChat): ScheduledTasks {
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
      if (!task.newSession && task.sessionTarget?.kind === "development") {
        return runScheduledDevelopment(agents(), task.sessionTarget, task, run, target);
      }
      if (!task.newSession && task.sessionTarget?.kind === "mintbot") {
        if (!runMintBot) throw new Error("未接通 MiBo 的定时执行入口。");
        return runMintBot(task, run);
      }
      const { signal } = run;
      const { cwd } = target();
      const runtime = await getModelRuntime(store);
      const model = task.model ? (await runtime.getAvailable(task.model.provider, { signal }))
        .find(model => model.id === task.model?.id) : await getActiveModel(store);
      if (!model) throw new Error("定时计划的模型不可用，请检查模型配置。");
      const sessionDir = path.join(root, "sessions", task.id);
      mkdirSync(sessionDir, { recursive: true, mode: 0o700 });
      const resumeSessionFile = previousSession && existsSync(previousSession) ? previousSession : undefined;
      if (resumeSessionFile && path.dirname(realpathSync.native(resumeSessionFile)) !== realpathSync.native(sessionDir)) {
        throw new Error("定时计划的历史会话位置已变化。");
      }
      // Unattended execution uses the existing workspace sandbox, also respecting a global read-only mode.
      const mode = () => store.getSettings().chatPermissionMode === "readonly" ? "readonly" : "standard";
      const owner = `scheduled-${task.id}`;
      const authorize = permissionService.createCanUseTool(owner, cwd, undefined, mode);
      let important = false;
      const classify = task.notification === "important" ? await createImportantUpdateTool(() => {
        signal.throwIfAborted();
        important = true;
      }) : undefined;
      const extraTools = [
        ...(mode() === "readonly" ? [] : await createWebTools({ cancellableWeb: true })),
        ...(classify ? [classify] : []),
      ];
      target();
      const options = {
        cwd, sessionDir, resumeSessionFile, agentDir: emAgentDir(), store, model, deliveryMode: "task" as const,
        thinkingLevel: resolveThinkingLevel(task.thinking ?? store.getSettings().chatThinkingLevel ?? "medium", supportedThinkingLevelsOfSpec(model)) as ThinkingLevelValue,
        getPermissionMode: mode, extraTools, executionOwner: owner,
        systemPrompt: "你在 EasyMint 的本机定时会话中执行用户登记的本次计划。按本次说明与工作区规则推进，核对结果并写明结论、证据及阻塞。旧会话供本次比较与参考，以最新说明为准。后台没有等待用户输入的界面，需要用户决定的事在报告中说明。",
        canUseTool: (async (name, input, options) => {
          target();
          if (name === classify?.name) return { behavior: "allow" };
          const decision = await authorize(name, input, options);
          target();
          if (decision.behavior === "allow" && decision.executionPolicy) {
            const before = decision.assertExecutionCanStart;
            decision.assertExecutionCanStart = () => { target(); before?.(); };
          }
          return decision;
        }) satisfies NonNullable<Parameters<typeof createPiSession>[0]["canUseTool"]>,
      };
      const session = await (resumeSessionFile ? resumePiSession(options) : createPiSession(options));
      const shellOwner = session.sessionManager.getSessionId();
      const abort = () => {
        backgroundShellRegistry.stopBySession(shellOwner);
        void session.abort().catch(error => console.warn("[schedule]", maskSecrets((error as Error).message)));
      };
      signal.addEventListener("abort", abort, { once: true });
      try {
        target();
        const previous = session.sessionManager.getLeafId();
        run.started();
        await session.prompt(scheduledInstruction(task, run.at));
        await backgroundShellRegistry.waitForSession(shellOwner);
        signal.throwIfAborted();
        return { ...scheduledReply(session, previous), important, sessionFile: session.sessionManager.getSessionFile() };
      } catch (error) {
        signal.throwIfAborted();
        return { text: maskSecrets((error as Error).message), failed: true, sessionFile: session.sessionManager.getSessionFile() };
      } finally {
        signal.removeEventListener("abort", abort);
        backgroundShellRegistry.stopBySession(shellOwner);
        await Promise.all([disposePiSession(session), revokeWindowsExecutionOwners([owner, shellOwner])]);
      }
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
    z.object({ action: z.enum(["pause", "resume", "end", "run"]), ...key }).strict(),
  ]);
  ipcMain.handle("schedule:list", event => { check(event); return service.list(); });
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
    if (input.action === "run") return service.runNow(input.id, input.revision);
    return service.setState(input.id, input.revision, input.action);
  });
  return service;
}
