import { bindProjectDirectory, sameProjectDirectory } from "./project-directory";
export { sameProjectDirectory as sameWorkDirectory } from "./project-directory";
import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { parse as parseCommand } from "shell-quote";
import type { MintBotCommandReceipt, MintBotTaskRun, MintBotVerificationTarget } from "../../shared/mintbot";
import { resolveThinkingLevel, type ThinkingLevelValue } from "../../shared/thinking-levels";
import { maskSecrets } from "../utils/secret-mask";
import { emHome } from "../utils/paths";
import { callableTemplates, prepareTemplate } from "./agent-templates";
import { appEventBus } from "./app-event-bus";
import { backgroundShellRegistry, type BackgroundShell } from "./background-shell/registry";
import { projectExpectedExit, type MintBotHandoff } from "./mintbot-handoff";
import type { ResearchInbox } from "./mintbot-inbox";
import { messageText, unquotedUserText } from "./mintbot-tasks";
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

function projectInstruction(text: string, names: ReadonlySet<string>) {
  const hide = (value: string) => " ".repeat(value.length);
  const prose = text.replace(/(`{3,}|~{3,})[\s\S]*?(?:\1|$)/gu, hide)
    .replace(/^[ \t]*(?:>|(?:用户|助手|Bot|User|Assistant)[：:])[^\n]*/gimu, hide);
  const unquoted = (value: string) => unquotedUserText(value).replace(/`[^`\n]*`/gu, hide);
  const direct = unquoted(prose);
  const reference = direct.search(/(?:仅供参考|仅作参考|只供参考|for reference only)\s*[:：\n]/iu);
  const request = reference < 0 ? direct : direct.slice(0, reference);
  // A quoted name can identify a project. A quoted instruction remains reference material.
  return request.replace(/ +/g, (spaces, offset: number) => {
    const quoted = prose.slice(offset, offset + spaces.length).trim();
    if (!quoted || unquoted(quoted).trim()) return spaces;
    const name = quoted.slice(1, -1).trim();
    return names.has(name.toLowerCase()) ? ` ${name} ` : spaces;
  });
}

const excludedTarget = /(?:不要|别|请勿|不用|无需|不必|不需要|禁止|避免|不准|不能|并非|不是)\s*(?:再|继续|直接|在|去|到|给|选|用|向|运行|执行|操作|跑|做|查|写|碰|修改|切换)|不(?:在|去|到)|(?:\b(?:do not|don['’]t|never|not)\s+(?:run|execute|use|work|write|switch|go|touch|modify|in|into|on|to)\b|\binstead of\b)/iu;
const referenceClause = /^(?:请\s*)?(?:参考|对照|比照|根据|借鉴|refer to|based on|use .+ as reference)/iu;
const currentProject = /当前项目|本项目|这个项目|current project|this project/iu;
const coordinatedTargets = /或|还是|和|与|以及|\b(?:or|and)\b/iu;

/** Whether the current instruction selects local project material rather than a personal note or public topic. */
export function refersToProjectFiles(projects: Pick<ProjectService,"list">, question: string) {
  const terms = projects.list().flatMap(project => [project.name,project.id]);
  const direct = projectInstruction(question,new Set(terms.map(term => term.toLowerCase())));
  return direct.split(/[。；;，,\n]/u).some(part => {
    const clause = part.trim();
    if (excludedTarget.test(clause) || referenceClause.test(clause)) return false;
    if (/本机|本地(?:文件|项目|资料|仓库)|仓库(?:中|里|内)|项目(?:里|内|中|的资料|的文件|的历史)|当前项目|本项目|这个项目|local (?:project|files|material)|(?:this|current) (?:project|repo)/iu.test(clause)) return true;
    return /在|到|去|写入|追加|\b(?:in|into|to|from)\s/iu.test(clause) && terms.some(term => mentionsProject(clause,term));
  });
}

/** A project mentioned as the source of a note does not authorize saving it into that project. */
export function refersToProjectWrite(projects: Pick<ProjectService,"list">, question: string, file: string) {
  const names = new Set(projects.list().flatMap(project => [project.name,project.id]).map(name => name.trim().toLowerCase()).filter(Boolean));
  const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
  const escaped = [...names].map(escape);
  const targets = [currentProject.source];
  if (escaped.length) targets.push(`(?:项目\\s*|project\\s+)?(?:${escaped.join("|")})(?![a-z0-9_-])`);
  const target = `(?:${targets.join("|")})`;
  const write = "(?:保存|另存|新建|创建|追加|生成|写(?:入|到|进|一?[份个]|成|下)|记下|放入|\\b(?:save|write|create|append)\\b)";
  const direction = "(?:写入|写进|写到|(?:保存|另存|追加|存|记|放)\\s*(?:到|在|进))";
  const scope = "(?:\\s*项目)?(?:\\s*(?:目录(?:下|里|中|内)?|里|内|中|下))?\\s*(?:的\\s*)?(?:请\\s*)?";
  const destinationFile = file ? `(?:${escape(file)}\\s*)?` : "";
  const english = "\\b(?:save|write|create|append)\\b(?:(?!\\b(?:from|located|stored|found)\\b).)*?\\s+\\b(?:to|into|in)\\s+(?:the\\s+)?";
  const placeEnd = "(?=\\s*(?:$|[，,。；;！？!?]|项目(?=\\s|里|内|中|下|目录|的|$)|目录|里|内|中|下|的))";
  const destination = new RegExp(`(?:${direction}\\s*${target}${placeEnd}|${english}${target}${placeEnd}|` +
    `(?:在|去|到|给|\\bin\\s+)(?:the\\s+)?\\s*${target}${scope}${destinationFile}${write}|` +
    `(?:^|\\s)${target}(?:\\s*项目)?\\s*(?:里|内|中|下|目录下)\\s*${destinationFile}${write})`,"iu");
  return projectInstruction(question,names).split(/[，,。；;！？!?\n]|并(?=在|写入|保存|另存|追加|把|将)/u).some(part => {
    const clause = part.trim();
    if (excludedTarget.test(clause)) return false;
    const located = destination.exec(clause);
    return !!located && (!referenceClause.test(clause) || [...names].some(name => mentionsProject(clause.slice(0,located.index),name)));
  });
}

export function bindWorkProject(projects: Pick<ProjectService, "list">, requested: string | undefined,
  sourceId: string | null | undefined, question: string, precedingQuestion?: string, continuingId?: string) {
  const catalog = projects.list();
  const names = new Set(catalog.flatMap(project => [project.name, project.id].map(name => name.trim().toLowerCase())));
  const clauses = (text: string) => projectInstruction(text, names)
    .split(/[，,。；;！？!?\n]|(?:而是|改为)|(?=改在|改到|改去|\b(?:but|instead)\b)/iu)
    .map(clause => clause.trim()).filter(Boolean);
  const mentions = (text: string) => catalog.filter(project => mentionsProject(text, project.name) || mentionsProject(text, project.id));
  function directedProjects(text: string) {
    const named = mentions(text);
    const reference = referenceClause.test(text);
    const located = named.filter(project => {
      const terms = [project.name, project.id].map(term => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
      const match = new RegExp(`(?:在|去|到|给|写入|保存到|追加到|in\\s+|into\\s+|to\\s+)\\s*(?:项目\\s*)?(?:${terms})(?![a-z0-9_])`, "iu").exec(text);
      if (!match || !reference) return !!match;
      // "参考 A 在 B 运行" names an execution target. "参考在 B 运行的日志" only names a source.
      return mentions(text.slice(0, match.index)).length > 0 &&
        /^\s*(?:项目\s*)?(?:里|中|内)?\s*(?:跑|做|执行|运行|写|保存|验证|build\b|run\b|write\b)/iu.test(text.slice(match.index + match[0].length));
    });
    if (!located.length || reference) return located;
    // A single locator can govern a coordinated list, such as "在 A 或 B 运行".
    const byId = located.filter(project => mentionsProject(text, project.id));
    return byId.length && !coordinatedTargets.test(text) ? byId : named;
  }
  const supplied = clauses(question);
  const direct = supplied.filter(clause => !excludedTarget.test(clause));
  const excluded = supplied.filter(clause => excludedTarget.test(clause));
  const positive = direct.filter(clause => !referenceClause.test(clause)).join("\n");
  const directed = new Set(direct.flatMap(directedProjects));
  const explicitCurrent = currentProject.test(positive);
  const named = explicitCurrent ? [] : mentions(positive);
  const namedTargets = directed.size ? [...directed] : named;
  const previous = !namedTargets.length && !continuingId && refersToPreviousWork(positive) && precedingQuestion
    ? mentions(clauses(precedingQuestion).filter(clause => !excludedTarget.test(clause)).join("\n")) : [];
  const foreignReference = /(?:在|去|到|给|写入|保存到)\s*[^，。；;\n]{1,50}?项目(?:里|中|内|的|跑|做|执行|写|查)|(?:in|into|to) (?:the )?project [\w-]+/iu.test(positive);
  if (!direct.length || (explicitCurrent && [...directed].some(project => project.id !== sourceId))) {
    throw new Error("请确认唯一的目标项目，再开始执行。");
  }
  if (!namedTargets.length && !explicitCurrent && (foreignReference || previous.length > 1)) {
    throw new Error("请确认唯一的目标项目，再开始执行。");
  }
  const referredId = previous.length === 1 && !explicitCurrent ? previous[0].id : undefined;
  const intended = namedTargets.length === 1 ? namedTargets[0].id : explicitCurrent ? sourceId : continuingId ?? referredId;
  const target = requested ?? intended ?? sourceId;
  const byId = catalog.find(p => p.id === target);
  const matches = byId ? [byId] : catalog.filter(p => target && p.name.toLowerCase() === target.toLowerCase());
  if (matches.length !== 1) throw new Error("请先用 project_session_read 确认唯一的目标项目。");
  const project = matches[0];
  if (namedTargets.length > 1) {
    throw new Error("目标项目不唯一或重名，请按项目 ID 确认。");
  }
  if (excluded.some(clause => mentions(clause).includes(project) || project.id === sourceId && currentProject.test(clause))) {
    throw new Error("用户已排除该项目，请确认目标后再执行。");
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

/** The launch grant is the ceiling. A live session or global restriction applies before the next tool. */
export function effectiveWorkMode(store: Store, target: NonNullable<MintBotTaskRun["workspace"]>) {
  const current = workMode(store, target.permissionSessionId);
  return isPermissionModeTightening(target.permissionMode, current) ? current : target.permissionMode;
}

function verificationCommand(command: string): "test" | "build" | "check" | undefined {
  let args: string[];
  try {
    const parsed = parseCommand(command);
    if (!parsed.every(arg => typeof arg === "string")) return;
    args = parsed as string[];
  } catch {
    return;
  }
  if (/^(?:env|cross-env)$/iu.test(args[0])) args.shift();
  while (/^[a-z_][a-z0-9_]*=/iu.test(args[0])) args.shift();
  let [runner, ...rest] = args;
  if (!runner) return;
  if (/^(?:npx|bunx)$/iu.test(runner)) [runner, ...rest] = rest.filter(value => value !== "--yes" && value !== "-y");
  else if (/^(?:npm|pnpm|yarn|bun)$/iu.test(runner) && rest[0] === "exec") [, runner, ...rest] = rest;
  if (!runner) return;
  const name = path.basename(runner).replace(/\.(?:cmd|exe)$/iu, "");
  const runnerTarget = /^(?:node|bun|deno|python\d*|tsx|bash|sh|powershell|pwsh)$/iu.test(name)
    ? (rest[0] === "-m" ? rest[1] : rest[0]) ?? ""
    : "";
  const method = /^(?:npm|pnpm|yarn|bun|cargo|go|dotnet|gradle|gradlew|mvn|make|flutter|swift)$/iu.test(name)
    ? (rest[0] === "run" ? rest[1] : rest[0]) ?? ""
    : "";
  const targets = [name === "test" ? "" : name, method, path.basename(runnerTarget)];
  if (targets.some(value => /^(?:test(?:s|[:_.-].*)?|.*\.test\.[cm]?[jt]s|pytest|unittest|vitest|jest|playwright|mocha|ctest)(?:\.exe)?$/iu.test(value))) return "test";
  if (targets.some(value => /^(?:build(?:[:_.-].*)?|assemble(?:Debug|Release)?|compile|xcodebuild)$/iu.test(value))) return "build";
  if (targets.some(value => /^(?:check(?:[:_.-].*)?|verify(?:[:_.-].*)?|lint(?:[:_.-].*)?|typecheck(?:[:_.-].*)?|eslint|tsc)$/iu.test(value))) return "check";
}

export function planProjectVerification(
  userText: string,
  proposed?: { label: string; command: string; quote: string; expectedExitCode?: number }[],
): MintBotVerificationTarget[] | undefined {
  if (!proposed?.length) return;
  const noNames = new Set<string>();
  const direct = projectInstruction(userText, noNames);
  if (new Set(proposed.map(item => item.command)).size !== proposed.length) throw new Error("不同验证项须绑定不同命令。");
  return proposed.map(({ label, command, quote, expectedExitCode }, index) => {
    const projectedQuote = projectInstruction(quote, noNames);
    const fromUser = !!projectedQuote.trim() && [...userText.matchAll(new RegExp(quote.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gu"))]
      .some(match => {
        const lead = direct.slice(0, match.index).split(/[，,。；;！？!?\n]/u).at(-1) ?? "";
        return direct.slice(match.index, match.index + quote.length) === projectedQuote && !excludedTarget.test(lead + projectedQuote);
      });
    if (!fromUser || (!verificationCommand(command) && !quote.includes(command))) {
      throw new Error("验证项需要本轮用户原话，以及对应的验证命令。");
    }
    const statedExit = projectExpectedExit(quote);
    if (expectedExitCode !== undefined && expectedExitCode !== 0 && statedExit !== expectedExitCode) {
      throw new Error("非零退出须有用户事先指定的退出码。");
    }
    return { id: `verification-${index + 1}`, label, command, expectedExitCode: expectedExitCode ?? statedExit };
  });
}

export async function openProjectWorker(opts: {
  store: Store; projects: ProjectService; task: MintBotTaskRun; file: string;
  inbox: ResearchInbox; ledger: MintBotHandoff; tools: ToolDefinition[]; control: AbortController;
  checkActive?: () => void;
}) {
  const { task, store, projects, file, inbox, ledger, control } = opts;
  const role = task.preparedRole ?? prepareTemplate(callableTemplates("mintbot", "project"));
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
        maskSecrets(shell.command + "\n" + (interrupted ?? "退出码 " + exitCode) + "\n" + shell.output.slice(-1500)),
        undefined, op.command && { ...op.command, processId: shell.id, exitCode, interrupted });
    }
    const waitForShells = () => backgroundShellRegistry.waitForSession(owner);
    checkTarget();
    const session = await createPiSession({
      cwd: target.cwd, agentDir: path.join(emHome(), "agent"), sessionDir: path.dirname(file), store, model,
      thinkingLevel: resolveThinkingLevel(task.workerSettings?.thinking ?? store.getSettings().chatThinkingLevel ?? "medium", supportedThinkingLevelsOfSpec(model)) as ThinkingLevelValue,
      workerRole: { caller: "mintbot", role, signal, checkTarget },
      mintBotWorker: { manager, inbox: { name: "mintbot-handoff", factory: inbox.extension } },
      systemPrompt: [role.prompt, "在当前绑定的 EasyMint 项目执行用户交办的工作，遵守项目规则和最新要求。用已配置的工具检查现状、动手并核对实际结果。需要测试就运行并注明结果。按任务约定逐项执行验证；修复后用同一验证命令重跑。交付物、运行回执、权限阻塞和未完成项要说准确；禁止把启动或历史结果当成本次验证。最终答复直接给用户，有待决定事项或只能部分完成时用 report_to_parent。",
        task.verificationTargets?.length ? "本次验证项：" + JSON.stringify(task.verificationTargets) : undefined].filter(Boolean).join("\n\n"),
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
        const op: Operation = { subject: String(args.command ?? args.path ?? args.file_path ?? "").slice(0, 500), version: inbox.requestVersion };
        if ((event.toolName === "bash" || event.toolName === "powershell") && typeof args.command === "string") {
          const command = args.command.trim();
          const rule = ledger.verification(task.runId, op.version);
          const kind = verificationCommand(command);
          const target = rule.targets ? rule.targets.find(item => item.command === command)?.id
            : kind && (!rule.kinds.length || rule.kinds.includes(kind))
              ? rule.kinds.length > 1 ? "verification:" + kind : "verification"
              : undefined;
          op.command = { attemptId: event.toolCallId, startedOrder: ++commandOrder,
            commandKey: createHash("sha256").update(command).digest("hex"), verificationId: target };
          ledger.report(task.runId, op.version, "command-start:" + event.toolCallId, "operation",
            maskSecrets(`${event.toolName} ${op.subject}\n等待退出回执`), undefined, op.command);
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
        const excerpt = event.isError || op.command ? messageText(r?.content).slice(-1500) : "";
        ledger.report(task.runId, op.version, key, exited ? "command_exit" : "operation",
          maskSecrets([event.toolName + " " + op.subject, state, excerpt].filter(Boolean).join("\n")),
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
