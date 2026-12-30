import { workspacePaths } from "./workspace-paths";
import { projectSourceExtension } from "./mibo-project-source";
import {createMintPinTool} from "./mint-pin-tool";
/**
 * Pi 单会话封装 — create/resume/prompt/steer/abort/dispose
 *
 * 通过 pi-sdk.ts wrapper 懒加载 Pi SDK（ESM-only → CJS dynamic import）
 */

import type {
  AgentSession,
  CreateAgentSessionOptions,
  ToolDefinition,
  SessionManager,
} from "./pi-sdk";
import type { ExtensionError, InlineExtension } from "@earendil-works/pi-coding-agent";
import fs from "node:fs";
import {createHash} from "node:crypto";
import type { MintRuleSnapshot, MintRuleSource } from "../../shared/mint-rules";
import {projectRuleRevision} from "./project-rule-files";
import path from "node:path";
import {
  createAgentSession,
  getDefaultResourceLoaderClass,
  getCreateCodingTools,
  getCreateExtraBuiltinTools,
  clearPiExtensionCache,
} from "./pi-sdk";
import { ensureSessionManagerClass, getPiSessionDir } from "./pi-session-dir";
import { createEnhancedBashTool, createStopShellTool } from "./background-shell/tool";
import { createEnhancedPowerShellTool } from "./background-shell/powershell-tool";
import { createEnhancedEditTool } from "./enhanced-edit";
import { createEnhancedReadTool } from "./enhanced-read";
import type { BackgroundShell } from "./background-shell/registry";
import type { HumanAction } from "./background-shell/human-action";
import type { PreparedRole, TemplateCaller } from "../../shared/agent-templates";
import { withSessionCreationLock } from "./session-permission-gate";
import { bindWorkerToolset } from "./tool-registry";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { Model } from "@earendil-works/pi-ai";
import { getSettingsManager, getModelRuntime } from "./pi-init";
import { configureChatCompaction } from "./chat-compaction";
import { Store } from "./store";
import { wrapToolWithPermission } from "./permission/wrap-tool";
import { createGuardedFileTool } from "./permission/structured-file-tools";
import type { CanUseToolOptions, PermissionResult } from "./permission/agent-permission-service";
import { sessionSkills, isGuidanceBranch } from "./skill-service";
import { discoverAvailableExtensions, recordPiExtensionError, recordPiExtensionStats } from "./pi-extension-service";
import { createPiExtensionUi } from "./pi-extension-ui";
import { normalizePermissionMode } from "./permission/execution-context";
import { createMcpSessionExtensions, disposeMcpSession } from "./mcp-runtime";
import { safeProjectDesignSection } from "./project-design";
import { trackRoutingSession } from "./auto-model-routing";
import { loadProjectRuleFiles, getAgentDeliveryRules, withAgentDeliveryRules } from "./agent-context-rules";
import type { AgentDeliveryMode } from "./agent-context-rules";
import { conversationSettingsUpdate } from "./system-prompt-manager";
import { startWindowsSessionPrewarm, stopWindowsSessionPrewarm } from "./sandbox/windows-session-prewarm";
import { abandonWindowsDraftPrewarm, adoptWindowsDraftPrewarm, commitWindowsDraftPrewarm } from "./sandbox/windows-draft-prewarm";

const sessionRules = new WeakMap<AgentSession, () => MintRuleSnapshot | null>();
export function getMintSessionRules(session: AgentSession): MintRuleSnapshot | null {
  return sessionRules.get(session)?.() ?? null;
}

const routingReleases = new WeakMap<AgentSession, () => void>();

// 目录工具再导出：既有调用点（project-service / session-service / migration-service /
// task/executor / agent-service）仍从本模块引用，避免无谓的 import 面改动。
// 实现在 pi-session-dir（独立模块，依赖面小、可单测）。`tryGetPiSessionDir` 供同步调用点
// 兜底（未预热时返回 undefined 而不抛），判据见其注释。
export { getPiSessionDir, tryGetPiSessionDir } from "./pi-session-dir";

// ── 类型 ────────────────────────────────────────────

export interface PiSessionOptions {
  cwd: string;
  agentDir: string;
  model?: Model<any>;
  thinkingLevel?: ThinkingLevel;
  store: Store;
  resumeSessionFile?: string;
  creationKind?: string;
  registeredEmpty?: { id: string; title: string };
  /** A Bot-owned project worker keeps its private journal and host inbox, with only EM's built-in tools. */
  mintBotWorker?: { manager: SessionManager; inbox: InlineExtension; shared?:ToolDefinition[] };
  workerRole?: { manager?: SessionManager; caller: TemplateCaller; role: PreparedRole; signal?: AbortSignal; checkTarget?: () => void; registerOwner?: (id: string) => void; createPermission?: (owner: string) => NonNullable<PiSessionOptions["canUseTool"]> };
  /** 会话落盘目录（缺省 getPiSessionDir(cwd)）；子 Agent 传 subagents/ 子目录避免平级出现在列表 */
  sessionDir?: string;
  systemPrompt?: string;
  /** 主对话设置按可见版本追加到消息尾部。 */
  getConversationSettings?: () => Record<string, string>;
  canReadMemory?: () => boolean;
  getMemoryReference?: (prompt: string, expectedRevision?: string) => Promise<string | undefined>;
  /** 对话角色默认 conversation；后台任务与委派入口显式传 task，不按模板文字猜测。 */
  deliveryMode?: AgentDeliveryMode;
  /** The chat host can persist and restore inline pages in this project. */
  inlineChatPages?: boolean;
  projectInteractive?:()=>boolean;
  isDesigner?: boolean;
  /** 额外的工具（task 等）。createPiSession 会自动追加基础 coding 工具 */
  extraTools?: ToolDefinition[];
  /** Session metadata only, supplied by the host for the first user prompt. */
  initialTitleTool?: ToolDefinition;
  /** 权限回调：对所有工具（含基础 coding 工具）生效；缺省不包装 */
  canUseTool?: (toolName: string, input: Record<string, unknown>, options: CanUseToolOptions) => Promise<PermissionResult>;
  /** 后台 shell 进程退出回调（主会话传入,结果注入主会话；缺省不通知） */
  onShellExit?: (shell: BackgroundShell) => void;
  /** 命令输出出现「需要人操作」信号（按键/输入提示）的回调（主会话传入,注入其会话；缺省不提示） */
  onShellHumanAction?: (command: string, action: HumanAction) => void;
  onExtensionError?: (error: ExtensionError) => void;
  onUiPrompt?: (waiting: boolean, manager: SessionManager) => void;
  /** Executable Pi extensions require a full-access session. */
  permissionMode?: string;
  getPermissionMode?: () => string | undefined;
  executionOwner?: string;
  /** File changes from asynchronous delegations use their own stable owner. */
  changeOwner?: string;
  sandboxDraftKey?: string;
  onSandboxPreparation?: (sessionId: string, state: import("./sandbox/windows-session-prewarm").WindowsPreparationStatus, error: string | undefined, preparationId: string) => void;
}

// ── 工厂函数 ────────────────────────────────────────

async function buildSession(
  opts: PiSessionOptions,
  sessionManager: SessionManager,
): Promise<AgentSession> {
  const worker = opts.workerRole;
  const currentMode = () => normalizePermissionMode(opts.getPermissionMode?.() ?? opts.permissionMode);
  const checkWorker = () => {
    if (worker) { worker.signal?.throwIfAborted(); worker.checkTarget?.(); }
  };
  const loadout = worker && bindWorkerToolset({
    ...worker, cwd: opts.cwd, owner: sessionManager.getSessionId(), getMode: currentMode, authorize: worker.createPermission?.(sessionManager.getSessionId()) ?? opts.canUseTool,
    check: checkWorker,
  });
  if (loadout) opts = { ...opts, canUseTool: loadout.authorize };
  const modelRuntime = await getModelRuntime(opts.store);
  const DRL = await getDefaultResourceLoaderClass();
  const sdk = await import("@earendil-works/pi-coding-agent");
  const admitted = (tool: ToolDefinition) => !loadout || loadout.admits(tool.name);
  if (loadout?.materials) {
    const settingsManager = sdk.SettingsManager.inMemory();
    const cwd = opts.sessionDir ?? opts.agentDir;
    const resourceLoader = new DRL({ cwd, agentDir: cwd, settingsManager, noExtensions: true, appendSystemPrompt: [],
      disabledBuiltinExtensions: ["mcp"], noSkills: true, noContextFiles: true, noPromptTemplates: true, noThemes: true, systemPrompt: opts.systemPrompt });
    checkWorker();
    await resourceLoader.reload();
    checkWorker();
    const customTools = (opts.extraTools ?? []).filter(admitted).map(tool => wrapToolWithPermission(tool, { canUseTool: opts.canUseTool }));
    const { session } = await createAgentSession({ cwd, agentDir: opts.agentDir, modelRuntime, model: opts.model, thinkingLevel: opts.thinkingLevel,
      sessionManager, settingsManager, resourceLoader, customTools, tools: customTools.map(tool => tool.name) });
    routingReleases.set(session, trackRoutingSession(modelRuntime, session));
    return session;
  }
  const confined = loadout?.profile === "project-read";
  const settingsMgr = confined ? sdk.SettingsManager.inMemory() : await getSettingsManager(opts.cwd, opts.agentDir);
  const createTools = await getCreateCodingTools();
  // 实时权限门（纵深防御）：主防线是 agent-service 的 withSessionCreationLock——切档提交与
  // 「创建+登记」串行化，提交不会落在 reload 中途。锁外路径或未来回归下，这里在创建期异步
  // 边界复核实时模式：standard 一旦正式提交，后续边界不再把扩展交给 loader / bindExtensions。
  // 注意 await reload() 是单个 await，其内部「import → 工厂执行」无法插入检查——那个窗口
  // 只能靠锁的串行化消除，不是本门禁的能力范围。
  const liveMode = () => loadout?.profile === "project-read" ? "readonly" : currentMode();
  const visualContext = () => {
    checkWorker();
    return safeProjectDesignSection(opts.cwd, !!loadout && liveMode() === "readonly");
  };
  const allowExternal = !opts.mintBotWorker && (!loadout || loadout.external);
  const approvedExtensions = allowExternal && liveMode() === "full"
    ? (await discoverAvailableExtensions({ projectPath: opts.cwd }))
      .filter((item) => item.approved && item.enabledInPi && !!item.fingerprint)
      .map((item) => item.path)
    : [];
  const installedPackages = confined ? { skills: [], prompts: [], themes: [] } : await new sdk.DefaultPackageManager({
    cwd: opts.cwd, agentDir: opts.agentDir, settingsManager: settingsMgr,
  }).resolve(async () => "skip");
  const packagePaths = (items: typeof installedPackages.skills) => items
    .filter((item) => item.enabled && item.metadata.origin === "package")
    .map((item) => item.path);

  const codingTools = createTools(opts.cwd);
  // bash 用增强版替换(原生 + background 参数):同名工具后者覆盖前者(agent-session Map.set)
  // 放在最后,确保覆盖 codingTools 中的原生 bash
  const enhancedBash = await createEnhancedBashTool(opts.cwd, {
    includeExitReceipt: !!opts.mintBotWorker,
    onExit: opts.onShellExit,
    onHumanAction: opts.onShellHumanAction,
  });
  // edit 用增强版替换(原生 + diff 注入返回文本):Mint 可见变更内容
  const enhancedEdit = await createEnhancedEditTool(opts.cwd, opts.canUseTool, opts.changeOwner ?? opts.executionOwner);
  const checkedWrite = sdk.defineTool(createGuardedFileTool(sdk.createWriteToolDefinition, opts.cwd, opts.canUseTool, opts.changeOwner ?? opts.executionOwner));
  // read 用增强版替换(原生 + 二进制文档 pdf/docx/xlsx/pptx 抽取文本):非文档完全委托原生
  const enhancedRead = await createEnhancedReadTool(opts.cwd, codingTools);
  const codingToolsReplaced = codingTools.filter((t) => t.name !== "bash" && t.name !== "edit" && t.name !== "read").map(tool=>tool.name==="write"?{
    ...checkedWrite,description:`${checkedWrite.description}\n写入前掌握目标文件现状；内容可能超过单次输出能力时分块写入，后续用实际编辑工具补齐，并核对最终文件，不能截断后声称完成。`,
  }:tool);
  // grep/find/ls/powershell：SDK 内置但默认不激活（getCreateCodingTools 只含 read/bash/edit/write）。
  // 补齐后均可用——ls/find 纯 JS 立即可用；grep 依赖 rg（SDK 首次调用自动下载）；
  // powershell 只在 Windows 存在（SDK 在非 win32 下直接抛错，见其 utils/shell.js getPowerShellConfig），
  // 其他平台注册了也只会白占工具位并写进系统提示词，故按平台门禁。
  const {
    createGrepToolDefinition,
    createFindToolDefinition,
    createLsToolDefinition,
  } = await getCreateExtraBuiltinTools();
  const enhancedPowerShell = process.platform === "win32" ? await createEnhancedPowerShellTool(opts.cwd, {
    onExit: opts.onShellExit,
    onHumanAction: opts.onShellHumanAction,
    includeExitReceipt: !!opts.mintBotWorker,
  }) : undefined;
  // 统一权限包装：extraTools 与基础 coding 工具、额外内置工具全部生效
  const wrapAll = (tools: ToolDefinition[]): ToolDefinition[] =>
    opts.canUseTool ? tools.map((t) => wrapToolWithPermission(t, { canUseTool: opts.canUseTool, changeOwner: opts.changeOwner ?? opts.executionOwner })) : tools;
  const pins = (opts.deliveryMode ?? "conversation") === "conversation" && !worker && !opts.mintBotWorker ? createMintPinTool(sessionManager,opts.cwd) : undefined;
  let bindings:ReturnType<typeof import("./project-plugins/sdk").projectBindings>|undefined;
  if(process.env.EASYMINT_STANDALONE!=="true"&&opts.projectInteractive?.()&&!worker&&!opts.mintBotWorker&&opts.deliveryMode==="conversation"&&opts.canUseTool){
    try{
      const project=(await import("./project-plugins/host")).projectPlugins(opts.store,opts.cwd);
      await project.packages.ready;
      bindings=(await import("./project-plugins/sdk")).projectBindings(project,sessionManager,liveMode,opts.projectInteractive);
    }catch(error){
      const message=error instanceof Error?error.message:String(error);
      console.error("[project-plugins] cannot initialize:",message);
      opts.onExtensionError?.({extensionPath:"easymint-project-plugins",event:"load",error:message});
    }
  }
  const tools = [
    ...(pins ? [pins.tool] : []),
    ...(opts.initialTitleTool ? [opts.initialTitleTool] : []),
    ...wrapAll(bindings ? bindings.definitions(opts.extraTools??[]) : opts.extraTools??[]),
    ...wrapAll(bindings?.tools??[]),
    ...wrapAll(codingToolsReplaced),
    ...wrapAll([
      ...(enhancedPowerShell ? [enhancedPowerShell] : []),
      enhancedBash,
      enhancedEdit,
      enhancedRead,
      createStopShellTool(),
      createGrepToolDefinition(opts.cwd),
      createFindToolDefinition(opts.cwd),
      createLsToolDefinition(opts.cwd),
    ]),
  ].filter(admitted);

  // Only MiBo supplies these trusted host bindings. They have no workspace
  // handles and cannot shadow or replace a coding tool or its sandbox check.
  const ownToolNames = new Set(tools.map((tool) => tool.name));
  for(const tool of opts.mintBotWorker?.shared??[]){
    if(ownToolNames.has(tool.name)||codingTools.some(t=>t.name===tool.name)||opts.extraTools?.some(t=>t.name===tool.name))
      throw Error("MiBo 工具名称冲突："+tool.name);
    ownToolNames.add(tool.name);
    tools.push(tool);
  }
  const permissionExtension: InlineExtension = {
    name: "easymint-permission",
    hidden: true,
    factory(pi) {
      if(pins){pi.on("agent_start",()=>pins.clear());pi.on("agent_end",()=>pins.finish());}
      pi.on("ui_prompt_start", () => { opts.onUiPrompt?.(true, sessionManager); });
      pi.on("ui_prompt_end", () => { opts.onUiPrompt?.(false, sessionManager); });
      pi.on("tool_call", async (event, ctx) => {
        if (!opts.canUseTool) return;
        const origin = pi.getAllTools().find(tool => tool.name === event.toolName)?.sourceInfo.path;
        if (ownToolNames.has(event.toolName) && origin === `<sdk:${event.toolName}>`) return;
        const trustedMcp = origin === "<inline:easymint-mcp>" || origin === "<inline:easymint-codemode>" || origin === "<inline:easymint-tool-search>";
        if (!trustedMcp && normalizePermissionMode(opts.getPermissionMode?.() ?? opts.permissionMode) !== "full") {
          return { block: true, reason: "Pi 扩展工具仅在完全访问模式可用" };
        }
        const authorize = loadout?.authorizeExternal ?? opts.canUseTool;
        const decision = await authorize(event.toolName, event.input, {
          signal: ctx.signal ?? new AbortController().signal,
          toolUseID: event.toolCallId,
          displayName: event.toolName,
        });
        if (decision.behavior === "deny") return { block: true, reason: decision.message || "操作被拒绝" };
        if (decision.updatedInput) Object.assign(event.input, decision.updatedInput);
      });
    },
  };
  // Resource discovery must not install packages merely because a project settings.json
  // names them. Extensions are resolved from the approved, already-installed file paths.
  const resourceSettings = confined ? settingsMgr : sdk.SettingsManager.fromStorage({
    withLock(scope, fn) {
      const file = scope === "global"
        ? path.join(opts.agentDir, "settings.json")
        : path.join(opts.cwd, sdk.CONFIG_DIR_NAME, "settings.json");
      const raw = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")) : {};
      const value = JSON.stringify({ ...raw, packages: [] });
      if (fn(value) !== undefined) throw new Error("资源扫描禁止修改 Pi 设置");
    },
  }, { projectTrusted: true });
  // 扩展工具不经 customTools 权限包装；此钩子在外部扩展事件处理器之后检查最终参数。
  // noExtensions 阻止 SDK 默认路径在授权前执行，只有显式列出的已授权入口会加载。
  // loader 构造前最后一次复核实时模式：若创建期间已切离 full，本会话不加载任何扩展。
  const extensionPaths = liveMode() === "full" ? approvedExtensions : [];
  const mcpExtensions = opts.canUseTool && allowExternal ? await createMcpSessionExtensions({
    cwd: opts.cwd, agentDir: opts.agentDir, owner: opts.executionOwner ?? sessionManager.getSessionId(),
    sessionId: sessionManager.getSessionId(), manager: sessionManager, getMode: () => opts.getPermissionMode?.() ?? opts.permissionMode,
  }) : [];
  // SDK 先解析基础 prompt，再解析 append；无自定义内容时保留其原生身份、工具指南等段。
  let usesSdkDefaultPrompt = false;
  let ruleWarnings: string[] = [];
  let ruleRevision=projectRuleRevision(opts.cwd,opts.agentDir);
  let ruleFiles:Array<{path:string;content:string}>=[];
  let ruleSources: MintRuleSource[] = [];
  let lastApplied: { sources: MintRuleSource[]; revision: number } | undefined;
  function readRules(log: boolean) {
    const sources: MintRuleSource[] = [], warnings: string[] = [];
    ruleFiles = loadProjectRuleFiles(opts.cwd, opts.agentDir, message => {
      warnings.push(message);
      if (log) console.warn(message);
    }, confined, sources);
    ruleWarnings = warnings;
    ruleSources = sources;
    ruleRevision = projectRuleRevision(opts.cwd, opts.agentDir);
  }
  const guardedLoader = new DRL({
    cwd: opts.cwd,
    agentDir: opts.agentDir,
    settingsManager: resourceSettings,
    // EasyMint loads its own global AGENTS and project rules below; do not
    // run a second SDK discovery pass that could read another agent's rules.
    noContextFiles: true,
    ...(confined ? { noSkills: true, noThemes: true, noPromptTemplates: true, appendSystemPrompt: [], systemPrompt: opts.systemPrompt } : {}),
    noExtensions: true,
    additionalExtensionPaths: extensionPaths,
    ...(!allowExternal ? { disabledBuiltinExtensions: ["mcp"] } : {}),
    additionalSkillPaths: packagePaths(installedPackages.skills),
    additionalPromptTemplatePaths: packagePaths(installedPackages.prompts),
    additionalThemePaths: packagePaths(installedPackages.themes),
    extensionFactories: [...mcpExtensions, ...(bindings?[bindings.extension]:[]), permissionExtension, ...(opts.mintBotWorker ? [opts.mintBotWorker.inbox] : []), {
      name: "easymint-project-visual", hidden: true, factory: pi => {
        projectSourceExtension(pi);
        const withoutOldMemory = <T extends { role: string }>(messages: T[]) => messages.filter(message =>
          message.role !== "custom" || !("customType" in message) || message.customType !== "easymint_memory");
        // Only the position and revision belong in the Pi journal. Memory text
        // remains session-local and can never replace a different revision on resume.
        type Snapshot = {revision:string;content:string};
        let snapshot:Snapshot|undefined;
        let checkedRevision:string|undefined;
        const allowed = () => !!opts.getMemoryReference && (opts.canReadMemory?.() ?? true);
        const readSnapshot=async(expectedRevision?: string):Promise<Snapshot|undefined>=>{
          const content=await opts.getMemoryReference?.("", expectedRevision);
          if(!content || !allowed())return;
          return {revision:createHash("sha256").update(content).digest("hex"),content};
        };
        // Pi 1.11 folds all system deltas into the head if a plain context
        // handler replaces a message. Resolve this slot after that pass, leaving
        // every SDK system/tool message in its original position.
        pi.on("context_with_system", async event => {
          const slot=event.messages.find(m=>m.role==="custom"&&m.customType==="easymint_memory");
          if(!slot || slot.role!=="custom")return;
          const revision=(slot.details as {revision?:string}|undefined)?.revision;
          try{
            if(!allowed()){
              snapshot=undefined;
              checkedRevision=undefined;
            }else if(revision && snapshot?.revision!==revision && checkedRevision!==revision){
              checkedRevision=revision;
              const restored=await readSnapshot(revision);
              snapshot=restored?.revision===revision?restored:undefined;
            }
            const value=snapshot;
            if(value && value.revision===revision && allowed()){
              return {messages:event.messages.flatMap(m=>m.role!=="custom" || m.customType!=="easymint_memory"
                ? [m] : m===slot ? [{...m,content:value.content}] : [])};
            }
          }catch(error){console.warn("[memory] 无法恢复初始参考",error);}
          return {messages:withoutOldMemory(event.messages)};
        });
        pi.on("before_agent_start",async event=>{
          if(event.messageType!=="user" || !allowed())return;
          const projection=sessionManager.buildSessionProjection();
          if(projection.messages.some(m=>m.role==="custom"&&m.customType==="easymint_memory"))return;
          const branch=sessionManager.getBranch();
          const epoch=[...branch].reverse().find(e=>e.type==="compaction")?.id??"initial";
          if(branch.some(e=>e.type==="custom"&&e.customType==="easymint_memory_empty"&&e.data===epoch))return;
          try{
            snapshot=await readSnapshot();
            if(!allowed())return;
            if(snapshot)return {message:{customType:"easymint_memory",content:"",display:false,details:{revision:snapshot.revision}}};
            pi.appendEntry("easymint_memory_empty",epoch);
          }catch(error){console.warn("[memory] 初始参考未加载:",error);}
        });
        pi.on("session_before_compact", ({ preparation }) => {
          preparation.messagesToSummarize = withoutOldMemory(preparation.messagesToSummarize);
          preparation.turnPrefixMessages = withoutOldMemory(preparation.turnPrefixMessages);
        });
        pi.on("before_agent_start", async (event) => {
          // Reload the actual rule sources at turn boundaries, including external edits.
          readRules(false);
          event.systemPromptOptions.contextFiles=ruleFiles;
          const visual = visualContext().trim();
          const sections = event.systemPromptOptions.sections;
          sections.easymint_rule_loading=ruleWarnings.length?`项目规则加载诊断（不是新规则）：\n${ruleWarnings.join("\n")}\n不得声称已读取失败的文件。`:"";
          const open = "<easymint_project_visual>", close = "</easymint_project_visual>";
          // 只切掉宿主生成的外壳，不解析／替换任意用户正文中的标签。
          sections.easymint_project_visual = visual.startsWith(open) && visual.endsWith(close)
            ? visual.slice(open.length, -close.length).trim() : visual;
          if (event.systemPromptOptions.forceSystemPrompt !== undefined) {
            // 已授权扩展可以提供opaque基底；SDK的force会跳过sections，补上当轮宿主拥有的段。
            const current = ["easymint_rule_loading","easymint_project_visual"]
              .filter(key => sections[key]).map(key => `<${key}>\n${sections[key]}\n</${key}>`).join("\n\n");
            const core=getAgentDeliveryRules(opts.deliveryMode, opts.inlineChatPages);
            const project=ruleFiles.length?`<project_context>\n${ruleFiles.map(file=>`## ${file.path}\n${file.content}`).join("\n\n")}\n</project_context>`:"";
            const required=[core,project,current].filter(value=>value&&!event.systemPromptOptions.forceSystemPrompt!.includes(value));
            event.systemPromptOptions.forceSystemPrompt+=required.length?`\n\n${required.join("\n\n")}`:"";
          }
          // Startup discovery (including a reload) is not a turn. Only publish
          // the inventory once Mint has supplied it to Pi for this turn.
          lastApplied = { sources: ruleSources, revision: ruleRevision };
        });
        const getSettings = opts.getConversationSettings;
        if (getSettings) {
          let currentSettings: ReturnType<typeof getSettings> | undefined;
          pi.on("before_agent_start", () => {
            const roots = confined ? [] : workspacePaths(opts.cwd);
            currentSettings = { ...getSettings(), ...(roots.length ? { "附加工作目录": JSON.stringify(roots) } : {}) };
            const message = conversationSettingsUpdate(currentSettings, sessionManager.buildSessionProjection().entries, opts.deliveryMode);
            if (message) return { message };
          });
          // Overflow recovery continues this run without another before_agent_start.
          pi.on("session_compact", async event => {
            if (!event.willRetry || !currentSettings) return;
            const message = conversationSettingsUpdate(currentSettings, sessionManager.buildSessionProjection().entries, opts.deliveryMode);
            if (message) await pi.sendMessage(message, { deliverAs: "steer" });
          });
        }
      },
    }],
    systemPromptOverride: base => {
      const effective = opts.systemPrompt || base;
      usesSdkDefaultPrompt = !effective;
      return effective ? withAgentDeliveryRules(effective, ruleWarnings, opts.deliveryMode, opts.inlineChatPages) : effective;
    },
    appendSystemPromptOverride: base => usesSdkDefaultPrompt ? [...base, withAgentDeliveryRules("", ruleWarnings, opts.deliveryMode, opts.inlineChatPages)] : base,
    agentsFilesOverride: () => {
      checkWorker();
      readRules(true);
      return {agentsFiles:ruleFiles};
    },
    skillsOverride: (base) => {
      if (confined) return { skills: [], diagnostics: base.diagnostics };
      const main = !worker && !opts.mintBotWorker && opts.deliveryMode !== "task";
      const guided = main && (opts.creationKind === "project-created" || opts.creationKind === "direct-create"
        || isGuidanceBranch(sessionManager.getBranch()));
      return {
        skills: sessionSkills(opts.cwd, base.skills, guided, main, sessionManager),
        diagnostics: base.diagnostics,
      };
    },
  });
  for (const extensionPath of extensionPaths) recordPiExtensionError(extensionPath);
  await clearPiExtensionCache();
  checkWorker();
  if (worker && extensionPaths.length && liveMode() !== "full") throw new Error("执行权限已收紧，停止加载扩展。");
  await guardedLoader.reload();
  checkWorker();
  bindings?.prepare([...ownToolNames,...guardedLoader.getExtensions().extensions.flatMap(e=>[...e.tools.keys()])]);
  for (const extension of guardedLoader.getExtensions().extensions) {
    recordPiExtensionStats(extension.resolvedPath, extension.tools.size, extension.commands.size);
  }
  for (const error of guardedLoader.getExtensions().errors) {
    recordPiExtensionError(error.path, error.error);
    opts.onExtensionError?.({ extensionPath: error.path, event: "load", error: error.error });
  }

  const sessionOpts: CreateAgentSessionOptions = {
    // A MiBo worker's journal and SDK runtime follow MiBo, while its tools and rules follow the bound project.
    cwd: opts.mintBotWorker ? sessionManager.getCwd() : opts.cwd,
    agentDir: opts.agentDir,
    modelRuntime: modelRuntime as any,
    model: opts.model as any,
    thinkingLevel: opts.thinkingLevel,
    settingsManager: settingsMgr as any,
    resourceLoader: guardedLoader,
    sessionManager: sessionManager as any,
    customTools: tools,
    ...(loadout && !allowExternal ? { tools: [...ownToolNames] } : {}),
    noTools: "builtin",
    excludeTools: ["create_agent_template"],
  };

  const { session } = await createAgentSession(sessionOpts);
  if (!worker && !opts.mintBotWorker && opts.deliveryMode === "conversation") {
    configureChatCompaction(session, () => opts.store.getContextThreshold());
  }
  sessionRules.set(session, () => lastApplied ? {
    sources: lastApplied.sources,
    pending: lastApplied.revision !== projectRuleRevision(opts.cwd, opts.agentDir),
  } : null);
  // Pi 1.3 catches before_agent_start errors (extensions/runner.js). Validate public
  // turn entry points before Pi mutates history; the hook also aborts queued turns.
  const prompt = session.prompt.bind(session);
  session.prompt = async (...args) => { visualContext(); return prompt(...args); };
  const customMessage = session.sendCustomMessage.bind(session);
  session.sendCustomMessage = async (...args) => { visualContext(); return customMessage(...args); };
  const userMessage = session.sendUserMessage.bind(session);
  session.sendUserMessage = async (...args) => { visualContext(); return userMessage(...args); };
  const steer = session.steer.bind(session);
  session.steer = async (...args) => { visualContext(); return steer(...args); };
  const followUp = session.followUp.bind(session);
  session.followUp = async (...args) => { visualContext(); return followUp(...args); };
  routingReleases.set(session, trackRoutingSession(modelRuntime, session));
  // reload 期间切档的兜底：工厂已在 reload 中执行（单个 await 内无法抢占），但不再把
  // 扩展事件与 UI 绑定进会话；调用方（agent-service 的创建门禁）会弃用此会话按收紧后的模式重建。
  try {
    checkWorker();
    if (extensionPaths.length === 0 || liveMode() === "full") await session.bindExtensions({
      mode: "rpc",
      uiContext: createPiExtensionUi(opts.cwd),
      onError: (error) => {
        recordPiExtensionError(error.extensionPath, error.error);
        opts.onExtensionError?.(error);
        console.error(`[pi-extension] ${error.extensionPath} ${error.event}: ${error.error}`);
      },
    });
    await bindings?.bind(session);
    checkWorker();
  } catch (error) {
    await disposePiSession(session);
    throw error;
  }
  if (opts.canUseTool && opts.deliveryMode !== "task") {
    const owner = sessionManager.getSessionId();
    startWindowsSessionPrewarm(session, opts.cwd, owner, liveMode, (state, error, preparationId) => opts.onSandboxPreparation?.(owner, state, error, preparationId));
  }
  return session;
}

export async function createPiSession(opts: PiSessionOptions): Promise<AgentSession> {
  if (opts.mintBotWorker && !opts.canUseTool) throw new Error("项目执行需要宿主权限检查。");
  const SM = await ensureSessionManagerClass();
  const sessionDir = opts.sessionDir ?? getPiSessionDir(opts.cwd);
  const sessionManager = opts.mintBotWorker?.manager ?? opts.workerRole?.manager ?? SM.create(opts.workerRole?.role.profile === "web-research" ? sessionDir : opts.cwd,
    sessionDir, opts.registeredEmpty ? {id:opts.registeredEmpty.id} : undefined);
  if (opts.registeredEmpty) sessionManager.appendSessionInfo(opts.registeredEmpty.title);
  if (opts.workerRole) {
    const worker = opts.workerRole;
    const create = async () => {
      worker.signal?.throwIfAborted();
      worker.checkTarget?.();
      worker.registerOwner?.(sessionManager.getSessionId());
      try { return await buildSessionWithDraft(opts, sessionManager); }
      catch (error) { await disposeMcpSession(sessionManager); throw error; }
    };
    return worker.caller === "em" && worker.role.profile === "project-work" && !worker.role.readOnly
      ? withSessionCreationLock(create) : create();
  }
  return buildSessionWithDraft(opts, sessionManager);
}

export async function resumePiSession(opts: PiSessionOptions): Promise<AgentSession> {
  if (!opts.resumeSessionFile) {
    throw new Error("resumeSessionFile is required for resume");
  }
  const SM = await ensureSessionManagerClass();
  const sessionDir = getPiSessionDir(opts.cwd);
  const sessionManager = SM.open(opts.resumeSessionFile, sessionDir, opts.cwd);
  return buildSessionWithDraft(opts, sessionManager);
}

async function buildSessionWithDraft(opts: PiSessionOptions, sessionManager: SessionManager): Promise<AgentSession> {
  const owner = sessionManager.getSessionId();
  let workspace = path.resolve(opts.cwd);
  try { workspace = fs.realpathSync.native(workspace); } catch { /* use the resolved project path */ }
  const key = opts.sandboxDraftKey;
  const adopted = !!key && !!opts.canUseTool && normalizePermissionMode(opts.getPermissionMode?.() ?? opts.permissionMode) === "standard"
    && adoptWindowsDraftPrewarm(key, owner, workspace);
  try {
    const session = await buildSession(opts, sessionManager);
    if (adopted) commitWindowsDraftPrewarm(key!, owner);
    return session;
  } catch (error) {
    if (adopted) await abandonWindowsDraftPrewarm(key!, owner);
    throw error;
  }
}


// Display metadata can be reused independently of the Pi session state.
// Keep the original SDK enumeration for resume, writes, exports and cleanup.
export function listPiSessions(cwd: string): Promise<import("@earendil-works/pi-coding-agent").SessionInfo[]>;
export function listPiSessions(cwd: string, view: { sidebar: true; id?: string }): Promise<import("./session-preview").SidebarSession[]>;
export async function listPiSessions(cwd: string, view?: { sidebar: true; id?: string }) {
  const SM = await ensureSessionManagerClass();
  const sessionDir = getPiSessionDir(cwd);
  if (view) return (await import("./session-catalog")).sidebarSessions(cwd, sessionDir, view.id);
  return SM.list(cwd, sessionDir);
}

const closingSessions = new WeakMap<AgentSession, Promise<void>>();

/** Pi's dispose() is synchronous and does not emit session_shutdown. */
export function disposePiSession(session: AgentSession): Promise<void> {
  sessionRules.delete(session);
  const existing = closingSessions.get(session);
  if (existing) return existing;
  const closing = (async () => {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const sandboxClosing = stopWindowsSessionPrewarm(session).then(() => null, error => error);
    try {
      // MCP owns OS processes/leases. Its closure must finish before the generic extension timeout.
      let mcpError: unknown;
      try { await disposeMcpSession(session.sessionManager); } catch (error) { mcpError = error; }
      const sandboxError = await sandboxClosing;
      if (mcpError) throw mcpError;
      if (sandboxError) throw sandboxError;
      if (session.extensionRunner.hasHandlers("session_shutdown")) {
        await Promise.race([
          session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" }),
          new Promise<void>((resolve) => { timeout = setTimeout(resolve, 2000); }),
        ]);
      }
    } catch (error) {
      console.error("[pi-extension] session_shutdown failed:", error);
    } finally {
      if (timeout) clearTimeout(timeout);
      routingReleases.get(session)?.();
      routingReleases.delete(session);
      session.dispose();
    }
  })();
  closingSessions.set(session, closing);
  return closing;
}
