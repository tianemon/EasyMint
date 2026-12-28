import { buildProjectEnvSection } from "./prompt-sections";
import { bindProjectDirectory, sameProjectDirectory } from "./project-directory";
export { sameProjectDirectory as sameWorkDirectory } from "./project-directory";
import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import type { MintBotCommandReceipt, MintBotTaskRun, MintBotVerificationTarget } from "../../shared/mintbot";
import { resolveThinkingLevel, type ThinkingLevelValue } from "../../shared/thinking-levels";
import { maskSecrets } from "../utils/secret-mask";
import { emHome } from "../utils/paths";
import { assertBundledRole, prepareWorkScope } from "./agent-templates";
import { appEventBus } from "./app-event-bus";
import { backgroundShellRegistry, type BackgroundShell } from "./background-shell/registry";
import type { MintBotHandoff } from "./mintbot-handoff";
import type { ResearchInbox } from "./mintbot-inbox";
import { messageText } from "./mintbot-tasks";
import { permissionService } from "./permission/agent-permission-service";
import { isPermissionModeTightening, normalizePermissionMode } from "./permission/execution-context";
import { resolveMintBotModel } from "./mintbot-model";
import { supportedThinkingLevelsOfSpec } from "./pi-init-static";
import { getSessionManagerClass, type ToolDefinition } from "./pi-sdk";
import { createPiSession } from "./pi-session";
import { releaseCreationOwnership, type ProjectService } from "./project-service";
import { revokeWindowsExecutionOwners } from "./sandbox/windows-execution-manager";
import { readCache } from "./session-cache";
import type { Store } from "./store";

export { bindRegisteredWorkProject } from "./project-directory";

export function workMode(store: Store, sessionId?: string) {
  return normalizePermissionMode(sessionId ? readCache(sessionId)?.permissionMode : store.getSettings().chatPermissionMode);
}

/** The launch grant is the ceiling. A live session or global restriction applies before the next tool. */
export function effectiveWorkMode(store: Store, target: NonNullable<MintBotTaskRun["workspace"]>) {
  const current = workMode(store, target.permissionSessionId);
  return isPermissionModeTightening(target.permissionMode, current) ? current : target.permissionMode;
}

export function planProjectVerification(
  proposed?: { label: string; command: string; expectedExitCode?: number }[],
): MintBotVerificationTarget[] | undefined {
  if (!proposed?.length) return;
  if (new Set(proposed.map(item => item.command)).size !== proposed.length) throw new Error("不同验证项须绑定不同命令。");
  return proposed.map((item, index) => ({ id: "verification-" + (index + 1), ...item }));
}

export async function openProjectWorker(opts: {
  store: Store; projects: ProjectService; task: MintBotTaskRun; file: string;
  workCwd: string;
  inbox: ResearchInbox; ledger: MintBotHandoff; tools: ToolDefinition[]; control: AbortController;
  shared?:ToolDefinition[];
  checkActive?: () => void;
  getWorkRules?: () => string;
}) {
  const { task, store, projects, file, workCwd, inbox, ledger, control } = opts;
  const role = task.preparedRole ?? prepareWorkScope("project-work");
  assertBundledRole(role);
  const target = task.workspace!;
  const signal = control.signal;
  const mode = () => {
    if (role.readOnly || role.profile === "project-read" || !ledger.scope(task.runId).web) return "readonly";
    return effectiveWorkMode(store, target);
  };
  function checkTarget() {
    opts.checkActive?.();
    signal.throwIfAborted();
    const project = projects.get(task.projectId!);
    if (!project?.exists || !sameProjectDirectory(target, bindProjectDirectory(project.path))) throw new Error("目标项目目录已变化，请重新确认工作位置。");
  }
  function checkScope() {
    checkTarget();
    const scope = ledger.scope(task.runId);
    if (scope.entries.some(e => e.kind === "scope" && e.version > inbox.requestVersion)) throw new Error("用户更新了范围，请先按最新要求继续。");
  }
  checkTarget();
  const [SM, model] = await Promise.all([getSessionManagerClass(), resolveMintBotModel(store, task.workerSettings?.model)]);
  if (!model) throw new Error("请先在 EasyMint 设置中选择可用模型。");
  const resuming = existsSync(file);
  const manager = resuming ? SM.open(file, path.dirname(file), workCwd) : SM.create(workCwd, path.dirname(file));
  const savedCwd = manager.getHeader()?.cwd;
  if (savedCwd !== workCwd && savedCwd !== target.cwd) throw new Error("保存的执行会话属于其他工作目录。");
  if (!resuming) manager.setSessionFile(file);
  const owner = manager.getSessionId();
  const authorize = permissionService.createCanUseTool(owner, target.cwd, undefined, mode);
  const release = appEventBus.subscribe(event => {
    if (event.channel !== "agent:permission-mode-changed" || !target.permissionSessionId) return;
    const data = event.data as { sessionId?: string; mode?: string };
    if (data.sessionId === target.permissionSessionId && isPermissionModeTightening(target.permissionMode, data.mode)) control.abort(new Error("目标会话的权限已收紧。"));
  });
  const stopShells = () => backgroundShellRegistry.stopBySession(owner);
  signal.addEventListener("abort", stopShells, { once: true });
  const close = async () => {
    release();
    signal.removeEventListener("abort", stopShells);
    stopShells();
    await revokeWindowsExecutionOwners([owner]);
  };
  try {
    let releasedCreation = false;
    type Operation = { subject: string; version: number; command?: MintBotCommandReceipt };
    const ops = new Map<string, Operation>();
    const backgroundOps = new Map<string, Operation>();
    const earlyExits = new Map<string, BackgroundShell>();
    let commandOrder = 0;
    function shellExit(shell: BackgroundShell, op: Operation) {
      const exitCode = Number.isInteger(shell.exitCode) && shell.exitCode! >= 0 ? shell.exitCode! : undefined;
      const interrupted = shell.stopped ? "后台命令已停止" : shell.exitCode === -1 ? "后台命令未能启动"
        : exitCode === undefined ? "后台命令退出状态不明" : undefined;
      const failed = !!interrupted || exitCode !== 0;
      ledger.report(task.runId, op.version, (failed ? "shell-failed:" : "shell-exit:") + shell.id,
        interrupted ? "operation" : "command_exit",
        shell.command + "\n" + (interrupted ?? "退出码 " + exitCode) + "\n" + shell.output,
        undefined, op.command && { ...op.command, processId: shell.id, exitCode, interrupted });
    }
    const waitForShells = () => backgroundShellRegistry.waitForSession(owner);
    checkTarget();
    const session = await createPiSession({
      cwd: target.cwd, agentDir: path.join(emHome(), "agent"), sessionDir: path.dirname(file), store, model,
      thinkingLevel: resolveThinkingLevel(task.workerSettings?.thinking ?? store.getSettings().chatThinkingLevel ?? "medium", supportedThinkingLevelsOfSpec(model)) as ThinkingLevelValue,
      workerRole: { caller: "mintbot", role, signal, checkTarget },
      mintBotWorker: { manager, shared:opts.shared?.map(tool=>({...tool,execute(...args:Parameters<ToolDefinition["execute"]>){checkScope();return tool.execute(...args)}})),inbox: { name: "mintbot-handoff", factory: inbox.extension } },
      systemPrompt: [buildProjectEnvSection(target.cwd), "在当前绑定的 EasyMint 项目执行任务。把结果交给 MiBo；有待决定事项时用 report_to_parent。",
        task.verificationTargets?.length ? "本次验证项：" + JSON.stringify(task.verificationTargets) : undefined].filter(Boolean).join("\n\n"),
      extraTools: opts.tools, deliveryMode: "task",
      getConversationSettings: opts.getWorkRules ? () => ({ 用户规则: opts.getWorkRules!() }) : undefined, getPermissionMode: mode, executionOwner: owner,
      async canUseTool(name, input, options) {
        if (name === "report_to_parent") { signal.throwIfAborted(); return { behavior: "allow" }; }
        checkScope();
        const decision = await authorize(name, input, options);
        checkScope();
        if (decision.behavior === "deny") ledger.report(task.runId, inbox.requestVersion, "denied:" + options.toolUseID,
          "operation", maskSecrets(decision.message));
        if (decision.behavior === "allow" && !releasedCreation && ["write", "edit", "bash", "powershell"].includes(name)) {
          releaseCreationOwnership(store, target.cwd);
          releasedCreation = true;
        }
        if (decision.behavior === "allow" && decision.executionPolicy) {
          const original = decision.assertExecutionCanStart;
          decision.assertExecutionCanStart = () => { checkScope(); original?.(); };
        }
        return decision;
      },
      onShellHumanAction(_command, action) {
        ledger.report(task.runId, inbox.requestVersion, "human:" + action.key, "decision",
          task.projectName + " 的命令可能需要你操作：" + action.hint);
      },
      onShellExit(shell) {
        const op = backgroundOps.get(shell.id);
        if (!op) { earlyExits.set(shell.id, shell); return; }
        backgroundOps.delete(shell.id);
        shellExit(shell, op);
      },
    });
    session.subscribe(event => {
      if (!("toolName" in event) || event.toolName === "report_to_parent") return;
      if (event.type === "tool_execution_start") {
        const args = (event.args ?? {}) as { command?: string; path?: string; file_path?: string };
        const op: Operation = { subject: String(args.command ?? args.path ?? args.file_path ?? ""), version: inbox.requestVersion };
        if ((event.toolName === "bash" || event.toolName === "powershell") && typeof args.command === "string") {
          const command = args.command.trim();
          const target = ledger.verification(task.runId, op.version).targets?.find(item => item.command === command)?.id;
          op.command = { attemptId: event.toolCallId, startedOrder: ++commandOrder,
            commandKey: createHash("sha256").update(command).digest("hex"), verificationId: target };
          ledger.report(task.runId, op.version, "command-start:" + event.toolCallId, "operation",
            `${event.toolName} ${op.subject}\n等待退出回执`, undefined, op.command);
        }
        ops.set(event.toolCallId, op);
      } else if (event.type === "tool_execution_end") {
        const op = ops.get(event.toolCallId);
        ops.delete(event.toolCallId);
        if (!op) return;
        const r = event.result as { details?: { phase?: string; backgroundId?: string; exitCode?: number | null; interrupted?: boolean }; content?: unknown };
        const details = r?.details;
        const backgroundId = details?.phase === "accepted" && details.backgroundId;
        const exitCode = details?.phase === "exited" && Number.isInteger(details.exitCode) ? details.exitCode! : undefined;
        const exited = exitCode !== undefined && !details?.interrupted;
        const interrupted = op.command && !backgroundId && !exited
          ? details?.interrupted ? "命令已中断" : "没有可确认的命令退出结果" : undefined;
        const state = exited ? "退出码 " + exitCode : backgroundId ? "已启动，尚无退出回执" : interrupted ?? (event.isError ? "工具返回错误" : "工具返回");
        const key = backgroundId ? "shell-start:" + backgroundId
          : (exited ? (exitCode === 0 ? "command-exit:" : "command-failed:") : (event.isError || op.command ? "unconfirmed:" : "performed:" + event.toolName + ":")) + event.toolCallId;
        const excerpt = event.isError || op.command ? messageText(r?.content) : "";
        const receipt = [event.toolName + " " + op.subject, state, excerpt].filter(Boolean).join("\n");
        ledger.report(task.runId, op.version, key, exited ? "command_exit" : "operation",
          op.command ? receipt : maskSecrets(receipt),
          undefined, op.command && { ...op.command, ...(backgroundId ? {processId: backgroundId} : {exitCode, interrupted}) });
        if (backgroundId) {
          const early = earlyExits.get(backgroundId);
          if (early) { earlyExits.delete(backgroundId); shellExit(early, op); }
          else backgroundOps.set(backgroundId, op);
        }
      }
    });
    return { session, close, waitForShells, mode };
  } catch (error) {
    await close();
    throw error;
  }
}
