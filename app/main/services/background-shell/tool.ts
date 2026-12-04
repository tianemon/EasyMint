import { TOOL_DISPLAY_DESCRIPTION } from "../../../shared/tool-intent";
import { usesWindowsMxc } from "../sandbox/windows-mxc-mode";
/**
 * 增强 bash 工具 — 前台 EM 自 spawn(Windows 下 GBK 解码容错),新增 background: true 后台执行
 *
 * 前台分支:同步执行 + 超时 + 截断 + PI_* 注入;执行中经 SDK 的 onUpdate 推增量输出
 * (tool_execution_update → 前端命令展开区实时显示)。
 * 后台分支:spawn 子进程注册到 BackgroundShellRegistry,立即返回
 * 「已后台启动」,不阻塞回合——对齐 Claude Code run_in_background。
 */

import type { ToolDefinition } from "../pi-sdk";
import { getCreateBashToolDefinition, getCreateExtraBuiltinTools } from "../pi-sdk";
import { backgroundShellRegistry, type BackgroundShell, resolveSpawn } from "./registry";
import { spawn } from "node:child_process";
import crossSpawn from "cross-spawn";
import { createCodingAwareDecoder, createAnsiStripper, stripAnsi } from "./encoding";
import { HumanActionDetector, type HumanAction } from "./human-action";
import { ensureSandbox, wrapForSandbox, annotateSandboxFailures, isSandboxBypassedForMode, type SandboxSpawnSpec, type StartSandboxProcess } from "../sandbox/manager";
import { ownWindowsCommand, stopWindowsCommand, type CommandChild } from "../sandbox/windows-command";
import { EXECUTION_POLICY, EXECUTION_START_CHECK } from "../permission/wrap-tool";
import { createExecutionContext, type ExecutionContext } from "../permission/execution-context";
import { maskSecrets } from "../../utils/secret-mask";
import { getOwnedSessionIds } from "../task/registry";
import { trackChild, untrackChild } from "../process-registry";

/**
 * 已编译的执行目标 —— **必须携带环境**。
 *
 * ⚠️ 这里**故意不接受裸命令字符串**（类型层面堵死一类真实回归）：
 * 裸字符串会让 `resolveSpawn` 回退到宿主 `process.env`，于是标准/只读档的运行区隔离
 * （HOME / TMPDIR / 包缓存重定向）在该路径上整体失效——而**关沙盒只换执行后端，不该跳过环境处理**。
 * 沙盒执行使用 `wrapForSandbox` 产出的规格，原生执行也必须传入编译后的环境。
 */
export type ExecutionTarget = ({ argv: string[]; windowsCommand?: boolean } | { command: string } | { start: StartSandboxProcess }) & {
  env: NodeJS.ProcessEnv;
  release?: () => Promise<void>;
  violationKey?: string;
  exemptReason?: string;
  assertCanStart?: () => void;
  ownerId?: string;
};

export function executionTargetForSpec(spec: SandboxSpawnSpec): ExecutionTarget {
  const { kind: _kind, ...target } = spec;
  return target;
}

function assertExecutionCanStart(target: ExecutionTarget, signal?: AbortSignal): void {
  try {
    signal?.throwIfAborted();
    target.assertCanStart?.();
  } catch (error) {
    void target.release?.();
    throw error;
  }
}

/**
 * 组合实际 spawn 用的环境：基准**只能**是已编译的执行环境，`PI_*` 是唯一允许追加的来源。
 *
 * ⚠️ 绝不合并 `process.env`：对象展开里"删键 ≠ 覆盖"——从 baseEnv 删掉某变量并不会盖住
 * `process.env` 的同名变量，于是被 `cleanEnvironment` 过滤掉的 `BASH_ENV` / `LD_PRELOAD` /
 * `NODE_OPTIONS` 等会从宿主回填，环境清理在执行链末端失效。
 */
export function composeExecutionEnvironment(
  baseEnv: NodeJS.ProcessEnv | undefined,
  ctx?: { model?: { provider?: string; id?: string }; thinkingLevel?: string; sessionManager?: { getSessionId(): string; getSessionFile?(): string | undefined } },
): Record<string, string> {
  const env: Record<string, string> = { ...(baseEnv as Record<string, string> | undefined) };
  if (!ctx) return env;
  try {
    if (ctx.sessionManager) {
      env.PI_SESSION_ID = ctx.sessionManager.getSessionId();
      const sf = ctx.sessionManager.getSessionFile?.();
      if (sf) env.PI_SESSION_FILE = sf;
    }
    if (ctx.model) {
      if (ctx.model.provider) env.PI_PROVIDER = ctx.model.provider;
      if (ctx.model.id) env.PI_MODEL = ctx.model.id;
    }
    if (ctx.thinkingLevel) env.PI_REASONING_LEVEL = ctx.thinkingLevel;
  } catch { /* 会话信息不可用时跳过注入 */ }
  return env;
}

/**
 * 把「该命令在沙盒外豁免执行」的说明追加为工具结果的最后一行。
 *
 * 为什么必须可见：豁免清单（浏览器 / 容器这类必须自建沙盒的命令，见 sandbox/compat-policy）
 * 是**按需增长**的，而它同时也是标准档的边界缺口。静默豁免会让清单悄悄腐化——
 * 到那时谁也说不清"这条命令到底受不受管"（这正是 Codex 把 `excludedCommands` 写进文档的原因）。
 */
type TextItem = { type: "text"; text: string };
type ToolResult = { content: TextItem[]; details: unknown; isError?: boolean };

/** 工具结果统一构造：SDK 的 AgentToolResult 要求 details 必填、content 的 type 为字面量。 */
const ok = (text: string, details: unknown = undefined): ToolResult => ({ content: [{ type: "text", text }], details });

function appendExemptNote(result: ToolResult, reason: string): ToolResult {
  const last = result.content[result.content.length - 1];
  if (!last) return result;
  return { ...result, content: [...result.content.slice(0, -1), { type: "text", text: `${last.text}\n[沙盒豁免] ${reason}` }] };
}

/** 前台 bash 执行(spawn + 编码容错解码,对齐 Pi 行为:同步 + 超时 + 截断提示 + PI_* 环境注入)
 *  command: 已编译执行目标（shell 命令 / 沙盒 argv 规格），一律由 wrapForSandbox 产出并携带 env；
 *           是否沙盒执行由 `command.violationKey` 表达（有 = 走过沙盒路径），退出时据此把违规拦截注解进 stderr */
export async function executeForeground(
  command: ExecutionTarget,
  cwd: string,
  signal: AbortSignal | undefined,
  timeoutSec?: number,
  ctx?: { model?: { provider?: string; id?: string }; thinkingLevel?: string; sessionManager?: { getSessionId(): string; getSessionFile?(): string | undefined } },
  /** SDK 增量回调:执行中把输出片段推给 UI(无则跳过,后台/无 UI 场景不受影响) */
  onUpdate?: (partial: ToolResult) => void,
  /** 输出里出现「需要人操作」信号时的回调(前台阻塞时同样要能交接,否则 npm login 只能挂到超时) */
  onHumanAction?: (action: HumanAction) => void,
  includeExitReceipt = false,
): Promise<ToolResult> {
  const managed = "start" in command
    ? await command.start(composeExecutionEnvironment(command.env, ctx), cwd, signal, command.assertCanStart)
    : undefined;
  return new Promise((resolve, reject) => {
    const spawnPlan = "argv" in command
      ? { file: command.argv[0] ?? "", args: command.argv.slice(1), opts: { cwd, env: command.env, windowsHide: true }, error: undefined }
      : "command" in command
        ? resolveSpawn(command.command, cwd, command.env)
        : { file: "Windows MXC", args: [], opts: { cwd, env: command.env }, error: undefined };
    const { file, args, opts, error } = spawnPlan;
    if (error) {
      void command.release?.();
      resolve({ ...ok(error), isError: true });
      return;
    }
    // 注入 PI_* 环境变量(对齐 Pi resolveSpawnContext):脚本可读当前会话/模型信息。
    // 基准是**已编译的执行环境**，不再回填 process.env —— 见 composeExecutionEnvironment。
    if (ctx) {
      (opts as { env?: Record<string, string> }).env = composeExecutionEnvironment(opts.env, ctx);
    }
    if (!managed) assertExecutionCanStart(command, signal);
    const child: CommandChild = managed ?? ("argv" in command && command.windowsCommand
      ? crossSpawn(file, args, opts)
      : spawn(file, args, opts));
    ownWindowsCommand(command.ownerId, child);
    // 登记进退出清场：退出瞬间这条命令若还在跑（长命令/dev server），随 EM 一起收掉。
    // detached 取自 spawn 规格（Unix 下 resolveSpawn 给 shell:true + detached → 可整组杀）
    trackChild(child, { detached: (opts as { detached?: boolean } | undefined)?.detached === true });
    const outDec = createCodingAwareDecoder();
    const errDec = createCodingAwareDecoder();
    let output = "";
    let errOutput = "";
    let finished = false;
    let timedOut = false;
    const timer = timeoutSec
      ? setTimeout(() => {
          timedOut = true;
          killTree();
        }, timeoutSec * 1000)
      : null;
    const killTree = () => {
      if (finished) return;
      try {
        if (process.platform === "win32") {
          stopWindowsCommand(child);
        } else if (child.pid) {
          process.kill(-child.pid, "SIGKILL");
        }
      } catch { child.kill(); }
    };
    // 前台 bash:解码后流式剥 ANSI,返回给 Mint 的文本干净(彩色输出只含控制码,剥离无信息损失)
    const outAnsi = createAnsiStripper();
    const errAnsi = createAnsiStripper();
    // 实时输出节流推送:逐 chunk 推会让 UI 高频重渲染,合并 150ms 内的片段再发。
    // 推增量而非累积全文——长输出下不必每帧搬运全部内容。
    // 不脱敏:只用于用户本机 UI 展示(不进模型上下文),增量切片也会破坏密钥匹配的完整性
    let pendingDelta = "";
    let deltaTimer: ReturnType<typeof setTimeout> | null = null;
    const flushDelta = (): void => {
      if (deltaTimer) { clearTimeout(deltaTimer); deltaTimer = null; }
      if (!onUpdate || !pendingDelta) return;
      onUpdate(ok(pendingDelta));
      pendingDelta = "";
    };
    const emitDelta = (chunk: string): void => {
      if (!onUpdate || !chunk) return;
      pendingDelta += chunk;
      if (!deltaTimer) deltaTimer = setTimeout(flushDelta, 150);
    };
    // 人工操作信号(前台)：与后台共用同一识别器——前台会一直阻塞到退出，
    // 若"默认前台"却不交接触发点，npm login 就只能挂到超时，用户依然看不到链接
    const humanDetector = onHumanAction ? new HumanActionDetector() : null;
    const scanHuman = (s: string): void => {
      if (!humanDetector || !onHumanAction) return;
      for (const action of humanDetector.feed(s)) {
        try { onHumanAction(action); } catch { /* 交接失败不影响命令本身 */ }
      }
    };
    child.stdout?.on("data", (c: Buffer) => { if (finished) return; const s = outAnsi.feed(outDec.feed(c)); output += s; emitDelta(s); scanHuman(s); });
    child.stderr?.on("data", (c: Buffer) => { if (finished) return; const s = errAnsi.feed(errDec.feed(c)); errOutput += s; emitDelta(s); scanHuman(s); });
    const settle = () => {
      finished = true;
      signal?.removeEventListener("abort", killTree);
      untrackChild(child);
      if (timer) clearTimeout(timer);
      flushDelta();
      void command.release?.();
    };
    child.on("error", (err) => {
      if (finished) return;
      settle();
      reject(new Error(`命令启动失败 (${file}): ${err.message}`));
    });
    // exit can precede drained stdio: https://nodejs.org/api/child_process.html#event-close
    child.on("close", (code, exitSignal) => {
      if (finished) return;
      settle();
      output += outAnsi.feed(outDec.finish()) + outAnsi.finish();
      errOutput += errAnsi.feed(errDec.finish()) + errAnsi.finish();
      // 沙盒违规注解：seatbelt / 代理产生的拦截在此转成可读说明。
      // 用**执行时那一个** violationKey——srt 的违规存储以 base64(commandId) 为键，
      // 传命令文本（或包装后的命令）都匹配不上，注解会静默失效（见 manager.annotateSandboxFailures）。
      if (command.violationKey) errOutput = annotateSandboxFailures(command.violationKey, errOutput);
      // 凭据脱敏：agent 若违规内联密码/连接串，明文不进模型可见的输出
      const text = maskSecrets([output, errOutput].filter(Boolean).join("\n") || "(无输出)");
      const outputText = Buffer.byteLength(text, "utf-8") > 8192
        ? `${text.slice(-6000)}\n\n[输出过长，仅显示尾部]` : text;
      const status = timedOut ? "命令超时，已中止" : signal?.aborted ? "命令已中止"
        : code === null ? `命令已终止${exitSignal ? `（${exitSignal}）` : ""}` : "";
      const exitCode = typeof code === "number" && code !== 0 ? `退出码: ${code}` : "";
      const failure = [status, exitCode].filter(Boolean).join("；");
      const details = includeExitReceipt ? { phase: "exited", exitCode: code, interrupted: timedOut || !!signal?.aborted || !!exitSignal } : undefined;
      resolve(failure ? { ...ok(`${outputText}\n\n(${failure})`, details), isError: true } : ok(outputText, details));
    });
    if (signal) {
      if (signal.aborted) killTree();
      else signal.addEventListener("abort", killTree, { once: true });
    }
  });
}

export interface EnhancedBashOptions {
  includeExitReceipt?: boolean;
  /** 进程退出回调(agent-service 注入结果到主会话;缺省仅后台跑不通知) */
  onExit?: (shell: BackgroundShell) => void;
  /**
   * 输出里出现「需要人操作」信号时的回调(授权链接 / 按键提示)。
   * 由 agent-service 注入为其所属会话的系统消息；缺省则仅不提示。
   * 参数是**展示用命令文本**（前台/后台统一），注入点据此生成卡片。
   */
  onHumanAction?: (command: string, action: HumanAction) => void;
}

/** 输出尾部预览行数(通知精简:完整输出落盘,会话内只带尾部几行) */
const PREVIEW_TAIL_LINES = 10;

/** 后台命令退出 → 注入主会话的文本(⏺ 摘要行对齐委派通知渲染,前端按状态着色)。 */
export function formatShellResult(shell: BackgroundShell): string {
  const status = shell.stopped
    ? (shell.stoppedBy === "revoke" ? "已随权限切换中止" : shell.stoppedBy === "user" ? "已由用户中止" : "已中止")
    : (shell.exitCode === 0 ? "完成" : "失败");
  const dur = Math.max(0, Math.round((Date.now() - shell.startedAt) / 1000));
  const summary = `⏺ 后台命令 - ${status}${dur > 0 ? ` · ${dur}s` : ""}`;
  const head = `命令: ${shell.command}\n退出码: ${shell.exitCode ?? "?"}`;
  // 注入主会话文本剥 ANSI + 凭据脱敏(shell.output 保留原始供面板彩色渲染;模型/消息区要干净文本)
  const tail = maskSecrets(stripAnsi(shell.output.trim().split("\n").slice(-PREVIEW_TAIL_LINES).join("\n").trim()));
  const output = tail
    ? `输出(尾部 ${PREVIEW_TAIL_LINES} 行):\n${tail}`
    : "(无输出)";
  const logHint = `完整输出: ${shell.logPath}`;
  return `${summary}\n${head}\n${output}\n${logHint}`;
}

/**
 * 后台命令输出出现「需要人操作」信号 → 注入所属会话的卡片文本。
 *
 * 形制与 formatShellResult 一致（⏺ 首行 + 分行正文），前端系统卡片用同一套解析；
 * 状态固定「等待你操作」，**不冒充完成**——点开链接不等于授权成功，进程是否还在跑才是事实。
 * link 只带 URL 不带原文（同行可能夹着临时凭据，没必要整行进会话）。
 */
export function formatHumanAction(command: string, action: HumanAction): string {
  const lines = ["⏺ 命令交互 - 等待你操作", `命令: ${command}`];
  if (action.kind === "link" && action.url) {
    lines.push(`${action.confidence === "explicit" ? "授权链接" : "可能相关的链接"}: ${action.url}`);
  } else {
    lines.push(`提示: ${action.hint}`);
  }
  lines.push("说明: 命令仍在运行；出现该内容只代表输出里在等人，不代表已完成。");
  return lines.join("\n");
}

export async function createEnhancedBashTool(
  cwd: string,
  options?: EnhancedBashOptions,
): Promise<ToolDefinition> {
  return createEnhancedShellTool(cwd, "bash", options);
}

export async function createEnhancedShellTool(
  cwd: string,
  shell: "bash" | "powershell",
  options?: EnhancedBashOptions,
): Promise<ToolDefinition> {
  const native = shell === "bash"
    ? (await getCreateBashToolDefinition())(cwd)
    : (await getCreateExtraBuiltinTools()).createPowerShellToolDefinition(cwd);

  return {
    name: shell,
    label: shell,
    description:
      ("Execute a " + shell + " command in the current working directory. Returns stdout and stderr. ")
      + "默认前台同步执行：命令跑完直接返回结果，输出实时可见。"
      + "只有「必须持续运行、且期间还要推进别的事」才传 background: true（开发服务器、文件监听器、长轮询等待）；"
      + "登录、发布、安装、测试、构建、查询这类需要看结果、或可能中途要求用户操作的命令，一律前台执行——"
      + "按预计耗时长就转后台是错的：耗时长的命令往往正是会弹授权链接或输入提示的那一类。"
      + "后台命令的 stdout/stderr 会被自动收集:输出面板实时显示、完整输出落盘日志文件、退出后结果自动注入会话。"
      + "命令输出里出现授权链接或输入提示时，系统会直接在当前会话弹出「等待你操作」卡片，不需要你转述。"
      + "禁止在命令中手动重定向输出(如 `> file 2>&1`、`| tee`、`nohup ... &`)——重定向会绕过自动收集,"
      + "输出面板和退出通知将无内容;需要读完整输出时,用 read 工具读系统返回的日志文件路径。"
      + `每次调用都要填 description：${TOOL_DISPLAY_DESCRIPTION}。`,
    promptSnippet: "执行 " + shell + " 命令(默认前台同步;仅长驻服务/监听器用后台)",
    promptGuidelines: [
      ...(Array.isArray(native.promptGuidelines) ? native.promptGuidelines : []),
      ...(process.platform === "win32" ? ["Windows 普通命令默认用 powershell。powershell 使用系统自带 Windows PowerShell 5.1。bash 只执行明确需要 Bash 的脚本。"] : []),
      ...(process.platform === "win32" ? ["Windows 标准模式使用 MXC，本地开发服务可以绑定 localhost 并从宿主浏览器预览。"] : []),
      "默认前台执行：查询、安装、测试、构建、登录、发布直接跑，等结果即可，不要成习惯地转后台",
      "只有「必须持续运行、期间还要推进别的事」才用 background: true(开发服务器、监听器、长轮询等待)；不要因为可能慢就转后台，也不要按时长自动决定",
      "登录/发布等可能出现授权链接、验证码提示的命令必须前台执行；即使系统会把输出里的授权提示直接弹给用户，也不要自己把链接抄进正文或要求用户去翻日志面板",
      "后台命令(background: true)的输出会被系统自动收集并落盘——不要在命令里手动重定向 `> file 2>&1` 或 `| tee`(会绕过自动收集,面板和退出通知无输出)",
      "后台命令返回的输出文件路径(logPath)可直接用 read 工具读取完整输出",
      "事件等待：需要等某事件/任务完成才能继续(CI 构建、服务就绪、下载、长任务收尾等)时，命令里必须实际等待——用 sleep 轮询/条件循环/gh run watch 等，前后台均可、优先前台(配足 timeout，命令返回即拿到结果继续)；只剩「等一个较久的外部信号、期间还想推进别的事」才用后台。禁止只承诺「等完成再汇报」却不挂任何等待命令——没有命令退出事件就没有主动唤醒，承诺无法兑现",
    ],
    parameters: {
      type: "object" as const,
      properties: {
        command: { type: "string" as const, description: "要执行的命令" },
        description: {
          type: "string" as const,
          description: TOOL_DISPLAY_DESCRIPTION,
        },
        timeout: { type: "number" as const, description: "超时秒数(前台模式)" },
        background: {
          type: "boolean" as const,
          description: "仅用于必须持续运行且期间还要推进别的事的命令(开发服务器、监听器、长轮询)。默认不要传：登录/发布/安装/测试/构建等一律前台",
        },
      },
      required: ["command"],
    },
    async execute(
      _toolCallId: string,
      params: Record<string, unknown>,
      signal: AbortSignal | undefined,
      onUpdate: ((partial: ToolResult) => void) | undefined,
      ctx: any,
    ) {
      const command = String(params.command || "");
      if (!command) {
        return ok("请提供 command");
      }

      // 沙盒标记(权限层「判不了域」放行时经 updatedInput 注入):wrapWithSandbox 后执行。
      // 显示/通知用原命令;实际 spawn 用包装命令(含代理 env 前缀)。wrap 失败 = 明确报错(fail-closed)。
      const executionPolicy = (params as Record<PropertyKey, unknown>)[EXECUTION_POLICY] as ExecutionContext | undefined;
      const context = executionPolicy ?? createExecutionContext(cwd, "standard");
      // 是否套 OS 沙盒（完全访问恒不套，见 isSandboxBypassedForMode）。
      // ⚠️ 关沙盒**只换执行后端**（srt 包装 → 原生执行），**不跳过环境处理**：
      //    wrapForSandbox 的两条分支都会返回「命令 + 编译后环境」的规格，所以 execTarget
      //    一律由它产出，**类型上也不再允许裸命令字符串**——裸字符串会让 resolveSpawn 落回
      //    宿主 process.env，运行区隔离（HOME/TMPDIR/包缓存重定向）整体失效。
      const sandboxed = !isSandboxBypassedForMode(context.mode);
      if (sandboxed && !usesWindowsMxc(process.platform, context.mode)) {
        if (process.platform === "win32" && shell === "powershell") onUpdate?.(ok("正在检查 Windows 系统隔离…"));
        const init = await ensureSandbox(cwd, context.mode);
        if (!init.ok) {
          return { ...ok(`系统保护初始化失败：${init.reason}`), isError: true };
        }
      }
      let execTarget: ExecutionTarget;
      try {
        // Windows工具准备与路径选择统一由执行管理器完成。
        const spec = await wrapForSandbox(command, {
          context, signal, ...(process.platform === "win32" ? { windowsShell: shell } : {}),
          onPreparation: onUpdate ? message => onUpdate(ok(message)) : undefined,
        });
        execTarget = executionTargetForSpec(spec);
        execTarget.assertCanStart = Reflect.get(params, EXECUTION_START_CHECK) as ExecutionTarget["assertCanStart"];
      } catch (e) {
        return {
          content: [{
            type: "text" as const,
            text: `命令执行准备失败：${(e as Error).message}`,
          }],
          details: undefined,
          isError: true,
        };
      }

      // 前台:EM 自己 spawn + 编码容错解码(Windows 下 Pi 的 OutputAccumulator 固定 UTF-8,
      // 解 GBK 字节必乱码;EM 侧按 UTF-8/GBK 自动判定)。行为对齐 Pi:同步 + 超时 + 截断 + PI_* 注入。
      if (params.background !== true) {
        const result = await executeForeground(
          execTarget,
          context.workspaceRealPath,
          signal,
          typeof params.timeout === "number" ? params.timeout : undefined,
          ctx,
          onUpdate,
          options?.onHumanAction ? (action) => options.onHumanAction!(command, action) : undefined,
          options?.includeExitReceipt,
        );
        return execTarget.exemptReason ? appendExemptNote(result, execTarget.exemptReason) : result;
      }

      // 后台:spawn + 注册,立即返回
      // 返回信息带输出文件路径(对齐 cc run_in_background)——模型从启动时就知道
      // 去哪读输出,运行中可随时 read,不必等退出通知
      let shellSessionId: string | undefined;
      try { shellSessionId = ctx?.sessionManager?.getSessionId?.(); } catch { /* 会话信息不可用 */ }
      // displayCommand 只在"命令被沙盒包装过"时才需要覆盖（否则面板会显示包装串）；
      // violationKey 是"确实走过沙盒路径"的可靠标志（豁免与原生执行都没有）。
      assertExecutionCanStart(execTarget, signal);
      const managedProcess = "start" in execTarget
        ? await execTarget.start(execTarget.env, context.workspaceRealPath, signal, execTarget.assertCanStart)
        : undefined;
      const { id, logPath } = backgroundShellRegistry.start(
        execTarget,
        context.workspaceRealPath,
        options?.onExit,
        shellSessionId ?? context.ownerId,
        command,
        options?.onHumanAction
          ? (shell, action) => options.onHumanAction!(shell.command, action)
          : undefined,
        managedProcess,
      );
      const exemptNote = execTarget.exemptReason ? `\n[沙盒豁免] ${execTarget.exemptReason}` : "";
      return {
        content: [{
          type: "text" as const,
          text: `已后台启动: ${command}\n本条仅为启动回执，不是命令完成或服务就绪的证据。\n后台 ID: ${id}\n输出自动收集(面板实时显示),完整输出落盘: ${logPath}\n命令退出后结果将自动注入会话。无需在命令中手动重定向输出——手动重定向会绕过自动收集,面板和通知将无内容。${exemptNote}`,
        }],
        details: { phase: "accepted", backgroundId: id, logPath, completionEvidence: false },
      };
    },

  // SDK 的 AgentToolResult = { content: (TextContent|ImageContent)[]; details: T }，
  // details 必填、content 的 type 必须是字面量 "text"。本文件的 execute 有 8 条返回路径，
  // 其中多数只给 content、且有一处经 appendExemptNote 展开后 type 被放宽成 string。
  // 逐点收窄要同时改 runForeground 的 4 个 resolve、2 个 onUpdate 与两个签名，
  // 收益（去掉一条断言）小于风险，先保留断言并在此记录原因。
  } satisfies ToolDefinition;
}

/** 停止后台命令工具 —— Mint 主动停止自己启动的后台命令。
 *  与 stop_agent 对称：不传 id 停全部；来源记 mint → 退出通知文案显示「已中止」
 *  （区别于用户点 UI 按钮的「已由用户中止」）。绕过本工具直接 kill 进程会让 EM
 *  判定为意外退出（通知显示「失败」），故工具描述里明确要求走此入口。 */
export function createStopShellTool(): ToolDefinition {
  /** 命令摘要（列表与返回文本共用，单行 + 截断） */
  const summarize = (s: BackgroundShell): string => s.command.replace(/\s+/g, " ").slice(0, 60);
  return {
    name: "stop_shell",
    label: "停止后台命令",
    description:
      "停止当前会话正在运行的后台命令(bash 工具 background: true 启动的)。"
      + "指定 id 只停该条(后台 ID 由 bash 返回)；不传 id 则停止全部。"
      + "使用场景:① 命令跑偏/报错刷屏要中止 ② 服务、监听类命令不再需要 ③ 用户要求停下。",
    promptSnippet: "停止运行中的后台命令(可指定 id,缺省停全部)",
    promptGuidelines: [
      "后台命令方向不对、刷屏或用户要求停时用此工具，不要绕过它直接 kill 进程——kill 会让 EM 判定为意外失败(通知显示「失败」)",
      "不传 id 会停止全部后台命令；只想停某一条时传 bash 返回的后台 ID",
    ],
    parameters: {
      type: "object" as const,
      properties: {
        id: { type: "string" as const, description: "可选:后台命令 ID(bash 工具返回)，不传则停止全部" },
        reason: { type: "string" as const, description: "可选:停止原因(便于记录)" },
      },
    },
    async execute(
      _tid: string,
      params: Record<string, unknown>,
      _signal?: AbortSignal,
      _onUpdate?: ((partial: ToolResult) => void) | undefined,
      ctx?: any,
    ) {
      // 主会话可管理自己及后代子 Agent 启动的命令；子会话只拥有自己。
      // 会话信息缺失时 fail-closed，不能退化为“能停止所有会话”。
      let sessionId: string | undefined;
      try { sessionId = ctx?.sessionManager?.getSessionId?.(); } catch { /* 会话信息不可用 */ }
      const mine = (): BackgroundShell[] => {
        if (!sessionId) return [];
        const owned = getOwnedSessionIds(sessionId);
        return backgroundShellRegistry.list().filter((s) => !!s.sessionId && owned.has(s.sessionId));
      };
      const reason = params.reason ? `(${String(params.reason)})` : "";
      if (params.id) {
        const id = String(params.id);
        const target = mine().find((s) => s.id === id);
        if (!target) {
          const running = mine();
          const hint = running.length > 0
            ? `当前运行中: ${running.map((s) => `${s.id}(${summarize(s)})`).join(", ")}`
            : "当前会话没有运行中的后台命令";
          return ok(`后台命令 ${id} 未在运行中。${hint}`);
        }
        backgroundShellRegistry.stop(id, "mint");
        return ok(`已停止后台命令 ${id}: ${summarize(target)}${reason}`);
      }
      const running = mine();
      if (running.length === 0) return ok("当前会话没有运行中的后台命令");
      for (const s of running) backgroundShellRegistry.stop(s.id, "mint");
      const list = running.map((s) => `- ${s.id}: ${summarize(s)}`).join("\n");
      return ok(`已停止 ${running.length} 个后台命令${reason}:\n${list}`);
    },

  // SDK 的 AgentToolResult = { content: (TextContent|ImageContent)[]; details: T }，
  // details 必填、content 的 type 必须是字面量 "text"。本文件的 execute 有 8 条返回路径，
  // 其中多数只给 content、且有一处经 appendExemptNote 展开后 type 被放宽成 string。
  // 逐点收窄要同时改 runForeground 的 4 个 resolve、2 个 onUpdate 与两个签名，
  // 收益（去掉一条断言）小于风险，先保留断言并在此记录原因。
  } satisfies ToolDefinition;
}
