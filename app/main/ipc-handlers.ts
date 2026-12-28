import { ProjectWorkspaces } from "./services/project-workspaces";
import { setWorkspaceLookup } from "./services/workspace-paths";
import { bindProjectDirectory } from "./services/project-directory";
import type { WorkspaceResult } from "../shared/project-workspaces";
import { forgetProjectChat } from "./services/project-plugins/host";
import {registerProjectPluginIpc} from "./services/project-plugins/ipc";
import { isMiBoWorkspace } from "./services/mibo-workspace";
import { workspaceConfirmationChannels } from "../shared/workspace-confirmation";
import { answerWorkspaceConfirmation, confirmInWorkspace } from "./services/workspace-confirmation";
import {readMiBoComposerGlow} from "../shared/mibo-composer-appearance";
import { registerChatAssetIpc } from "./services/chat-asset-ipc";
import { getTurnFileChangeDetails, listTurnFileChanges } from "./services/turn-file-changes";
import { getPiSessionDir, listPiSessions } from "./services/pi-session";
import { getSessionManagerClass } from "./services/pi-sdk";
import { subagentUploads } from "./services/subagent-attachments";
import { parentSubagents } from "./services/subagent-history";
import { isSafeSessionId } from "../shared/session-id";
import { registerMemoryIpc } from "./services/memory/ipc";
import { FORM_ASSIST_KINDS } from "../shared/form-assist";
import { cancellable, FormAssistService } from "./services/form-assist-service";
import { createComposerDraftStore } from "./services/composer-drafts";
import { pastedTextStore } from "./services/pasted-text";
import type { ChatQueueReference } from "../shared/chat-message-queue";
import { saveCreationProjectAssets } from "./services/project-design";
import { imageToolsAvailable, CUSTOM_IMAGE_PREFIX } from "../shared/native-ai";
import { THINKING_ORDER } from "../shared/thinking-levels";
import { saveUiLanguage, getUiLanguageState, t } from "./services/ui-language";
import { isUiLanguage } from "../shared/i18n/locale";
import { BrowserWindow, ipcMain, dialog, app, shell, clipboard } from "electron";
import p from "path";
import fs from "fs";
import { createUsageRefresh } from "./services/usage-refresh";
import { accountUsageLabels } from "../shared/provider-usage";
import { getDesktopProviderUsage } from "./services/desktop-account-usage";
import os from "os";
import { randomUUID } from "node:crypto";
import { ProjectService,creationSessionReady } from "./services/project-service";
import { FileService } from "./services/file-service";
import { inspectProjectFile, readProjectTextFile } from "./services/project-file-open";
import { openBrowserAsset } from "./services/asset-preview-service";
import { FILE_READ_HINTS } from "../shared/file-read";
import { AgentService, getDesignSessionIds, respondAsk } from "./services/agent-service";
import { Store } from "./services/store";
import { broadcast } from "./services/ipc-broadcast";
import { saveCloseToTrayNoticeDismissed } from "./services/close-to-tray-notice";
import { inlineImages } from "../shared/inline-images";
import { getNativeConfig, setNativeRuntimeReadyNotifier } from "./services/native-config";
import { setSandboxDisabledProvider, resetSandboxState } from "./services/sandbox/manager";
import { probeEnvironment } from "./services/provisioning/probe";
import { createEnvironmentController } from "./services/provisioning/controller";
import { resetWindowsRuntimeProbe } from "./services/windows-runtime";
import { windowsDraftKey } from "./services/sandbox/windows-draft-prewarm";
import { WINDOWS_SANDBOX_ENABLED } from "../shared/windows-sandbox";
import { createWindowsDraftHandlers } from "./services/sandbox/windows-draft-ipc";
import { applySessionPermissionTransition } from "./services/session-permission-transition";
import { installDependencies, fixUserns } from "./services/provisioning/run";
import { IMAGE_MIME, resolveHome, nearestExistingDir, emHome } from "./utils/paths";
import { isImagePath } from "../shared/image-files";
import { chatUploadKind, chatUploadTypeError } from "../shared/chat-upload-types";
import { z } from "zod";
import { guard, expectPayload, pathString, nonEmptyString } from "./ipc-validation";
import { execShell } from "./services/shell-service";
import { pathHitsAny, protectedCredentialPaths } from "./services/permission/access-policy";
import { backgroundShellRegistry } from "./services/background-shell/registry";
import { getRunningSummary } from "./services/task/registry";
import { readShellLogTail } from "./services/shell-log";
import { getWindowProjectId, isProjectOpenInAnotherWindow, listOpenProjectIds } from "./services/window-manager";
import { detectGit } from "./utils/git-detector";
import { detectNode } from "./utils/node-detector";
import { getConversationConfig, saveMainChat, restoreMainChat, saveCollaborationMode, deleteCollaborationMode, restoreCollaborationMode } from "./services/system-prompt-manager";
import { OUTPUT_MODES, UI_DESIGN_MODE_ID } from "../shared/collaboration";
import {
  scanSkills,
  readSkill,
  toggleSkill, restoreSkillDefaults, onSkillCatalogChange,
  writeManagedSkill,
  deleteSkill,
  importSkillFromUrl,
  importSkillFromDir,
} from "./services/skill-service";
import { getSkillStats } from "./services/skill-registry";
import { discoverAvailableExtensions, setPiExtensionApproved } from "./services/pi-extension-service";
import { answerPiExtensionPrompt, bindPiExtensionWindow } from "./services/pi-extension-ui";
import {
  scanMcpServers,
  toggleMcpServer,
  getMcpRequiredKeys,
  saveMcpServer,
  deleteMcpServer,
  getMcpServerConfig,
  getMcpConfigPath,
  parseMcpConfig,
  approveMcpServer,
  type McpServerConfig,
  type McpScope,
} from "./services/mcp-service";
import { getMcpStatus, reloadMcpTools, retryMcpServer, testMcpServer, loginMcpServer, logoutMcpServer } from "./services/mcp-runtime";
import {
  writePublishedUpload,
  getUploadStats,
  cleanFiles,
  cleanAll,
} from "./services/upload-cache";
import {
  listSessions,
  listDesignSessions,
  getSessionMessages,
  getAssistantPinText,
  getSubagentMessages,
  renameSession,
  deleteSession,
  getSessionInfo,
  togglePin,
  archiveSession,
  unarchiveSession,
  setLiveSessionLookup,
} from "./services/session-service";
import { readCache, writeCache, writeClientCache, deleteCache } from "./services/session-cache";
import { createSessionSearchHandler } from "./services/session-search-ipc";
import { getPins, savePinLayout, removePin, pinAssistantReply, onPinChange, checkPinItem } from "./services/pin-service";
import { networkService } from "./services/network-service";
import { migrationService, readIgnoreFileRaw, saveIgnoreFileRaw, DEFAULT_IGNORE_CONTENT } from "./services/migration-service";
import { listTodos, addTodo, updateTodo, toggleTodo, removeTodo } from "./services/todo-service";
import type { RemoteTerminalService } from "./services/remote-terminal-service";
import { mobileWebController, MOBILE_WEB_MIN_PORT, MOBILE_WEB_MAX_PORT } from "./services/mobile-web-service";
import { syncBridge } from "./services/bridge-channel";
import { testProvider } from "./services/provider-test";
import {
  getProviderAuthStatus,
  loginProvider,
  logoutProvider,
  respondAuthInput,
  cancelAuthLogin,
  openAuthUrl,
} from "./services/provider-auth";

interface Services {
  mainWindow: BrowserWindow;
  projectService: ProjectService;
  fileService: FileService;
  agentService: AgentService;
  store: Store;
  remoteTerminalService: RemoteTerminalService;
}

export function registerIpcHandlers({ mainWindow, projectService, fileService, agentService, store, remoteTerminalService }: Services): void {
  ipcMain.handle(workspaceConfirmationChannels.answer, answerWorkspaceConfirmation);
  registerChatAssetIpc(store);
  const accountUsage = getDesktopProviderUsage(store);
  const usageWindows = new Set<BrowserWindow>();
  const usageRefresh = createUsageRefresh(accountUsage.query, (id, result) => {
    for (const win of usageWindows) {
      if (win.isDestroyed() || win.webContents.isDestroyed()) continue;
      try { win.webContents.send("provider:usageChanged", id, result); } catch { /* renderer reloading */ }
    }
  });
  function syncUsageWindows(invalidate = false) {
    const providers = store.getSettings().apiProviders;
    const current = providers?.current ? providers.configs[providers.current] : undefined;
    const shown = [...usageWindows].some(win => !win.isDestroyed() && win.isVisible() && !win.isMinimized());
    usageRefresh.update(current && accountUsageLabels(current) ? current.id : undefined, shown, invalidate);
  }
  ipcMain.on("provider:watchUsage", event => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return;
    if (!usageWindows.has(win)) {
      usageWindows.add(win);
      const sync = () => syncUsageWindows();
      win.on("show", sync).on("hide", sync).on("minimize", sync).on("restore", sync).on("focus", sync);
      win.once("closed", () => { usageWindows.delete(win); sync(); });
    }
    syncUsageWindows();
  });
  const forgetAccountUsage = (providerId: string) => {
    accountUsage.forget(providerId);
    for (const config of Object.values(store.getSettings().apiProviders?.configs ?? {})) {
      if (config.presetId === providerId && config.id !== providerId) accountUsage.forget(config.id);
    }
  };
  ipcMain.handle("provider:usage", async (_e, input: unknown) => {
    const request = input as {providerId?: unknown; force?: unknown; cachedOnly?: unknown} | undefined;
    if (!request || typeof request.providerId !== "string") return {ok:false,reason:"unsupported"};
    if (request.force === true && request.cachedOnly !== true) return usageRefresh.refresh(request.providerId);
    return accountUsage.query(request.providerId, false, request.cachedOnly === true);
  });
  registerMemoryIpc(agentService.memory);
  const formAssist = new FormAssistService(async () => {
    const repository = await getNativeConfig(store);
    const runtime = await repository.getRuntime();
    return { runtime, model: repository.getDefaultModel() };
  });
  const formOwners = new Set<number>();
  const formRequest = z.object({ requestId: z.string().uuid(), kind: z.enum(FORM_ASSIST_KINDS), prompt: z.string().min(1) });
  ipcMain.handle("agent:form-assist", (event, payload) => {
    const request = formRequest.parse(payload);
    const sender = event.sender;
    if (sender.isDestroyed()) throw new Error("Form request owner is closed");
    if (!formOwners.has(sender.id)) {
      formOwners.add(sender.id);
      sender.once("destroyed", () => { formAssist.cancelOwner(sender.id); formOwners.delete(sender.id); });
    }
    return formAssist.run(sender.id, request);
  });
  ipcMain.handle("agent:cancel-form-assist", (event, payload) => {
    const { requestId } = z.object({ requestId: z.string().uuid() }).parse(payload);
    formAssist.cancel(event.sender.id, requestId);
  });
  app.once("before-quit", () => formAssist.dispose());
  const drafts = createComposerDraftStore(p.join(app.getPath("userData"), "composer-drafts"));
  const draftKey = z.string().regex(/^(?:mibo(?::[0-9a-f-]{36})?|mibo-topic:[0-9a-f-]{36}|workspace|(?:project|session):.+)$/u);
  ipcMain.handle("composer-draft:read", (_event, key: unknown) => drafts.read(draftKey.parse(key)));
  ipcMain.handle("composer-draft:save", (_event, payload: unknown) => {
    const { key, text } = z.object({ key: draftKey, text: z.string() }).parse(payload);
    drafts.save(key, text);
  });
  ipcMain.handle("composer-draft:move", (_event, payload: unknown) => {
    const { from, to } = z.object({ from: draftKey, to: draftKey }).parse(payload);
    return drafts.move(from, to);
  });
  ipcMain.handle("composer-draft:pasted-read", (_event, key: unknown) => drafts.readPasted(draftKey.parse(key)));
  ipcMain.handle("composer-draft:pasted-remove", (_event, payload: unknown) => {
    const { key, ids } = z.object({ key: draftKey, ids: z.array(z.uuid()) }).parse(payload);
    drafts.removePasted(key, ids,id=>pastedTextStore().discardDraft(id));
  });
  ipcMain.handle("composer-draft:pasted-publish", (_event, payload: unknown) => {
    const {key,ids}=z.object({key:draftKey,ids:z.array(z.uuid())}).parse(payload);
    const pastes=pastedTextStore();
    drafts.publishPasted(key,ids,id=>pastes.publishDraft(id),id=>pastes.hasPublished(id));
  });
  ipcMain.handle("composer-draft:pasted-recover", (_event, payload: unknown) => {
    const { key, original, pasted, start, end } = z.object({ key: draftKey, original: z.string(), pasted: z.string(), start: z.number().int().nonnegative(), end: z.number().int().nonnegative() }).parse(payload);
    drafts.recoverPasted(key, original, pasted, start, end);
  });
  const promptOptimizationRequest = z.object({
    requestId: z.string().uuid(),
    prompt: z.string().refine(value => value.trim().length > 0),
    model: z.string().min(1).optional(),
    thinkingLevel: z.enum(THINKING_ORDER),
  });
  const pendingOptimizations = new Map<string, AbortController>();
  ipcMain.handle("agent:optimize-prompt", async ({ sender }, payload: unknown) => {
    const request = promptOptimizationRequest.parse(payload);
    if (sender.isDestroyed()) return "";
    const key = `${sender.id}:${request.requestId}`;
    if (pendingOptimizations.has(key)) throw new Error("Prompt optimization already in progress.");
    const controller = new AbortController();
    const stop = () => controller.abort();
    pendingOptimizations.set(key, controller);
    sender.once("destroyed", stop);
    try {
      return await cancellable(agentService.optimizePrompt(request.prompt, request.model, request.thinkingLevel, controller.signal), controller.signal);
    } catch (error) {
      if (controller.signal.aborted) return "";
      throw error;
    } finally {
      sender.removeListener("destroyed", stop);
      pendingOptimizations.delete(key);
    }
  });
  ipcMain.handle("agent:cancel-prompt-optimization", ({ sender }, payload: unknown) => {
    const requestId = z.string().uuid().parse(payload);
    pendingOptimizations.get(`${sender.id}:${requestId}`)?.abort();
  });
  app.once("before-quit", () => {
    for (const controller of pendingOptimizations.values()) controller.abort();
  });
  /**
   * 沙盒预热和 shell 日志的已登记项目根解析：目标路径必须落在某个已登记项目根之内
   * （`~/.ssh/id_rsa`、`/etc/passwd`、`~/Documents/../.ssh/id_rsa` 均无项目根包含 → 拒绝）。
   * 返回包含目标的项目根（baseDir），找不到返回 null。
   */
  const projectRootContaining = (target: string | undefined): string | null => {
    const t = target || "";
    const abs = p.resolve(resolveHome(t));
    for (const proj of projectService.list()) {
      const base = p.resolve(resolveHome(proj.path));
      if (abs === base || abs.startsWith(base + p.sep)) return base;
    }
    return null;
  };

  const sandboxDraft = createWindowsDraftHandlers({
    projectRootContaining,
    deferProjectPrewarm: root => projectService.list().some(project => p.resolve(project.path) === root && project.creationKind === "blank"),
    defaultMode: () => store.getSettings().chatPermissionMode,
    sessionMode: sessionId => readCache(sessionId)?.permissionMode,
    hasSessionPrewarm: sessionId => agentService.hasSandboxPrewarm(sessionId),
  });
  ipcMain.handle("sandbox:prepare-draft", (event, input: unknown) => sandboxDraft.prepare(event.sender, input));
  ipcMain.handle("sandbox:cancel-draft", (event, input: unknown) => sandboxDraft.cancel(event.sender, input));

  // 沙盒「关闭运行」开关的读取器接线：用注入的读取函数而非缓存字段，设置一改即生效
  // （Linux 兜底通道，见 sandbox/manager.isSandboxBypassed 的政策说明）
  setSandboxDisabledProvider(() => Boolean(store.getSettings().sandboxDisabled));

  // 改名分流的活会话读取器接线：在内存里有 AgentSession 的会话走 SDK setSessionName（能拿事件），
  // 没打开的会话直写文件（见 session-service.renameSession）
  setLiveSessionLookup((sessionId) => agentService.findActiveChat(sessionId)?.session ?? null);

  // dialog:*
  /**
   * 目录选择器（「打开项目」浏览文件夹 / 新建项目选目录 / 设备传输与迁移选目录共用）：
   * 默认落在「项目目录」——设置项 defaultProjectDir，默认 ~/EasyMintProject。
   *
   * 平台差异（依据 Electron 官方 dialog 文档 + main 进程既有工具）：
   * - defaultPath 必须是**绝对路径**，`~` 不会被解析 → 走 resolveHome（os.homedir() + path.join；
   *   Windows 下 HOME 环境变量不可靠，且分隔符由 path.join 给成 `\`）
   * - defaultPath 指向不存在的目录时官方未定义兜底行为 → 先上溯到最近真实存在的目录；
   *   项目目录在用户还没建过项目时并不存在（首次创建项目时才 mkdir），不能直接传
   * - `createDirectory` 仅 macOS 生效（官方标注 macOS 专属）；Windows/Linux 的原生目录选择器
   *   本身就能新建文件夹，无需额外属性
   * - Linux 若走 portal 文件选择器且后端版本 < 4，defaultPath 不生效（官方明示限制）
   */
  ipcMain.handle("dialog:openDirectory", async (event) => {
    const result = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender) ?? mainWindow, {
      properties: ["openDirectory", "createDirectory"],
      title: t("dialogs.selectProjectDirectory"),
      defaultPath: nearestExistingDir(store.getSettings().defaultProjectDir),
    });
    return result.canceled ? null : result.filePaths[0] ?? null;
  });

  // win:* — Windows 自绘窗口按钮控制
  ipcMain.handle("win:minimize", (e) => { BrowserWindow.fromWebContents(e.sender)?.minimize(); });
  ipcMain.handle("win:maximize", (e) => {
    const w = BrowserWindow.fromWebContents(e.sender);
    if (!w) return;
    if (w.isMaximized()) w.unmaximize(); else w.maximize();
  });
  ipcMain.handle("win:close", (e) => { BrowserWindow.fromWebContents(e.sender)?.close(); });
  ipcMain.handle("win:isMaximized", (e) => BrowserWindow.fromWebContents(e.sender)?.isMaximized() ?? false);

  // project:*
  ipcMain.handle("project:list", () => projectService.list());
  ipcMain.handle("project:create", (_e, opts) => projectService.create(opts));
  ipcMain.handle("project:check-dir", (_e, { dir, name, projectName }: { dir: string; name: string; projectName?: string }) => projectService.checkTargetDir(dir, name, projectName));
  // 所有窗口当前打开的项目 id（hash 路由 #/project/{id}）——正被任何窗口打开的项目禁止删除
  ipcMain.handle("project:opened-in-windows", () => {
    return listOpenProjectIds();
  });
  ipcMain.handle("project:delete", async (_e, { id }) => {
    await projectService.delete(id);
  });
  ipcMain.handle("project:get", (_e, { id }) => projectService.get(id));
  ipcMain.handle("project:update", (_e, { id, patch }) => projectService.update(id, patch));
  ipcMain.handle("project:relocate", async (event, payload: unknown) => {
    const { id } = expectPayload(z.object({ id: nonEmptyString.max(256) }), payload);
    const project = projectService.get(id);
    if (!project || project.exists) throw new Error(t("messages.projectRelocationChanged"));
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window) throw new Error(t("messages.projectRelocationChanged"));
    const result = await dialog.showOpenDialog(window, {
      properties: ["openDirectory"],
      title: t("ui.ProjectPage.relocateProject"),
      defaultPath: nearestExistingDir(p.dirname(project.path)) ?? nearestExistingDir(store.getSettings().defaultProjectDir),
    });
    const directory = result.filePaths[0];
    if (result.canceled || !directory || window.isDestroyed()) return null;

    agentService.memory.frontActivity();
    try {
      return await projectService.relocate(id, project.path, directory, (oldPath, newPath) => {
        const matches = (candidate: string) => pathHitsAny(candidate, [oldPath, newPath], oldPath);
        if (isProjectOpenInAnotherWindow(id, window.id)) throw new Error(t("messages.projectRelocationOpenElsewhere"));
        if (agentService.hasProjectWork(matches)) {
          throw new Error(t("messages.projectRelocationBusy"));
        }
        agentService.memory.frontActivity();
      });
    } finally {
      agentService.memory.frontIdle();
    }
  });
  ipcMain.handle("project:import", async (_e, { dirPath }) => {
    const project=projectService.import_(dirPath);
    return project;
  });

  // project:rename-exec — 委托 projectService.rename() + 进度事件 + relaunch
  ipcMain.handle("project:rename-exec", async (event, { oldPath, newName }: { oldPath: string; newName: string }) => {
    const oldDir = p.resolve(oldPath);
    const project = openedProject(event);
    if (!project || p.relative(project.path,oldDir)) return {ok:false,error:"当前项目已变化，请重新打开后重试"};

    BrowserWindow.getAllWindows().forEach((win) => {
      if (!win.isDestroyed()) win.webContents.send("agent:rename-progress", { phase: "copying" });
    });

    const result = await projectService.rename(oldDir, newName);
    if (!result.ok) return result;

    BrowserWindow.getAllWindows().forEach((win) => {
      if (!win.isDestroyed()) win.webContents.send("agent:rename-progress", { phase: "finalizing" });
    });

    app.relaunch();
    app.quit();

    return { ok: true };
  });

  // Renderer file actions are scoped to the sending window, including queued saves.
  // 1.7：参数经 zod 运行时校验——畸形 payload（非字符串路径/缺字段）返回明确错误而非静默失败
  const directoryOwners = new WeakSet<Electron.WebContents>();
  const directoryCursor = z.string().uuid();
  const treeRequestSchema = z.object({
    dirPath: pathString,
    request: z.object({
      cursor: directoryCursor.optional(),
      revision: z.string().max(200).optional(),
      bookmark: z.object({
        revision: z.string().max(200),
        count: z.number().int().positive(),
        digest: z.string().regex(/^[a-f0-9]{64}$/),
      }).optional(),
    }).optional(),
  }).loose();
  ipcMain.handle("file:readTree", async (event, raw) => {
    const data = expectPayload(treeRequestSchema, raw);
    const contents = event.sender;
    const id = contents.id;
    if (!directoryOwners.has(contents)) {
      directoryOwners.add(contents);
      contents.once("destroyed", () => { void fileService.tree.releaseOwner(id); });
    }
    const scope = fileScope(event, data.dirPath);
    const page = await fileService.readTree(scope.root, data.dirPath, data.request, id);
    if (contents.isDestroyed() || !scope.valid()) {
      if (page.cursor) await fileService.tree.release(id, page.cursor);
      return { nodes: [] };
    }
    return page;
  });
  ipcMain.handle("file:releaseTreeCursor", (event, raw) => {
    const { cursor } = expectPayload(z.object({ cursor: directoryCursor }), raw);
    return fileService.tree.release(event.sender.id, cursor);
  });

  const projectFilePayload = z.object({ filePath: pathString }).loose();
  const openedProject = (event: Electron.IpcMainInvokeEvent) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed() || !event.senderFrame || event.senderFrame !== event.sender.mainFrame) return;
    const id = getWindowProjectId(win.id);
    return store.getProjects().find(project => project.id === id);
  };
  const openedProjectRoot = (event: Electron.IpcMainInvokeEvent) => openedProject(event)?.path ?? "";
  const workspaces = new ProjectWorkspaces(store.getDataDir(), () => store.getProjects());
  setWorkspaceLookup(cwd => workspaces.grants(cwd));
  const workspaceRequest = z.object({
    projectId: nonEmptyString,
    action: z.union([
      z.strictObject({ type: z.literal("list") }),
      z.strictObject({ type: z.literal("add") }),
      z.strictObject({ type: z.literal("remove"), id: z.string().uuid() }),
    ]),
  });
  ipcMain.handle("project:workspaces", async (event, raw): Promise<WorkspaceResult> => {
    const { projectId, action } = expectPayload(workspaceRequest, raw);
    const win = BrowserWindow.fromWebContents(event.sender);
    const project = store.getProjects().find(item => item.id === projectId);
    const valid = () => win && !win.isDestroyed() && getWindowProjectId(win.id) === projectId &&
      project?.path && openedProjectRoot(event) === project.path;
    if (!win || !project || !valid()) return { error: "workspace.failed" };
    try {
      const main = bindProjectDirectory(project.path);
      if (action.type === "add") {
        const picked = await dialog.showOpenDialog(win, { properties: ["openDirectory", "multiSelections"] });
        if (!valid()) return { error: "workspace.failed" };
        if (!picked.canceled && picked.filePaths.length) {
          if (!workspaces.change(project, main, { add: picked.filePaths })) return { error: "workspace.invalid" };
          broadcast("project:workspaces-changed", projectId);
        }
      } else if (action.type === "remove") {
        if (agentService.hasProjectWork(dir => {
          try { return bindProjectDirectory(dir).directoryId === main.directoryId; }
          catch { return !p.relative(project.path, dir); }
        }, false)) return { error: "workspace.busy" };
        workspaces.change(project, main, { remove: action.id });
        broadcast("project:workspaces-changed", projectId);
      }
      return { folders: workspaces.list(project) };
    } catch { return { error: "workspace.failed" }; }
  });
  const fileScope = (event: Electron.IpcMainInvokeEvent, target: string) => {
    const resolve = () => workspaces.fileScope(openedProject(event), target);
    const initial = resolve();
    const valid = () => {
      if (!initial || event.sender.isDestroyed()) return false;
      const current = resolve();
      return current?.projectId === initial.projectId && current.root === initial.root && current.grantId === initial.grantId;
    };
    return { root: initial?.root ?? "", valid, check() {
      if (!valid()) throw new Error("项目目录已变更或不可用，请重新打开项目后重试");
    } };
  };
  const changeSession = async (event: Electron.IpcMainInvokeEvent, project: string, sessionId: string) => {
    if (!project || openedProjectRoot(event) !== project || !isSafeSessionId(sessionId)) throw new Error("项目或会话已变化");
    const root = p.resolve(resolveHome(project));
    const info = (await listPiSessions(root, { sidebar: true, id: sessionId })).find(item => item.id === sessionId);
    if (!info || openedProjectRoot(event) !== project) throw new Error("找不到会话");
    const live = agentService.findActiveChat(sessionId);
    if (live?.session && p.resolve(live.projectPath) === root) return live.session.sessionManager;
    const Manager = await getSessionManagerClass();
    if (openedProjectRoot(event) !== project) throw new Error("项目已变化");
    return Manager.open(info.path, getPiSessionDir(root), root);
  };
  registerProjectPluginIpc(store,openedProjectRoot,async(event,project,sessionId)=>{
    const live=agentService.findActiveChat(sessionId);
    if(isSafeSessionId(sessionId)&&live?.session&&p.resolve(live.projectPath)===p.resolve(resolveHome(project)))return;
    await changeSession(event,project,sessionId);
  });
  ipcMain.handle("turn-file-changes:list", async (event, raw: unknown) => {
    const { project, sessionId } = expectPayload(z.object({ project: pathString, sessionId: nonEmptyString }), raw);
    return listTurnFileChanges(await changeSession(event, project, sessionId), p.resolve(resolveHome(project)));
  });
  ipcMain.handle("turn-file-changes:details", async (event, raw: unknown) => {
    const { project, sessionId, id } = expectPayload(z.object({ project: pathString, sessionId: nonEmptyString, id: z.string().uuid() }), raw);
    return getTurnFileChangeDetails(await changeSession(event, project, sessionId), id);
  });
  ipcMain.handle("turn-file-changes:apply", async (event, raw: unknown) => {
    const { project, sessionId, id, action } = expectPayload(z.object({
      project: pathString, sessionId: nonEmptyString, id: z.string().uuid(), action: z.enum(["undo", "redo"]),
    }), raw);
    const check = () => {
      if (openedProjectRoot(event) !== project) throw new Error("项目已变化，请稍后重试");
    };
    check();
    if (!isSafeSessionId(sessionId)) throw new Error("会话标识无效");
    await agentService.applyRecordedFileChanges(sessionId, project, id, action, check);
  });
  const inspectLocalFile = (root: string, filePath: string) =>
    inspectProjectFile(resolveHome(filePath), (candidate) => fileService.isPathSafe(candidate, root));
  function fileGuard<T, R>(schema: z.ZodType<T>, fn: (data: T, event: Electron.IpcMainInvokeEvent) => R) {
    return (event: Electron.IpcMainInvokeEvent, raw: unknown) => fn(expectPayload(schema, raw), event);
  }
  ipcMain.handle("file:inspectProjectFile", (event, raw) => {
    const { filePath } = expectPayload(projectFilePayload, raw);
    return inspectLocalFile(fileScope(event, filePath).root, filePath);
  });
  ipcMain.handle("file:openProjectMedia", async (event, raw) => {
    const { filePath } = expectPayload(projectFilePayload, raw);
    const { root, valid } = fileScope(event, filePath);
    const file = await inspectLocalFile(root, filePath);
    if (!file.ok) throw new Error(FILE_READ_HINTS[file.reason]);
    if (!["image", "audio", "video"].includes(file.kind)) throw new Error(FILE_READ_HINTS.unsupported);
    if (!valid()) throw new Error(FILE_READ_HINTS["outside-project"]);
    const error = await shell.openPath(file.path);
    if (error) throw new Error(error);
  });
  ipcMain.handle("file:openProjectPage", async (event, raw) => {
    const { filePath } = expectPayload(projectFilePayload, raw);
    const { root, valid } = fileScope(event, filePath);
    const file = await inspectLocalFile(root, filePath);
    if (!file.ok) throw new Error(FILE_READ_HINTS[file.reason]);
    if (file.kind !== "html" && file.kind !== "html-project") throw new Error(FILE_READ_HINTS.unsupported);
    if (!valid()) throw new Error(FILE_READ_HINTS["outside-project"]);
    await openBrowserAsset(event.sender, root, resolveHome(filePath), valid);
  });
  ipcMain.handle("file:readContent", fileGuard(z.object({ filePath: pathString, textOnly: z.boolean().optional() }).loose(), (data, event) => {
    const scope = fileScope(event, data.filePath);
    // 项目根可能为 null（路径不属于任何已登记项目）：不抛错也不返回空串，交给 FileService 出原因码，
    // 渲染层据此提示（原先把「越界」与「不存在」都压成 ""，界面是一片空白）
    return data.textOnly
      ? readProjectTextFile(resolveHome(data.filePath), (candidate) =>
          scope.valid() && fileService.isPathSafe(candidate, scope.root))
      : fileService.readContent(scope.root || null, data.filePath);
  }));
  ipcMain.handle("file:writeContent", fileGuard(z.object({ filePath: pathString, content: z.string(), expectedHash: z.string().regex(/^[a-f0-9]{64}$/) }).loose(), (data, event) => {
    const { root: baseDir, check } = fileScope(event, data.filePath);
    return fileService.writeContent(baseDir, data.filePath, data.content, data.expectedHash, check);
  }));
  ipcMain.handle("file:createFile", fileGuard(z.object({ filePath: pathString, content: z.string().optional() }).loose(), (data, event) => {
    const { root: baseDir, check } = fileScope(event, data.filePath);
    return fileService.createFile(baseDir, data.filePath, data.content ?? "", check);
  }));
  ipcMain.handle("file:createFolder", fileGuard(z.object({ dirPath: pathString }).loose(), (data, event) =>
    fileService.createFolder(fileScope(event, data.dirPath).root, data.dirPath)));

  // todos:* 用户待办（.easymint/todos.json——见 services/todo-service.ts）
  ipcMain.handle("todos:list", (_e, { projectPath }: { projectPath: string }) => listTodos(projectPath));
  ipcMain.handle("todos:add", (_e, { projectPath, title, note }: { projectPath: string; title: string; note?: string }) =>
    addTodo(projectPath, { title, note }));
  ipcMain.handle("todos:update", (_e, { projectPath, id, title, note }: { projectPath: string; id: number; title?: string; note?: string }) =>
    updateTodo(projectPath, { id, title, note }));
  ipcMain.handle("todos:toggle", (_e, { projectPath, id }: { projectPath: string; id: number }) => toggleTodo(projectPath, id));
  ipcMain.handle("todos:remove", (_e, { projectPath, id }: { projectPath: string; id: number }) => removeTodo(projectPath, id));

  // agent:*
  ipcMain.handle("agent:runWorker", (event, { projectPath, prompt }) => {
    bindPiExtensionWindow(projectPath, event.sender.id);
    return agentService.runWorker(projectPath, prompt, mainWindow);
  });
  ipcMain.handle("agent:abort", async (_e, { runId, clearQueue, rewind }) => {
    // 打断（chat 与 worker 统一处理）：abort 当前回合，保留会话/run 注册表。
    // clearQueue（停止按钮 / 重发前兜底）丢弃未投递的插话；rewind（仅停止按钮）在本轮
    // 无产出时把分支退回本轮起点，让该消息退出上下文；返回 rewound 供页面同步裁剪气泡
    return await agentService.abort(runId, { clearQueue: clearQueue === true, rewind: rewind === true });
  });
  // 按节点撤回（编辑消息/重新生成用）：不依赖运行中的回合，返回 {ok,promptEntryId?} | {ok:false,error}
  // ——非法目标/回合进行中/压缩中都是明确错误（error 文案可直接给用户看），且不改动会话状态
  // target="prompt"：把传入条目当「某条回答」，由主进程沿 parentId 定位所属提问并撤回它，
  // 返回 promptEntryId 供渲染层找到那条提问气泡复用重发
  ipcMain.handle("agent:rewindToNode", async (_e, { sessionId, entryId, target, projectPath }: { sessionId: string; entryId: string; target?: "entry" | "prompt"; projectPath?: string }) => {
    return await agentService.rewindToNode(sessionId, entryId, { target, projectPath });
  });
  // 单条消息移出/恢复模型上下文（轻档）：只摘掉这一条，不动分支、不影响它之后的对话
  // ——与 agent:rewindToNode 的级联撤回是轻/重两档。inContext=false 移出、true 用原内容恢复
  // （撤销），两者都返回 {ok} | {ok:false,error}，error 文案可直接给用户看且不改动会话状态
  ipcMain.handle("agent:setEntryInContext", async (_e, { sessionId, entryId, inContext, projectPath }: { sessionId: string; entryId: string; inContext: boolean; projectPath?: string }) => {
    return await agentService.setEntryInContext(sessionId, entryId, inContext === true, projectPath);
  });
  ipcMain.handle("agent:imageRetryCandidates", async (_e, { sessionId, failedEntryId, projectPath }: { sessionId: string; failedEntryId: string; projectPath?: string }) => {
    return await agentService.getImageRetryCandidates(sessionId, failedEntryId, projectPath);
  });
  ipcMain.handle("agent:contextImageStats", async (_e, { sessionId, projectPath }: { sessionId: string; projectPath?: string }) => {
    return await agentService.getContextImageStats(sessionId, projectPath);
  });
  ipcMain.handle("agent:removeContextImages", async (_e, { sessionId, selectedEntryIds, projectPath }: { sessionId: string; selectedEntryIds: string[]; projectPath?: string }) => {
    return await agentService.removeContextImages(sessionId, selectedEntryIds, projectPath);
  });
  ipcMain.handle("agent:prepareImageRetry", async (_e, { sessionId, failedEntryId, selectedEntryIds, omitCurrentImages, projectPath }: { sessionId: string; failedEntryId: string; selectedEntryIds: string[]; omitCurrentImages: boolean; projectPath?: string }) => {
    return await agentService.prepareImageRetry(sessionId, failedEntryId, selectedEntryIds, omitCurrentImages === true, projectPath);
  });
  ipcMain.handle("agent:chatStatus", (_e, { sessionId }) => {
    return agentService.getChatStatus(sessionId);
  });
  // 忙碌态兜底查询：渲染层 busy 由事件驱动，事件丢失时会卡在忙碌态——定时问主进程要真相源
  //（busy=本进程登记的占用态，唯一判据；sdkIdle 只用于日志排查，见 AgentService.getBusyState）
  ipcMain.handle("agent:busyState", (_e, { sessionId }) => {
    return agentService.getBusyState(sessionId);
  });
  ipcMain.handle("agent:getBufferedStream", (_e, { sessionId }) => {
    return agentService.getBufferedStream(sessionId);
  });
  ipcMain.handle("agent:getThinkingLevels", (_e, { sessionId }) => agentService.getThinkingInfo(sessionId));
  ipcMain.handle("sandbox:session-status", (_e, { sessionId }) => agentService.getSandboxPrewarm(sessionId));
  ipcMain.handle("agent:getModelThinkingSupport", async (_e, { modelId }) => await agentService.getModelThinkingSupport(modelId));
  // 按模型 id 查定义（窗口/输出等静态值，无需会话）：恒用全局当前供应商。
  // 用于聊天页打开即显示上下文窗口——窗口是模型属性，不该等会话/广播
  ipcMain.handle("agent:getModelInfo", async (_e, input: { modelId?: string }) => {
    const modelId = input?.modelId;
    if (!modelId) return null;
    const { getModelRuntime } = await import("./services/pi-init");
    const rt = await getModelRuntime(store);
    const p = store.getSettings().apiProviders;
    const activeId = p?.current;
    const cfg = activeId ? p?.configs?.[activeId] : undefined;
    const pid = cfg ? (cfg.presetId === "custom" ? (activeId ?? cfg.presetId) : cfg.presetId) : undefined;
    const model = pid ? rt.getModel(pid, modelId) : undefined;
    if (!model) return null;
    return { name: model.name, contextWindow: model.contextWindow, maxTokens: model.maxTokens };
  });
  ipcMain.handle("agent:setModel", (_e, { sessionId, model, thinkingLevel }) => {
    return agentService.setModel(sessionId, model, z.enum(THINKING_ORDER).optional().parse(thinkingLevel));
  });
  ipcMain.handle("agent:sendMessage", async (event, { projectPath, message, sessionId, permissionMode, model, isDesigner, images, thinkingLevel, systemPayload, tabId, collaborationModeIds, memoryMode, draftOutputMode }) => {
    bindPiExtensionWindow(projectPath, event.sender.id);
    try {
      const draftKey = typeof tabId === "string" && /^[A-Za-z0-9_-]{1,200}$/.test(tabId) ? windowsDraftKey(event.sender.id, tabId) : undefined;
      const result = await agentService.sendMessage(
        projectPath, message, sessionId ?? null, permissionMode, mainWindow, model, isDesigner, images, thinkingLevel, systemPayload, tabId,
        z.array(z.string()).optional().parse(collaborationModeIds), z.enum(["record", "use", "off"]).optional().parse(memoryMode),
        creationSessionReady(projectService, projectPath, sessionId, systemPayload), draftKey,
        data => { if (!event.sender.isDestroyed()) event.sender.send("agent:sandbox-preparation", data); },
        undefined, undefined, z.enum(OUTPUT_MODES).optional().parse(draftOutputMode),
      );
      const inputImages = inlineImages(images);
      const userEvent = {
        type: "user_message",
        sessionId: result.sessionId,
        chatId: result.chatId,
        text: message,
        timestamp: Date.now(),
        details: { sourceTabId: tabId, messageId: randomUUID() },
        ...(inputImages.length ? { imageCount: inputImages.length } : {}),
      };
      if (inputImages.length) broadcast("agent:stream", userEvent, { ...userEvent, images: inputImages });
      else broadcast("agent:stream", userEvent);
      return result;
    } catch (e) {
      console.error("[ipc] sendMessage 失败:", (e as Error).message);
      throw e;
    }
  });
  ipcMain.handle("agent:stop-delegation", (_e, { delegationId, taskIndex }) =>
    agentService.stopDelegationTask(delegationId, taskIndex),
  );
  ipcMain.handle("agent:delegations", (_e, { sessionId }: { sessionId: string }) =>
    agentService.getRunningDelegationsSnapshot(sessionId),
  );
  ipcMain.handle("agent:stop-shell", (_e, { shellId }) => {
    // 渲染层按钮点停止 → 用户 UI 路径:来源记 user,停止通知文案显示「已由用户中止」
    backgroundShellRegistry.stop(String(shellId ?? ""), "user");
  });
  // 运行态快照:渲染层挂载/刷新时主动拉取一次——广播只在状态变化时发，
  // 刷新后不重播（agent:delegation-count / agent:shell-count），不拉取会导致胶囊与状态栏空白
  ipcMain.handle("agent:running-state", () => ({
    delegations: getRunningSummary(),
    shells: backgroundShellRegistry.list().map((s) => ({
      id: s.id, command: s.command, startedAt: s.startedAt, status: s.status, logPath: s.logPath, sessionId: s.sessionId,
    })),
  }));
  ipcMain.handle("agent:steer", (_e, { sessionId, text, images, tabId }) => {
    void agentService.steer(sessionId, text, images).then(() => {
      const inputImages = inlineImages(images);
      const userEvent = {
        type: "user_message",
        sessionId,
        text,
        timestamp: Date.now(),
        details: { sourceTabId: tabId, messageId: randomUUID() },
        ...(inputImages.length ? { imageCount: inputImages.length } : {}),
      };
      if (inputImages.length) broadcast("agent:stream", userEvent, { ...userEvent, images: inputImages });
      else broadcast("agent:stream", userEvent);
    }).catch((err: unknown) => {
      const raw = err instanceof Error ? err.message : String(err);
      console.error(`[ipc] agent:steer 失败 sessionId=${sessionId}:`, raw);
      // 插话投递失败 → 广播 error 让对应会话清 busy 并提示重试,避免前端无响应悬挂
      broadcast("agent:stream", { type: "error", sessionId, message: "插话发送失败，请重试", canRetry: true });
    });
  });
  ipcMain.handle("agent:followUp", (_e, { sessionId, text }) => {
    return agentService.enqueueChatMessage(sessionId, { text, prompt: text, attaches: [] });
  });
  const queuedDraft = z.object({
    text: z.string(),
    prompt: z.string(),
    attaches: z.array(z.object({ name: z.string(), path: z.string(), dataUrl: z.string().optional(), kind: z.enum(["image", "doc"]) })),
    images: z.array(z.object({ type: z.literal("image"), data: z.string(), mimeType: z.string() })).optional(),
    assetContext: z.string().optional(),
    reference: z.custom<ChatQueueReference>(value => !!value && typeof value === "object"
      && "name" in value && typeof value.name === "string"
      && "target" in value && !!value.target && typeof value.target === "object").optional(),
  });
  ipcMain.handle("agent:queue-message", (_event, payload: unknown) => {
    const { sessionId, draft, nativeFollowUp } = z.object({ sessionId: z.string(), draft: queuedDraft, nativeFollowUp: z.boolean().optional() }).parse(payload);
    return nativeFollowUp ? agentService.enqueueNativeFollowUp(sessionId, draft) : agentService.enqueueChatMessage(sessionId, draft);
  });
  ipcMain.handle("agent:read-chat-queue", (_event, sessionId: unknown) => agentService.getChatQueue(z.string().parse(sessionId)));
  ipcMain.handle("agent:chat-queue-action", (_event, payload: unknown) => {
    const { sessionId, id, action } = z.object({ sessionId: z.string(), id: z.uuid(), action: z.enum(["guide", "edit", "delete"]) }).parse(payload);
    return agentService.actOnQueuedMessage(sessionId, id, action);
  });
  ipcMain.handle("agent:compact", async (_e, { sessionId, instructions }) => {
    await agentService.compact(sessionId, instructions);
  });
  // 按需激活会话（重启后未发过消息的会话不在主进程活跃列表，压缩前需先恢复）
  ipcMain.handle("agent:activate", async (event, { sessionId, projectPath }) => {
    bindPiExtensionWindow(projectPath, event.sender.id);
    return agentService.activateSession(sessionId, projectPath);
  });
  ipcMain.handle("agent:setThinkingLevel", (_e, { sessionId, level }) => {
    agentService.setThinkingLevel(sessionId, level);
  });
  ipcMain.handle("agent:cycleModel", async (_e, { sessionId, direction }) => {
    await agentService.cycleModel(sessionId, direction);
  });
  ipcMain.handle("agent:setActiveTools", (_e, { sessionId, toolNames }) => {
    agentService.setActiveTools(sessionId, toolNames);
  });
  ipcMain.handle("agent:ask-response", (_e, { requestId, answers }) => {
    // ask_user 的回答：answers 为 null/空 = 用户取消（ask-closed 由 respondAsk 广播）
    return respondAsk(requestId, answers);
  });
  ipcMain.handle("agent:getPiProviders", async () => {
    const { getPiProviders } = await import("./services/pi-init");
    return await getPiProviders(store);
  });
  ipcMain.handle("agent:getPiModels", async (_e, { providerName }) => {
    const { getPiModels } = await import("./services/pi-init");
    return getPiModels(providerName, store);
  });
  ipcMain.handle("agent:getPiProviderInfo", async (_e, { providerName }) => {
    const { getPiProviderInfo } = await import("./services/pi-init");
    return getPiProviderInfo(providerName, store);
  });
  ipcMain.handle("agent:sessionStats", async (_e, { sessionId, projectPath }) => {
    return agentService.getSessionStats(sessionId, projectPath);
  });
  ipcMain.handle("agent:killChat", (_e, { chatId }) => agentService.killChat(chatId));
  // 关闭 tab 回收:保留 2 分钟后 kill(重开时 cancel)
  ipcMain.handle("agent:reclaim-chat", (_e, { sessionId }) => {
    agentService.reclaimChat(sessionId);
  });
  ipcMain.handle("agent:cancel-reclaim", (_e, { sessionId }) => {
    agentService.cancelReclaim(sessionId);
  });
  ipcMain.handle("agent:kill-session", (_e, { sessionId }) => {
    return agentService.killSession(sessionId);
  });

  ipcMain.handle("conversation:config", () => getConversationConfig());
  ipcMain.handle("conversation:modes", (_e, { sessionId, legacyDesigner, created }) => {
    const saved = readCache(sessionId)?.collaborationModeIds;
    if (saved !== undefined) {
      if((created||!sessionId.startsWith("__new_"))&&!readCache(sessionId)?.collaborationModesLocked)writeCache(sessionId,{collaborationModesLocked:true});
      return saved;
    }
    const draft=!created&&sessionId.startsWith("__new_");
    const modes=legacyDesigner || getDesignSessionIds().includes(sessionId) ? [UI_DESIGN_MODE_ID]
      : draft ? getConversationConfig().modes.filter(mode => mode.defaultEnabled).map(mode => mode.id) : [];
    if(!draft)writeCache(sessionId,{collaborationModeIds:modes,collaborationModesLocked:true});
    return modes;
  });
  const conversationChanged = (config: ReturnType<typeof getConversationConfig>) => {
    broadcast("conversation:changed", config);
    return config;
  };
  ipcMain.handle("conversation:save-main", (_e, { input, revision }) => conversationChanged(saveMainChat(input, revision)));
  ipcMain.handle("conversation:restore-main", (_e, { revision } = {}) => conversationChanged(restoreMainChat(revision)));
  ipcMain.handle("conversation:save-mode", (_e, { input }) => conversationChanged(saveCollaborationMode(input)));
  ipcMain.handle("conversation:delete-mode", (_e, { id, revision }) => conversationChanged(deleteCollaborationMode(id, revision)));
  ipcMain.handle("conversation:restore-mode", (_e, { id, revision }) => conversationChanged(restoreCollaborationMode(id, revision)));

  // skill:*
  ipcMain.handle("pi-extension:list", guard(z.object({ projectPath: pathString.optional() }).loose(), ({ projectPath }) => discoverAvailableExtensions({ projectPath })));
  ipcMain.handle("pi-extension:approve", async (event, input: unknown) => {
    const { id, fingerprint, enabled, projectPath } = expectPayload(
      z.object({ id: nonEmptyString, fingerprint: nonEmptyString, enabled: z.boolean(), projectPath: pathString.optional() }).loose(), input,
    );
    const items = await discoverAvailableExtensions({ projectPath });
    const item = items.find((candidate) => candidate.id === id && candidate.fingerprint === fingerprint);
    if (!item || !item.enabledInPi || !item.fingerprint) throw new Error("扩展已变更，请刷新列表后重试");
    if (enabled) {
      const owner = BrowserWindow.fromWebContents(event.sender) ?? mainWindow;
      if (!isMiBoWorkspace(event.sender) || !event.senderFrame || event.senderFrame !== event.sender.mainFrame || owner.webContents !== event.sender) return items;
      const accepted = await confirmInWorkspace(owner, {
        title: t("dialogs.enableExtension"),
        message: t("dialogs.enableExtensionMessage", { name: item.name }) + "\n" + t("dialogs.enableExtensionDetail", { path: item.path }),
        confirmText: t("dialogs.enableExtensionButton"), cancelText: t("common.cancel"), permissionConfirm: true,
      });
      if (!accepted) return items;
    }
    await setPiExtensionApproved(id, fingerprint, enabled, { projectPath });
    return discoverAvailableExtensions({ projectPath });
  });
  ipcMain.handle("pi-extension:prompt-answer", (event, input: unknown) => {
    const { id, value } = expectPayload(z.object({ id: z.string().uuid(), value: z.union([z.string(), z.boolean()]).optional() }).loose(), input);
    answerPiExtensionPrompt(event.sender.id, id, value);
  });
  ipcMain.handle("pi-extension:reveal", guard(z.object({ id: nonEmptyString, projectPath: pathString.optional() }).loose(), async ({ id, projectPath }) => {
    const item = (await discoverAvailableExtensions({ projectPath })).find((candidate) => candidate.id === id);
    if (!item || !fs.existsSync(item.path)) throw new Error("扩展文件不存在");
    shell.showItemInFolder(item.path);
  }));
  onSkillCatalogChange(project => agentService.scheduleToolRebuild(project));
  ipcMain.handle("skill:list", (_e, { projectPath }: { projectPath?: string }) => scanSkills(projectPath));
  ipcMain.handle("skill:get", (_e, { skillPath }: { skillPath: string }) => readSkill(skillPath));
  ipcMain.handle("skill:toggle", (_e, raw) => {
    const {name, enabled, skillPath, projectPath} = expectPayload(z.object({
      name: nonEmptyString, enabled: z.boolean(), skillPath: pathString.optional(), projectPath: z.string().optional(),
    }), raw);
    toggleSkill(name, enabled, skillPath, projectPath);
  });
  ipcMain.handle("skill:restoreDefaults", () => {
    restoreSkillDefaults();
  });
  ipcMain.handle("skill:createManaged", (_e, { name, description, body, projectPath }: { name: string; description: string; body: string; projectPath?: string }) =>
    writeManagedSkill({ action: "create", name, description, body }, projectPath));
  ipcMain.handle("skill:updateManaged", (_e, { name, description, body }: { name: string; description?: string; body?: string }) =>
    writeManagedSkill({ action: "update", name, description, body }));
  ipcMain.handle("skill:deleteManaged", (_e, { name }: { name: string }) =>
    writeManagedSkill({ action: "delete", name }));
  ipcMain.handle("skill:delete", (_e, { skillPath, projectPath }: { skillPath: string; projectPath?: string }) =>
    deleteSkill(skillPath, projectPath));
  ipcMain.handle("skill:getStats", () => getSkillStats());
  ipcMain.handle("skill:import", (_e, { source, name, overwrite }: { source: string; name?: string; overwrite?: boolean }) =>
    /^https:\/\//i.test(source.trim())
      ? importSkillFromUrl(source, { name, overwrite })
      : importSkillFromDir(source, { name, overwrite }));

  // mcp:*
  ipcMain.handle("mcp:list", (_e, { projectPath } = {} as { projectPath?: string }) => scanMcpServers(projectPath));
  ipcMain.handle("mcp:toggle", (_e, { name, enabled }: { name: string; enabled: boolean }) => {
    toggleMcpServer(name, enabled);
    reloadMcpTools(); // 关闭旧连接，按当前配置快照重建 Pi MCP
  });
  ipcMain.handle("mcp:requiredKeys", () => getMcpRequiredKeys());
  // 配置写入完成后由 Pi 控制接口重建连接；状态查询自身不发起连接。
  ipcMain.handle("mcp:save", (_e, { name, cfg, scope, projectPath }: { name: string; cfg: McpServerConfig; scope?: McpScope; projectPath?: string }) => {
    const r = saveMcpServer(name, cfg, { scope, projectPath });
    if (r.ok) {
      reloadMcpTools();
    }
    return r;
  });
  ipcMain.handle("mcp:delete", (_e, { name, scope, projectPath }: { name: string; scope?: McpScope; projectPath?: string }) => {
    const r = deleteMcpServer(name, { scope, projectPath });
    if (r.ok) {
      reloadMcpTools();
    }
    return r;
  });
  ipcMain.handle("mcp:get", (_e, { name, scope, projectPath }: { name: string; scope?: McpScope; projectPath?: string }) => getMcpServerConfig(name, { scope, projectPath }));
  ipcMain.handle("mcp:configPath", () => getMcpConfigPath());
  ipcMain.handle("mcp:status", (_e, { projectPath }: { projectPath?: string }) => {
    return getMcpStatus(projectPath);
  });
  ipcMain.handle("mcp:test", (_e, { cfg, projectPath }: { cfg: McpServerConfig; projectPath?: string }) => testMcpServer(cfg, projectPath));
  ipcMain.handle("mcp:login", (event, { name, projectPath }: { name: string; projectPath?: string }) => {
    if (projectPath) bindPiExtensionWindow(projectPath, event.sender.id);
    return loginMcpServer(name, projectPath);
  });
  ipcMain.handle("mcp:logout", (_e, { name, projectPath }: { name: string; projectPath?: string }) => logoutMcpServer(name, projectPath));
  ipcMain.handle("mcp:retry", (_e, { name, projectPath }: { name: string; projectPath?: string }) => retryMcpServer(name, projectPath));
  ipcMain.handle("mcp:importText", (_e, { text }: { text: string }) => {
    const parsed = parseMcpConfig(text);
    if (!parsed.ok) return { ok: false, error: parsed.error };
    const results: string[] = [];
    for (const [name, cfg] of Object.entries(parsed.parsed.servers)) {
      const r = saveMcpServer(name, cfg);
      results.push(r.ok ? `✅ ${name}（${cfg.type}）已添加` : `❌ ${name}：${r.error}`);
    }
    reloadMcpTools();
    return { ok: results.some((r) => r.startsWith("✅")), message: results.join("\n"), notes: parsed.parsed.notes };
  });
  ipcMain.handle("mcp:approve", (_e, { name, projectPath }: { name: string; projectPath: string }) => {
    approveMcpServer(projectPath, name);
    reloadMcpTools();
  });

  // upload:*
  ipcMain.handle("upload:stats", guard(z.object({ sortBy: z.enum(["time", "size"]).optional() }).loose(), (data) => getUploadStats(data.sortBy)));
  // cleanFiles 内部还有 basename/目录包含双重校验（1.2）——这里先拦非数组/非字符串载荷
  ipcMain.handle("upload:clean", guard(z.object({ filenames: z.array(z.string().min(1)) }).loose(), (data) => cleanFiles(data.filenames)));
  ipcMain.handle("upload:cleanAll", () => cleanAll());
  ipcMain.handle("upload:openDir", () => {
    const dir = p.join(emHome(), "uploads");
    shell.openPath(dir);
  });

  // conversation:* — backed by SDK session APIs

  ipcMain.handle("conv:search", createSessionSearchHandler(store, id => agentService.isSessionRunning(id)));
  ipcMain.handle("conv:list", (_e, { projectPath }) => listSessions(projectPath));
  ipcMain.handle("conv:listDesign", (_e, { projectPath }) => listDesignSessions(projectPath));
  ipcMain.handle("conv:get", (_e, { id, projectPath }) => getSessionInfo(id, projectPath));
  ipcMain.handle("conv:design-sessions", () => getDesignSessionIds());
  ipcMain.handle("conv:messages", (_e, { id, projectPath }) => getSessionMessages(id, projectPath));
  // Resolve opaque IDs only within the invoking project window.
  const subagentId = z.string().refine(isSafeSessionId);
  const subagentParent = z.object({ sessionId: subagentId });
  const subagentTarget = subagentParent.extend({ id: subagentId });
  const subagentProject = (event: Electron.IpcMainInvokeEvent) => {
    const project = openedProjectRoot(event);
    if (!project) throw new Error("当前项目不可用。");
    return { cwd: p.resolve(resolveHome(project)), check: () => {
      if (openedProjectRoot(event) !== project) throw new Error("项目已变化。");
    } };
  };
  ipcMain.handle("task:list-subagents", async (event, raw) => {
    const { sessionId } = expectPayload(subagentParent, raw);
    const { cwd, check } = subagentProject(event);
    return (await parentSubagents(cwd, sessionId, check)).list();
  });
  ipcMain.handle("task:get-subagent-history", async (event, raw) => {
    const { sessionId, id } = expectPayload(subagentTarget, raw);
    const { cwd, check } = subagentProject(event);
    return (await parentSubagents(cwd, sessionId, check)).history(id);
  });
  ipcMain.handle("task:follow-up-subagent", (event, raw) => {
    const { sessionId, id, text, files, delivery } = expectPayload(subagentTarget.extend({ text: z.string(), files: subagentUploads.optional(), delivery: z.enum(["steer", "followUp"]).optional() }), raw);
    const { cwd, check } = subagentProject(event);
    const frame = event.senderFrame;
    const win = BrowserWindow.fromWebContents(event.sender);
    const projectId = win && getWindowProjectId(win.id);
    return agentService.followUpSubagent(cwd, sessionId, id, text, check, ev => {
      // The execution boundary checks the path. Streaming only needs the live frame and project binding.
      if (!frame || !win || win.isDestroyed() || event.sender.isDestroyed() || frame !== event.sender.mainFrame
          || !projectId || getWindowProjectId(win.id) !== projectId) return;
      frame.send("agent:subagent-stream", { parentId: sessionId, recordId: id, delegationId: "", index: 0, sessionFile: "", ev });
    }, files, delivery);
  });
  ipcMain.handle("task:stop-subagent-follow-up", (event, raw) => {
    const { sessionId, id } = expectPayload(subagentTarget, raw);
    agentService.stopSubagentFollowUp(subagentProject(event).cwd, sessionId, id);
  });
  ipcMain.handle("task:get-subagent-messages", async (event, raw) => {
    const { sessionFile } = expectPayload(z.object({ sessionFile: pathString }), raw);
    const project = openedProjectRoot(event);
    if (!project) throw new Error("Subagent project unavailable");
    const messages = await getSubagentMessages(sessionFile, p.resolve(resolveHome(project)));
    if (openedProjectRoot(event) !== project) throw new Error("Subagent project changed");
    return messages;
  });

  // shell:read-log — 读取后台命令输出日志(尾部 100KB 截断,弹层展示最近输出)。
  // 日志在 <项目>/.easymint/shell-logs/ 内——路径须在项目根内(防任意文件读取)。空串/缺省按无内容处理
  // 尾部读取实现与远程命令 shell.readLog 共用（services/shell-log.ts），只有路径校验这一层不同：
  //   这里路径来自渲染层→需项目根包含校验；手机那边只传 shellId，路径由 registry 给，天然受控。
  ipcMain.handle("shell:read-log", guard(z.object({ logPath: z.string().max(4096) }).loose(), ({ logPath }) => {
    if (!logPath || !fs.existsSync(logPath) || !projectRootContaining(logPath)) return { content: "", truncated: false };
    return readShellLogTail(logPath);
  }));
  // shell:reveal-in-folder — 在文件夹中显示日志文件(不打开文件);路径须在项目根内
  ipcMain.handle("shell:reveal-in-folder", guard(z.object({ logPath: z.string().max(4096) }).loose(), ({ logPath }) => {
    if (!logPath || !fs.existsSync(logPath) || !projectRootContaining(logPath)) return;
    shell.showItemInFolder(logPath);
  }));
  ipcMain.handle("conv:rename", (_e, { id, title, projectPath }) => {
    agentService.onSessionRenamed(id);
    return renameSession(id, title, projectPath);
  });
  ipcMain.handle("conv:delete", async (_e, { id, projectPath }) => {
    // Step 1: gracefully interrupt and kill the chat
    const chat = agentService.findActiveChat(id);
    if (chat) await agentService.killChat(chat.chatId);
    // Step 2: brief delay for OS to reap the CLI subprocess, then
    //   delete the session file. Without the delay the SDK may
    //   recreate an empty file from a still-alive file descriptor.
    await new Promise((r) => setTimeout(r, 150));
    return deleteSession(id, projectPath, (root, sid) => forgetProjectChat(store, root, sid));
  });
  ipcMain.handle("conv:togglePin", (_e, { id }) => togglePin(id));
  ipcMain.handle("conv:archiveSession", (_e, { sessionId }) => { archiveSession(sessionId); });
  ipcMain.handle("conv:unarchiveSession", (_e, { sessionId }) => { unarchiveSession(sessionId); });
  onPinChange(sid => broadcast("pin:changed", sid));
  ipcMain.handle("pin:remove", (_e,{sessionId,pinId})=>removePin(sessionId,pinId));
  ipcMain.handle("pin:reply", async (_e,{projectPath,sessionId,entryId,excerpt,visibleText})=>{
    const raw=await getAssistantPinText(sessionId,projectPath,entryId);
    const visible=typeof visibleText==="string" && raw.includes(visibleText.trim()) ? visibleText.trim() : raw;
    return pinAssistantReply(sessionId,entryId,visible,excerpt);
  });
  ipcMain.handle("pin:check", (_e, {sessionId,pinId,itemId,checked})=>checkPinItem(sessionId,pinId,itemId,checked));
  ipcMain.handle("pin:get", (_e, { sessionId }) => getPins(sessionId));
  ipcMain.handle("pin:set", (_e, { sessionId, pins }) => { savePinLayout(sessionId, pins); });
  ipcMain.handle("session-cache:read", (_e, { sessionId }) => readCache(sessionId));
  ipcMain.handle("session-cache:write", async (_e, { sessionId, data }) => {
    // 权限模式变更走会话创建互斥锁（session-permission-gate）：与 sendMessage 的「创建+登记」
    // 串行化——创建期间到达的切档提交排队到会话登记之后，schedulePermissionToolRebuild
    // 不再因「会话尚未登记」落空；reload 内已开始的扩展加载按提交前的模式完成，随后关闭。
    if (data && typeof data === "object" && !Array.isArray(data) && (data as { permissionMode?: unknown }).permissionMode !== undefined) {
      await applySessionPermissionTransition(sessionId, data, agentService, mode => {
        broadcast("agent:permission-mode-changed", { sessionId, mode });
      });
      return;
    }
    writeClientCache(sessionId, data);
  });
  ipcMain.handle("session-cache:delete", (_e, { sessionId }) => { deleteCache(sessionId); });

  ipcMain.handle("git:detect", () => detectGit());
  ipcMain.handle("node:detect", () => detectNode());

  // env:* — 环境自检与依赖安装（引导流程 / 启动自检共用同一引擎）
  // 不走权限系统：这些是**产品自身的前置依赖**，不是 AI 提出的操作；命令由 provisioning/plan 白名单生成，
  // 提权交给系统弹窗（Linux pkexec → polkit / Windows UAC）。
  const environment = createEnvironmentController({
    probe: probeEnvironment,
    resetBeforeCheck: async () => {
      if (process.platform === "win32") resetWindowsRuntimeProbe();
      await resetSandboxState();
    },
    settleRepair: async result => {
      // Retain the verified portable runtime cache on success.
      if (!result.ok && process.platform === "win32") resetWindowsRuntimeProbe();
      if (result.ok || process.platform === "win32") await resetSandboxState();
    },
    publish: snapshot => broadcast("env:changed", snapshot),
  });
  ipcMain.handle("env:state", () => environment.state());
  ipcMain.handle("env:probe", () => environment.probe());
  ipcMain.handle("env:retest", () => environment.probe(true));
  ipcMain.handle("env:install", (_event, payload: unknown) => {
    const { ids } = expectPayload(z.object({ ids: z.array(z.string()).min(1).max(3) }), payload);
    if (process.platform === "win32" && !WINDOWS_SANDBOX_ENABLED && ids.includes("winSandbox")) {
      throw new Error("Windows MXC 隔离随 EasyMint 提供，由 Windows 系统能力决定是否可用。");
    }
    return environment.repair(ids, !ids.includes("winSandbox"), (progress, signal) =>
      installDependencies(ids, progress, {}, signal));
  });
  ipcMain.handle("env:fixUserns", () => environment.repair(["userns"], true, (progress, signal) =>
    fixUserns(progress, {}, signal)));
  ipcMain.handle("env:cancel", () => environment.cancel());

  // Windows verifies isolation by launching a real command when Environment is opened.
  if (process.platform !== "win32" || WINDOWS_SANDBOX_ENABLED) setTimeout(() => { void environment.probe(); }, 1500);

  const piImports = new Map<string, AbortController>();
  ipcMain.on("settings:cancelPiImport", (event, id: unknown) => {
    if (typeof id === "string") piImports.get(event.sender.id + ":" + id)?.abort();
  });
  ipcMain.handle("settings:piImport", async (event, input: unknown) => {
    const data = expectPayload(z.strictObject({
      sourceDir:z.string().min(1).optional(),sessionDir:z.string().min(1).optional(),
      apply:z.boolean().optional(),probe:z.boolean().optional(),revision:z.string().optional(),
      requestId:z.uuid().optional(),paths:z.record(z.string(),z.string().min(1)).optional(),
      models:z.record(z.string(),z.array(z.string())).optional(),
      decisions:z.record(z.string(),z.enum(["import","copy","skip","replace"])).optional()
    }),input);
    if (data.apply && (!data.revision || data.probe)) throw Error("请先预览并确认导入内容。");
    const {sourceDir,sessionDir,decisions,paths,models,requestId}=data;
    const owner=String(event.sender.id);
    const key=owner+":"+requestId;
    const controller=new AbortController();
    if(requestId && piImports.has(key))throw Error("该导入请求正在执行");
    if(requestId)piImports.set(key,controller);
    const stop=()=>controller.abort();
    event.sender.once("destroyed",stop);
    try {
      const config=await getNativeConfig(store);
      const result=await config.importPi(sourceDir??p.join(os.homedir(),".pi","agent"),!!data.apply,!!data.probe,
        {sessionDir,decisions,paths,models},data.revision,{owner,signal:controller.signal,
          progress:(phase,processed,total)=>{
            if(requestId&&!event.sender.isDestroyed())event.sender.send("settings:piImportProgress",{requestId,phase,processed,total});
          }});
      if(data.apply && (result.mcpServers || result.entries?.some(row=>row.label==="mcp.autoEnableCodemode"&&row.action!=="skip")))reloadMcpTools();
      if(data.apply){
        broadcast("settings:nativeReady",true);
        if(result.entries?.some(e=>e.group==="skill"&&e.action==="import"))agentService.scheduleToolRebuild();
        if(result.entries?.some(e=>e.group==="prompt"&&e.action!=="skip"))conversationChanged(getConversationConfig());
      }
      return result;
    } finally {
      event.sender.removeListener("destroyed",stop);
      if(requestId)piImports.delete(key);
    }
  });
  ipcMain.handle("settings:getUiLanguage", () => getUiLanguageState(store));

  // settings:*
  ipcMain.handle("agent:nativeAiModels", async () => {
    const runtime = await (await getNativeConfig(store)).getRuntime();
    const available = (provider: string) => runtime.hasConfiguredAuth(provider);
    const raster = (model: {id:string}) => !model.id.endsWith("-vector");
    // `custom` 让界面把内部端点显示成「自定义」而不是内部 provider id（`em-image-xxx`）。
    const entry = (model: { provider: string; id: string; name: string }) =>
      ({ provider: model.provider, model: model.id, name: model.name, custom: model.provider.startsWith(CUSTOM_IMAGE_PREFIX) });
    return {
      chat: runtime.getModels().filter(model => model.api !== "pi-virtual" && available(model.provider)).map(entry),
      relay: runtime.getModelsOfType("image", "openrouter").filter(raster).map(entry),
      image: (await runtime.getAvailableOfType("image")).filter(raster).map(entry),
    };
  });
  ipcMain.handle("settings:get", async () => {
    // 只等「配置就绪」（读文件 + 一次性迁移），**不等模型运行时**：后者要加载整个 Pi SDK，
    // Windows 冷启动实测 7~10 秒，曾把首屏设置读取整条卡在这里。运行时未就绪时
    // NativeConfig.view() 按文件降级，运行时建好后由 settings:nativeReady 广播让界面重取。
    await getNativeConfig(store);
    return store.getSettings();
  });
  // 原生设置（供应商/模型/思考等级）首次投影完整后广播一次：首屏那次 settings:get 用的是
  // 按文件降级的视图（运行时还没建），这里让渲染层重取一次，把降级结果换成完整结果。
  setNativeRuntimeReadyNotifier(() => broadcast("settings:nativeReady", true));
  ipcMain.handle("settings:set", async (_e, { key, value }) => {
    if (key === "uiLanguage") {
      if (!isUiLanguage(value)) throw new Error("Invalid UI language");
      const state = await saveUiLanguage(store, value);
      broadcast("settings:uiLanguageChanged", state);
      return state;
    }
    if (key === "showProjectChatIdentity") {
      store.saveSettings({ ...store.getSettings(), showProjectChatIdentity: z.boolean().parse(value) });
      broadcast("settings:nativeReady", true);
      return;
    }
    const config = await getNativeConfig(store);
    if (key === "nativeAi") {
      const wasEnabled=imageToolsAvailable(store.getSettings().nativeAi);
      await config.setNativeAi(value, () => {
        if (agentService.hasActiveAutomaticRun()) throw new Error("Wait until the automatic-model run finishes before changing routing");
      });
      if(wasEnabled!==imageToolsAvailable(store.getSettings().nativeAi)) agentService.scheduleToolRebuild();
    }
    else if (key === "apiProviders") {
      const previous = store.getSettings().apiProviders?.current;
      await config.saveProviders(value, value?.explicitActivation === true);
      const providers = store.getSettings().apiProviders;
      if (previous !== providers?.current) {
        const model = providers?.current ? providers.configs[providers.current]?.model : undefined;
        broadcast("agent:provider-changed", { model: model ?? "" });
      }
    }
    else if (key === "chatThinkingLevel") await config.setThinkingLevel(value);
    else if (key === "model") await config.setDefaultModel(z.string().min(1).parse(value));
    else if (key === "miboComposerGlow") {
      store.saveSettings({...store.getSettings(),miboComposerGlow:readMiBoComposerGlow(value)});
    }
    else if (key === "closeToTrayNoticeDismissed") saveCloseToTrayNoticeDismissed(store, z.boolean().parse(value));
    else if (key === "mobileConnectionGuideDismissed") {
      const settings = store.getSettings();
      settings.mobileConnectionGuideDismissed = z.boolean().parse(value);
      store.saveSettings(settings);
    }
    else {
      const settings = store.getSettings();
      (settings as unknown as Record<string, unknown>)[key] = value;
      store.saveSettings(settings);
    }
    if (key === "importExternalSkills" || key === "manageSkillEnabled") agentService.scheduleToolRebuild();
    if (key === "apiProviders" || key === "nativeAi" || key === "model") broadcast("settings:nativeReady", true);
    // 原生配置已完成保存和重载，更新已开会话所引用的模型参数。
    if (key === "apiProviders" || key === "nativeAi" || key === "model") agentService.memory.frontActivity();
    if (key === "apiProviders" || key === "nativeAi") {
      syncUsageWindows();
      // 已开会话的模型对象在创建时绑定,配置改动默认不生效 → 重建(输出中的会话跳过)
      try {
        await agentService.refreshActiveSessionsModel();
      } catch (e) {
        console.warn("[settings] 重建活跃会话模型失败:", (e as Error).message);
      }
    }
  });
  // 供应商「测试接口」:只做连通(GET base,0 token)——模型列表/密钥校验已移除(各家接口不同)。
  // 入参用表单未保存的值(不读 store);连通不需要凭据,apiKey 不参与。
  ipcMain.handle("settings:testProvider", async (_e, input: unknown) => {
    const data = expectPayload(z.object({
      baseUrl: z.string().min(1, "不能为空"),
    }).loose(), input);
    return testProvider(data);
  });
  // 供应商账号登录(OAuth):登录/退出的凭据由 SDK 写入 auth.json,渲染层只驱动流程与看状态。
  // 交互往返:主→渲染 provider:authEvent(授权链接/设备码/待输入/进度)、渲染→主 provider:authInput
  // (提交某步输入) / provider:authCancel(中止流程)。
  ipcMain.handle("provider:authStatus", async (_e, input: unknown) => {
    const data = expectPayload(z.object({ providerIds: z.array(z.string().min(1)).optional() }).loose(), input);
    return getProviderAuthStatus(store, data.providerIds);
  });
  ipcMain.handle("provider:authLogin", async (_e, input: unknown) => {
    const data = expectPayload(z.object({ providerId: nonEmptyString, requestId: nonEmptyString.max(128) }).loose(), input);
    forgetAccountUsage(data.providerId);
    const result = await loginProvider(store, data.providerId, data.requestId);
    if (result.ok) {
      agentService.memory.frontActivity();
      forgetAccountUsage(data.providerId);
      syncUsageWindows(true);
      broadcast("provider:authEvent", {providerId:data.providerId,requestId:data.requestId,event:{kind:"credentials_changed"}});
    }
    return result;
  });
  ipcMain.handle("provider:authInput", (_e, input: unknown) => {
    const data = expectPayload(z.object({ requestId: nonEmptyString.max(128), value: z.string() }).loose(), input);
    return respondAuthInput(data.requestId, data.value);
  });
  ipcMain.handle("provider:authCancel", (_e, input: unknown) => {
    const data = expectPayload(z.object({ requestId: nonEmptyString.max(128) }).loose(), input);
    return cancelAuthLogin(data.requestId);
  });
  ipcMain.handle("provider:authLogout", async (_e, input: unknown) => {
    const data = expectPayload(z.object({ providerId: nonEmptyString }).loose(), input);
    forgetAccountUsage(data.providerId);
    const result = await logoutProvider(store, data.providerId);
    if (result.ok) {
      agentService.memory.frontActivity();
      forgetAccountUsage(data.providerId);
      syncUsageWindows(true);
      broadcast("provider:authEvent", {providerId:data.providerId,requestId:"logout",event:{kind:"credentials_changed"}});
    }
    return result;
  });
  ipcMain.handle("provider:authOpenUrl", async (_e, input: unknown) => {
    const data = expectPayload(z.object({ url: z.string().min(1) }).loose(), input);
    return openAuthUrl(data.url);
  });
  // 授权码步骤的「读取剪贴板」：回调端口被系统占掉时（Windows 常见），用户只能从浏览器
  // 地址栏复制那条 localhost:1455/... 链接；先复制再点按钮，比在窄输入框里手打/右键粘贴省事。
  // 只在用户点按钮时读一次，不做轮询——不碰剪贴板里的其它内容。
  ipcMain.handle("provider:authClipboard", () => clipboard.readText());
  // Codex（ChatGPT 订阅）额度与「手动重置」：走 ChatGPT 后端内部端点（无公开文档，失败即降级）。
  // 消耗重置**不可逆**，界面必须先二次确认；凭据沿用 auth.json 里已有的 Codex 登录。
  ipcMain.handle("provider:codexQuota", async (_e, input: unknown) => {
    const data = expectPayload(z.object({ force: z.boolean().optional() }).loose(), input ?? {});
    const providers = store.getSettings().apiProviders;
    const config = Object.values(providers?.configs ?? {}).find(config => config.presetId === "openai-codex");
    if (!config) return {ok:false,reason:"no-credential"};
    const result = await accountUsage.query(config.id, data.force === true);
    return result.ok && result.codex ? {ok:true,quota:result.codex} : {ok:false,reason:!result.ok && result.reason === "auth" ? "reauth" : "network"};
  });
  ipcMain.handle("provider:codexConsumeReset", async (_e, input: unknown) => {
    const data = expectPayload(z.object({ creditId: z.string().min(1).optional() }).loose(), input ?? {});
    const { consumeCodexResetCredit } = await import("./services/codex-usage");
    const result = await consumeCodexResetCredit(store, data.creditId);
    if (result.code !== "error") {
      for (const config of Object.values(store.getSettings().apiProviders?.configs ?? {})) {
        if (config.presetId === "openai-codex") accountUsage.forget(config.id);
      }
    }
    return result;
  });
  ipcMain.handle("settings:fetchBalance", async () => {
    const settings = store.getSettings();
    const providers = settings.apiProviders;
    const activeId = providers?.current;
    const activeCfg = activeId ? providers?.configs?.[activeId] : undefined;
    // Retain the original DeepSeek-only contract; other supported accounts use provider:usage.
    if (!activeId || activeCfg?.presetId !== "deepseek") return null;
    const result = await accountUsage.query(activeId);
    return result.ok ? {balance_infos:result.rows.filter(row => row.unit === "money").map(row => ({currency:row.currency ?? "",total_balance:row.value ?? "",granted_balance:""}))} : null;
  });

  // project:saveProfile — 持久化项目产品类型规范(NewProjectDialog 创建时写入,
  // 初始化/重试仅同步仍由宿主拥有的规则形态段，不作为系统开发规范注入)
  ipcMain.handle("project:saveProfile", (_e, { projectPath, platformSpec, visualSelection }) => {
    try {
      if (!projectPath || (typeof platformSpec !== "string")) return { ok: false, error: "缺少参数" };
      const registeredRoot = projectRootContaining(projectPath);
      if (!registeredRoot || p.resolve(registeredRoot) !== p.resolve(projectPath)) throw new Error("Unknown project directory");
      if (!platformSpec) return { ok: false, error: "缺少参数" };
      const result = projectService.saveCreationProfile(projectPath, platformSpec, () => saveCreationProjectAssets(
        projectPath, platformSpec, visualSelection ? { ...visualSelection, locale: getUiLanguageState(store).locale } : undefined,
      ));
      return {ok:true,...result};
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  });

  ipcMain.handle("file:savePastedText", (_event, value: unknown) => {
    if (typeof value === "string") return pastedTextStore().save(value);
    const { text, key } = z.object({ text: z.string(), key: draftKey }).parse(value);
    const pastes=pastedTextStore();
    return drafts.savePasted(key, () => pastes.saveDraft(text),id=>pastes.discardDraft(id));
  });

  // file:saveUpload — save supported chat attachments to ~/.easymint/uploads/
  ipcMain.handle("file:saveUpload", async (_e, { name, data }: { name: string; data: number[] }) => {
    const kind = typeof name === "string" && chatUploadKind(name);
    if (!kind) throw new Error(chatUploadTypeError);
    const buf = Buffer.from(data);
    const filePath = writePublishedUpload(name,buf);
    const ext = p.extname(name).toLowerCase();
    const mime = IMAGE_MIME[ext] || "image/png";
    const result = { path: filePath, dataUrl: kind === "image" ? `data:${mime};base64,${buf.toString("base64")}` : "" };
    return result;
  });

  // file:readUpload — read an uploaded file and return as data URL (for history restore)
  ipcMain.handle("file:readUpload", async (_e, { filePath }: { filePath: string }) => {
    // Security: only allow files under ~/.easymint/uploads/
    const allowedDir = p.resolve(p.join(emHome(), "uploads"));
    if (!p.resolve(filePath).startsWith(allowedDir)) return null;
    if (!fs.existsSync(filePath)) return null;
    const buf = fs.readFileSync(filePath);
    const ext = p.extname(filePath).toLowerCase();
    const mime = IMAGE_MIME[ext] || "image/png";
    return `data:${mime};base64,${buf.toString("base64")}`;
  });

  // file:readImage — 读取图片为 dataUrl，供内置图片查看器显示。
  // 为何不复用 file:readUpload：那个通道被硬限制在 ~/.easymint/uploads/（上传缓存目录）下，读不了项目内的图片。
  // 为何返回 dataUrl 而非让渲染层直接用 file://：dev 下页面源是 http://localhost，Chromium 会拦截 file:// 资源。
  // 为何要体积上限：整张图以 base64 一次性进内存 + 走 IPC，超大图（设计稿/打包产物）会同时拖垮两侧。
  const MAX_IMAGE_BYTES = 32 * 1024 * 1024;
  ipcMain.handle("file:readImage", guard(z.object({ filePath: pathString }).loose(), (data) => {
    // 只放行图片扩展名，**不限项目根**：用户与 Mint 都会看项目外的图（桌面截图、下载目录、临时文件）。
    // 取舍：该通道因此能读任意路径的图片并 base64 返回（用户定：放宽，换可用性）；
    // 保底是另外三重校验——扩展名白名单、必须存在且是普通文件、体积上限。
    if (!isImagePath(data.filePath)) return null;
    const abs = p.resolve(resolveHome(data.filePath));
    if (pathHitsAny(abs, protectedCredentialPaths(), process.cwd())) return null;
    // 一次 stat 同时排掉「不存在」与「目录误标成 .png」两种情况（readFileSync 读目录会直接抛）
    const stat = fs.statSync(abs, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.size > MAX_IMAGE_BYTES) return null;
    const buf = fs.readFileSync(abs);
    const mime = IMAGE_MIME[p.extname(abs).toLowerCase()] || "image/png";
    return `data:${mime};base64,${buf.toString("base64")}`;
  }));

  // shell:exec — run a shell command in project directory, stream output。
  // 命令由 shell-service 统一放入标准模式 OS 沙盒；参数这里做类型/空值校验。
  ipcMain.handle("shell:exec", async (event, payload: unknown) => {
    const { projectPath, command } = expectPayload(
      z.object({ projectPath: pathString, command: z.string().min(1) }).loose(),
      payload,
    );
    const result = await execShell(
      projectPath,
      command,
      (line) => event.sender.send("shell:stdout", { line }),
      (line) => event.sender.send("shell:stderr", { line }),
    );
    return { code: result.code };
  });

  // ── migration:* — 项目/会话迁移（发送端打包传输 + 接收端恢复） ──
  const mig = migrationService;
  // 接收端事件 → 前端(弹窗确认/进度/完成/失败)
  mig.on("message", (e) => broadcast("migration:event", e));
  // 发送端传输进度 → 前端(进度条)
  mig.on("send-progress", (e) => broadcast("migration:send-progress", e));
  // 发送端收到接收端回执 → 前端提示"已在对方设备恢复完成"
  mig.on("done", (e: { projectName?: string; projectPath?: string; transferId?: string }) => {
    broadcast("migration:receipt", { ok: true, ...e });
    // 注入系统消息给发起迁移的会话(Mint 主导场景下,Mint 能看到迁移结果并衔接下一步)
    if (e.projectPath) {
      const text = `迁移完成: 项目已在目标设备恢复成功。\n接收端已自动完成: 解压落位、会话恢复(cwd 已改写为对方路径)、通知对端 Mint。\n你可以告知用户迁移已完成,并提示在目标设备上继续开发。`;
      void listSessions(e.projectPath).then((sessions) => {
        if (sessions.length > 0) {
          agentService.injectSystemMessage(sessions[0]!.sessionId, text, "delegation");
        }
      }).catch((err) => {
        // 迁移结果已由上方 migration:receipt(ok:true) 送达前端;此处注入失败只影响
        // Mint 能否自动衔接下一步,不影响迁移本身——记日志跳过(会话已关闭属正常路径)
        console.error("[ipc] 迁移完成通知注入 Mint 会话失败:", err);
      });
    }
  });
  mig.on("failed", (e: { projectName?: string; failures?: string[]; projectPath?: string }) => {
    broadcast("migration:receipt", { ok: false, ...e });
    if (e.projectPath) {
      const detail = (e.failures?.length ?? 0) > 0 ? `\n未通过校验的文件: ${e.failures!.slice(0, 5).join(", ")}${(e.failures?.length ?? 0) > 5 ? "…" : ""}` : "";
      const text = `迁移失败: 目标设备恢复未成功${detail}。\n建议: 检查目标设备状态后重试迁移,或告知用户手动排查。`;
      void listSessions(e.projectPath).then((sessions) => {
        if (sessions.length > 0) {
          agentService.injectSystemMessage(sessions[0]!.sessionId, text, "delegation");
        }
      }).catch((err) => {
        // 失败原因已由上方 migration:receipt(ok:false) 送达前端;此处注入失败仅影响
        // Mint 能否看到失败上下文,不影响迁移结果展示——记日志跳过
        console.error("[ipc] 迁移失败通知注入 Mint 会话失败:", err);
      });
    }
  });
  // 迁移完成 → 注入系统消息给本机 Mint(接收端,对齐上下文继续开发)
  // 迁移完成 → 前端展示完成卡片 + 模板文案(用户复制发送给 Mint——迁移会话未打开,
  // 无法直接注入;由用户粘贴到会话即可对齐上下文)
  mig.on("completed", (e: { projectName: string; projectPath: string; originPath: string; fromName: string }) => {
    broadcast("migration:completed", e);
  });
  // 接收端确认/拒绝(弹窗)
  ipcMain.handle("migration:accept", (_e, { transferId, targetPath }) => mig.acceptTransfer(transferId, targetPath));
  ipcMain.handle("migration:reject", (_e, { transferId }) => { mig.rejectTransfer(transferId); return { ok: true }; });
  // 统一入口(纯手动):扫描 + 按选中清单打包 zip + 传输
  ipcMain.handle("migration:start", (_e, { projectPath, deviceId, selection }: { projectPath: string; deviceId: string; selection?: { files: string[]; sessions: string[] } }) =>
    mig.prepareAndTransfer(projectPath, deviceId, selection)
  );
  // 前端预览清单(与传输内部同一扫描实现)
  ipcMain.handle("migration:scan", (_e, { projectPath }) => mig.scanProject(projectPath));
  // 迁移忽略项(全局配置,.easymint/migration-ignore,类似 .gitignore)——读写原始文本(含注释)
  ipcMain.handle("migration:getIgnore", () => readIgnoreFileRaw());
  ipcMain.handle("migration:saveIgnore", (_e, { content }: { content: string }) => {
    saveIgnoreFileRaw(content);
    return { ok: true };
  });
  // 恢复默认:重置为内置模板并返回新内容
  ipcMain.handle("migration:resetIgnore", () => {
    saveIgnoreFileRaw(DEFAULT_IGNORE_CONTENT);
    return DEFAULT_IGNORE_CONTENT;
  });

  // ── device:* — 设备互联（mDNS 发现 + WS 配对连接） ──
  const net = networkService;
  // 事件 → 前端广播（devices-changed 由各前端轮询或推送;配对请求/上下线推送）
  net.on("pair-request", (req) => broadcast("device:pair-request", req));
  net.on("device-online", (d) => broadcast("device:online", d));
  net.on("device-offline", (d) => broadcast("device:offline", d));
  net.on("devices-changed", () => broadcast("device:changed", {}));

  ipcMain.handle("device:getSelf", () => net.getSelf());
  // Windows 防火墙放行提示(设备互联首次启动时,一次)
  net.once("firewall-hint", ({ port }: { port: number }) => {
    broadcast("device:firewall-hint", { port });
  });
  ipcMain.handle("device:listPaired", () => net.listPaired());
  ipcMain.handle("device:listDiscovered", () => net.listDiscovered());
  ipcMain.handle("device:setName", (_e, { name }) => net.setDeviceName(name));
  ipcMain.handle("device:startPair", () => { net.startPairMode(); return { ok: true }; });
  ipcMain.handle("device:stopPair", () => { net.stopPairMode(); return { ok: true }; });
  ipcMain.handle("device:manualScan", () => { net.rescan(); return { ok: true }; });
  ipcMain.handle("device:requestPair", (_e, { peer }) => net.requestPair(peer));
  ipcMain.handle("device:acceptPair", (_e, { peer }) => net.acceptPair(peer));
  ipcMain.handle("device:unpair", (_e, { id }) => { net.unpair(id); return { ok: true }; });
  ipcMain.handle("device:connect", (_e, { id }) => net.connectToDevice(id));
  // 预留:会话/项目迁移通道（网络层就绪,迁移逻辑后续实现）
  ipcMain.handle("device:sendMessage", (_e, { id, message }) => ({ ok: net.sendToDevice(id, message) }));

  // ── mobile-terminal:* — 手机局域网终端（二维码配对 + 加密命令通道） ──
  remoteTerminalService.on("pair-request", (request) => broadcast("mobile-terminal:pair-request", request));
  remoteTerminalService.on("pair-requests-changed", () => broadcast("mobile-terminal:pair-requests-changed", {}));
  remoteTerminalService.on("devices-changed", () => broadcast("mobile-terminal:devices-changed", {}));
  remoteTerminalService.on("error", (error: Error) => {
    broadcast("mobile-terminal:error", { message: error.message });
  });
  // Windows 防火墙放行提示：连接手机(47778)首次监听、手机网页(47779)首次监听及端口变更后都会发，
  // 故用 on 而非 once——否则只有第一条能广播出去。
  remoteTerminalService.on("firewall-hint", ({ port }: { port: number }) => {
    broadcast("device:firewall-hint", { port });
  });
  /**
   * 手机 App 通道开关。关闭时真正 close 监听、端口被释放，手机侧表现为连不上；
   * 打开时立刻重新监听（ensureStarted 幂等）。磁盘开关与运行状态分开存，界面才能区分
   * 「用户开了但端口被占」。
   */
  const mobileAppStatus = () => ({
    enabled: store.getSettings().mobileAppEnabled !== false,
    running: remoteTerminalService.isRunning(),
    port: remoteTerminalService.listeningPortNumber(),
    paired: remoteTerminalService.listDevices().length,
    online: remoteTerminalService.listDevices().filter((device) => device.online).length,
  });
  ipcMain.handle("mobile-terminal:get-status", () => mobileAppStatus());
  ipcMain.handle("mobile-terminal:set-enabled", async (_e, { enabled }: { enabled: boolean }) => {
    const settings = store.getSettings();
    const prev = settings.mobileAppEnabled !== false;
    settings.mobileAppEnabled = enabled;
    store.saveSettings(settings);
    try {
      // 端口是两条通道共享的：关掉 App 通道不一定要停监听（浏览器还开着就继续听），
      // 但 App 设备立刻失去准入并被断开。合成逻辑见 bridge-channel.syncBridge。
      await syncBridge(store, remoteTerminalService);
    } catch (error) {
      // 端口被占等原因起不来：回滚磁盘开关，避免「设置里是开、实际没在听」的半开状态
      const rollback = store.getSettings();
      rollback.mobileAppEnabled = prev;
      store.saveSettings(rollback);
      throw error;
    }
    broadcast("mobile-terminal:status-changed", mobileAppStatus());
    return mobileAppStatus();
  });
  ipcMain.handle("mobile-terminal:set-port", async (_e, { port }: { port: number }) => {
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("端口需为 1024–65535 的整数");
    const settings = store.getSettings();
    // 两条通道各占一个端口，撞在一起只会得到系统的 EADDRINUSE（英文），提前说清楚
    if (port === (settings.mobileWebPort ?? 47_779)) throw new Error("两条通道不能使用同一个端口");
    const prev = settings.mobileAppPort ?? 47_778;
    const wasRunning = remoteTerminalService.isRunning();
    if (port === prev) return mobileAppStatus();
    settings.mobileAppPort = port;
    store.saveSettings(settings);
    try {
      await remoteTerminalService.setPort(port);
    } catch (error) {
      const rollback = store.getSettings();
      rollback.mobileAppPort = prev;
      store.saveSettings(rollback);
      // 端口被占等：setPort 已经 close 过监听，这里必须把旧端口听起来，
      // 否则「改端口失败」会顺带把通道关掉，界面停在 running=false 却仍是「已开启」。
      await remoteTerminalService.setPort(prev).catch(() => undefined);
      if (wasRunning && !remoteTerminalService.isRunning()) {
        await remoteTerminalService.ensureStarted().catch(() => undefined);
      }
      throw error;
    }
    broadcast("mobile-terminal:status-changed", mobileAppStatus());
    return mobileAppStatus();
  });
  ipcMain.handle("mobile-terminal:create-offer", (_e, args?: { host?: string }) => {
    // App 二维码只属于 App 通道。开关关着还签发，createPairingOffer 内部的 ensureStarted()
    // 会把刚被开关释放的 47778 又听起来——界面显示「已关闭」、端口却在监听。
    if (store.getSettings().mobileAppEnabled === false) throw new Error("请先开启手机 App 通道");
    return remoteTerminalService.createPairingOffer(args?.host);
  });
  ipcMain.handle("mobile-terminal:list-devices", () => remoteTerminalService.listDevices());
  ipcMain.handle("mobile-terminal:list-pending", () => remoteTerminalService.listPendingPairs());
  ipcMain.handle("mobile-terminal:rename-device", (_e, { deviceId, name }: { deviceId: string; name: string }) =>
    ({ ok: remoteTerminalService.renameDevice(deviceId, name) }));
  ipcMain.handle("mobile-terminal:accept-pair", (_e, { requestId }: { requestId: string }) => ({ ok: remoteTerminalService.acceptPair(requestId) }));
  ipcMain.handle("mobile-terminal:reject-pair", (_e, { requestId }: { requestId: string }) => ({ ok: remoteTerminalService.rejectPair(requestId) }));
  ipcMain.handle("mobile-terminal:revoke", (_e, { deviceId }: { deviceId: string }) => ({ ok: remoteTerminalService.revokeDevice(deviceId) }));

  // ── mobile-web:* — 手机浏览器访问：只管静态 HTTP 服务的开关/端口/状态 ──
  // 配对与设备列表一律复用上面的 mobile-terminal:*，不重造；浏览器设备 deviceId 以 web- 开头。
  ipcMain.handle("mobile-web:get-status", () => mobileWebController.getStatus());
  // 无参：生成独立配对 offer 并登记短码表，只回 {code, expiresAt} 给二维码用。
  ipcMain.handle("mobile-web:create-pair-link", () => mobileWebController.createPairLink());
  ipcMain.handle("mobile-web:set-enabled", guard(
    z.object({ enabled: z.boolean() }).loose(),
    ({ enabled }) => mobileWebController.setEnabled(enabled),
  ));
  ipcMain.handle("mobile-web:set-port", guard(
    z.object({ port: z.number().int().min(MOBILE_WEB_MIN_PORT).max(MOBILE_WEB_MAX_PORT) }).loose(),
    ({ port }) => mobileWebController.setPort(port),
  ));

  // 启动时:已配对设备自动连接（保持常驻心跳）
  net.startKeepalive();

}
