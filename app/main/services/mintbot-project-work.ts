import { bindProjectDirectory, sameProjectDirectory } from "./project-directory";
export { sameProjectDirectory as sameWorkDirectory } from "./project-directory";
import { existsSync } from "node:fs";
import path from "node:path";
import type { MintBotTaskRun } from "../../shared/mintbot";
import { resolveThinkingLevel, type ThinkingLevelValue } from "../../shared/thinking-levels";
import { maskSecrets } from "../utils/secret-mask";
import { emHome } from "../utils/paths";
import { callableTemplates, prepareTemplate } from "./agent-templates";
import { appEventBus } from "./app-event-bus";
import { backgroundShellRegistry } from "./background-shell/registry";
import type { MintBotHandoff } from "./mintbot-handoff";
import type { ResearchInbox } from "./mintbot-inbox";
import { messageText } from "./mintbot-tasks";
import { permissionService } from "./permission/agent-permission-service";
import { isPermissionModeTightening, normalizePermissionMode } from "./permission/execution-context";
import { getActiveModel } from "./pi-init";
import { supportedThinkingLevelsOfSpec } from "./pi-init-static";
import { getSessionManagerClass, type ToolDefinition } from "./pi-sdk";
import { createPiSession } from "./pi-session";
import { releaseCreationOwnership, type ProjectService } from "./project-service";
import { revokeWindowsExecutionOwners } from "./sandbox/windows-execution-manager";
import { readCache } from "./session-cache";
import type { Store } from "./store";

function mentionsProject(text: string, term: string) {
  // ASCII project names such as B must not match unrelated words such as build.
  const words = text.toLowerCase(), needle = term.trim().toLowerCase();
  if (!needle) return false;
  for (let at = words.indexOf(needle); at >= 0; at = words.indexOf(needle, at + needle.length)) {
    if (/^[a-z]$/u.test(needle) && text[at] === needle &&
        !/(?:项目|project|去|在)\s*$/iu.test(text.slice(0, at)) && !/^\s*(?:项目|project)/iu.test(text.slice(at + 1))) continue;
    const before = words[at - 1] ?? "", after = words[at + needle.length] ?? "";
    if (!(/[a-z0-9_]/.test(needle[0]) && /[a-z0-9_]/.test(before)) &&
        !(/[a-z0-9_]/.test(needle.at(-1)!) && /[a-z0-9_]/.test(after))) return true;
  }
  return false;
}

export const refersToPreviousWork = (question: string) => /再跑|再验|再测|接着|刚才|还是那个|再来一次|run it again|rerun|continue|same project/iu.test(question);

export function bindWorkProject(projects: Pick<ProjectService, "list">, requested: string | undefined,
  sourceId: string | null | undefined, question: string, precedingQuestion?: string, continuingId?: string) {
  const catalog = projects.list();
  const named = catalog.filter(p => mentionsProject(question, p.name) || mentionsProject(question, p.id));
  const previous = !named.length && !continuingId && refersToPreviousWork(question) && precedingQuestion
    ? catalog.filter(p => mentionsProject(precedingQuestion, p.name) || mentionsProject(precedingQuestion, p.id)) : [];
  const directed = named.filter(p => {
    const alternatives = [p.name, p.id].map(term => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
    return new RegExp(`(?:在|去|到|给|写入|保存到|追加到|in\\s+|into\\s+|to\\s+)\\s*(?:项目\\s*)?[「“"]?(?:${alternatives})(?![a-z0-9_])`, "iu").test(question);
  });
  const namedTargets = directed.length ? directed : named;
  const explicitCurrent = /当前项目|本项目|这个项目|current project|this project/iu.test(question);
  const foreignReference = /(?:在|去|到|给|写入|保存到)\s*[^，。；;\n]{1,50}?项目(?:里|中|内|的|跑|做|执行|写|查)|(?:in|into|to) (?:the )?project [\w-]+/iu.test(question);
  if ((!named.length && foreignReference && !explicitCurrent) || (!named.length && previous.length > 1 && !explicitCurrent)) {
    throw new Error("请确认唯一的目标项目，再开始执行。");
  }
  const referredId = previous.length === 1 && !explicitCurrent ? previous[0].id : undefined;
  const intended = namedTargets.length === 1 ? namedTargets[0].id : explicitCurrent ? sourceId : continuingId ?? referredId;
  const target = requested ?? intended ?? sourceId;
  const byId = catalog.find(p => p.id === target);
  const matches = byId ? [byId] : catalog.filter(p => target && p.name.toLowerCase() === target.toLowerCase());
  if (matches.length !== 1) throw new Error("请先用 project_session_read 确认唯一的目标项目。");
  const project = matches[0];
  if (namedTargets.length > 1 && !mentionsProject(question, project.id)) {
    throw new Error("目标项目不唯一或重名，请按项目 ID 确认。");
  }
  if ((intended && intended !== project.id) || (namedTargets.length && !namedTargets.some(p => p.id === project.id)) ||
      (!namedTargets.length && project.id !== sourceId && project.id !== continuingId && project.id !== referredId)) {
    throw new Error("请确认用户要求执行的目标项目。");
  }
  if (!project.exists) throw new Error("登记的目标项目目录当前不可用。");
  return { project, ...bindProjectDirectory(project.path) };
}

export function workMode(store: Store, sessionId?: string) {
  return normalizePermissionMode(sessionId ? readCache(sessionId)?.permissionMode : store.getSettings().chatPermissionMode);
}

export async function openProjectWorker(opts: {
  store: Store; projects: ProjectService; task: MintBotTaskRun; file: string;
  inbox: ResearchInbox; ledger: MintBotHandoff; tools: ToolDefinition[]; control: AbortController;
}) {
  const { task, store, projects, file, inbox, ledger, control } = opts;
  const role = task.preparedRole ?? prepareTemplate(callableTemplates("mintbot", "project"));
  const target = task.workspace!;
  const signal = control.signal;
  const mode = () => {
    if (role.readOnly || role.profile === "project-read" || !ledger.scope(task.runId).web) return "readonly";
    if (!target.permissionSessionId) return target.permissionMode;
    const current = workMode(store, target.permissionSessionId);
    return isPermissionModeTightening(target.permissionMode, current) ? current : target.permissionMode;
  };
  function checkTarget() {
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
  const [SM, model] = await Promise.all([getSessionManagerClass(), getActiveModel(store)]);
  if (!model) throw new Error("请先在 EasyMint 设置中选择可用模型。");
  const manager = existsSync(file) ? SM.open(file, path.dirname(file)) : SM.create(target.cwd, path.dirname(file));
  if (manager.getCwd() !== target.cwd) throw new Error("保存的执行会话属于其他工作目录。");
  if (!existsSync(file)) manager.setSessionFile(file);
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
    const ops = new Map<string, { subject: string; version: number }>();
    const shellVersions = new Map<string, number>();
    const waitForShells = () => backgroundShellRegistry.waitForSession(owner);
    checkTarget();
    const session = await createPiSession({
      cwd: target.cwd, agentDir: path.join(emHome(), "agent"), sessionDir: path.dirname(file), store, model,
      thinkingLevel: resolveThinkingLevel(store.getSettings().chatThinkingLevel ?? "medium", supportedThinkingLevelsOfSpec(model)) as ThinkingLevelValue,
      workerRole: { caller: "mintbot", role, signal, checkTarget },
      mintBotWorker: { manager, inbox: { name: "mintbot-handoff", factory: inbox.extension } },
      systemPrompt: [role.prompt, "在当前绑定的 EasyMint 项目执行用户交办的工作，遵守项目规则和最新要求。用已配置的工具检查现状、动手并核对实际结果。需要测试就运行并注明结果。以任务中的前台命令等待验证结束。交付物、运行回执、权限阻塞和未完成项要说准确；禁止把启动或历史结果当成本次验证。最终答复直接给用户，有待决定事项或只能部分完成时用 report_to_parent。"].filter(Boolean).join("\n\n"),
      extraTools: opts.tools, deliveryMode: "task", getPermissionMode: mode, executionOwner: owner,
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
          task.projectName + " 的命令可能需要你操作：" + (action.url ?? action.hint));
      },
      onShellExit(shell) {
        const basis = shellVersions.get(shell.id) ?? 0;
        shellVersions.delete(shell.id);
        ledger.report(task.runId, basis, (shell.stopped || shell.exitCode !== 0 ? "shell-failed:" : "shell-exit:") + shell.id, !shell.stopped && shell.exitCode !== null ? "command_exit" : "operation",
          maskSecrets(shell.command + "\n" + (shell.stopped ? "已停止" : "退出码 " + (shell.exitCode ?? "未知")) + "\n" + shell.output.slice(-1500)));
      },
    });
    session.subscribe(event => {
      if (!("toolName" in event) || event.toolName === "report_to_parent") return;
      if (event.type === "tool_execution_start") {
        const args = event.args as { command?: string; path?: string; file_path?: string };
        ops.set(event.toolCallId, { subject: String(args.command ?? args.path ?? args.file_path ?? "").slice(0, 500), version: inbox.requestVersion });
      } else if (event.type === "tool_execution_end") {
        const op = ops.get(event.toolCallId);
        ops.delete(event.toolCallId);
        if (!op) return;
        const r = event.result as { details?: { phase?: string; backgroundId?: string; exitCode?: number | null; interrupted?: boolean }; content?: unknown };
        const details = r?.details;
        if (details?.backgroundId) shellVersions.set(details.backgroundId, op.version);
        const exited = details?.phase === "exited" && typeof details.exitCode === "number" && !details.interrupted;
        const shell = event.toolName === "bash" || event.toolName === "powershell";
        const pending = details?.phase === "accepted" && details.backgroundId;
        const state = exited ? "退出码 " + details.exitCode : pending ? "已启动，尚无退出回执" : event.isError ? "工具返回错误" : "工具返回";
        const key = pending ? "shell-start:" + details.backgroundId : (event.isError || shell && !exited ? "unconfirmed:" : "performed:") + event.toolCallId;
        const excerpt = event.isError || shell ? messageText(r?.content).slice(-1500) : "";
        ledger.report(task.runId, op.version, key, exited ? "command_exit" : "operation",
          maskSecrets([event.toolName + " " + op.subject, state, excerpt].filter(Boolean).join("\n")));
      }
    });
    return { session, close, waitForShells, mode };
  } catch (error) {
    await close();
    throw error;
  }
}
