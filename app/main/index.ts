import "./services/google-ai-ultra-env";
import { pathToFileURL } from "node:url";
import { registerAssetScheme, installAssetProtocol } from "./services/chat-asset-stream";
import {powerMonitor} from "electron";
import { translateAppText } from "../shared/i18n/app-messages";
import { projectWindowRoute } from "../shared/project-window";
import { applyUiLanguage, mainUiI18n, t } from "./services/ui-language";
import fs from "fs";
import { app, BrowserWindow, ipcMain, Menu, dialog, autoUpdater as electronAutoUpdater } from "electron";
import path from "path";
import { loadUserEnv } from "./utils/user-path";
import { installSystemProxyFetch, redactProxyUrl } from "./services/system-proxy";
import { emAgentDir, emHome } from "./utils/paths";
import { closeAssetPreviews } from "./services/asset-preview-service";
import {
  startAutoUpdater,
  checkForUpdatesManually,
  installUpdate,
  hasDownloadedUpdate,
  getDownloadedVersion,
  clearUpdateCache,
  getUpdateCacheSize,
  getUpdateCacheSummary,
  openUpdateCacheDir,
} from "./services/auto-updater";
import { readWindowState, trackWindowState, WINDOW_MIN_HEIGHT, WINDOW_MIN_WIDTH } from "./services/window-state";
import { configureBrowserHttpCache, readBrowserHttpCache, clearBrowserHttpCache } from "./services/browser-http-cache";

// 统一配置目录：所有 Pi SDK 和 EM 数据都在 ~/.easymint/ 下
// agentDir 用 ~/.easymint/agent（严格对应 Pi 默认的 ~/.pi/agent 层级，不再有 pi/pi-agent 子目录）
const EM_HOME = emHome();
// The launcher must restore hidden windows instead of starting another background instance.
// Set the data path first so dev:isolated retains its independent instance lock.
app.setPath("userData", path.join(EM_HOME, "electron"));
if(!app.requestSingleInstanceLock())app.exit(0);
process.env.PI_CODING_AGENT_DIR = path.join(EM_HOME, "agent");
// Pi SDK 品牌定制：项目级配置目录 .pi → .easymint（官方定制点 piConfig.configDir）。
// 改由 scripts/patch-pi-config.cjs 在 postinstall 阶段写入，打包产物自带该值。
// 这里只读不写：app 包已做 ad-hoc 签名（mac.identity: "-"），运行时改包内任何文件
// 都会失效 _CodeSignature/CodeResources，下次启动被 Gatekeeper 判为"已损坏"。
// 因此只在值不符时告警，由 build 流程保证正确，不在用户机器上补救。
try {
  const sdkRoot = path.join(app.getAppPath(), "node_modules", "@earendil-works", "pi-coding-agent", "package.json");
  // node_modules 可能在 asar 内，也可能被 asarUnpack 到 *.asar.unpacked（native 模块必须解包）。
  // 两个前缀都试一遍，别假设某一种形态——否则打包形态一变，这段校验就静默失效了。
  const sdkPkgPath = [sdkRoot, sdkRoot.replace(".asar", ".asar.unpacked")]
    .find((candidate) => fs.existsSync(candidate));
  if (sdkPkgPath) {
    const sdkPkg = JSON.parse(fs.readFileSync(sdkPkgPath, "utf-8")) as { piConfig?: { configDir?: string } };
    if (sdkPkg.piConfig?.configDir !== ".easymint") {
      console.warn(
        "[pi] SDK 项目级配置目录未定制为 .easymint，后续建项目会落在 .pi/；重新执行 npm install 以应用 scripts/patch-pi-config.cjs：",
        sdkPkgPath,
      );
    }
  }
} catch (e) { console.warn("[pi] SDK package.json 检测跳过（只读环境）:", (e as Error).message); }

// Redirect Electron userData to our directory so all data lives in one place

// GPU shader cache is separate: avoid Windows GPUCache lock errors.
app.commandLine.appendSwitch("disable-gpu-shader-disk-cache");
configureBrowserHttpCache(); // Before creating any persistent browser context.

import { registerIpcHandlers } from "./ipc-handlers";
import { ProjectService } from "./services/project-service";
import { FileService } from "./services/file-service";
import { AgentService } from "./services/agent-service";
import { installLinkBrowser } from "./services/link-browser";
import { installInputEditMenu } from "./services/input-edit-menu";
import { installWorkspaceMenu, showWorkspaceAbout } from "./services/workspace-menu";
import { Store } from "./services/store";
import { getNativeConfig } from "./services/native-config";
import { armSessionDirReady, primeSessionManagerClass } from "./services/pi-session-dir";

import { cleanupOrphanCaches } from "./services/session-cache";
import { startTurnFileChangeMaintenance } from "./services/turn-file-change-maintenance";
import { registerMiBoChatAvatar } from "./services/mibo-chat-avatar";
import { isMiBoWorkspace, isPrimaryMiBoWorkspace, registerMiBoWorkspace } from "./services/mibo-workspace";
import { MiBoDesktopCompanion } from "./services/mibo-desktop-companion";
import { getWindowProjectId, listOpenProjectIds, waitForProjectWindow, watchProjectWindow } from "./services/window-manager";
import { setDesktopSessions, removeDesktopSessions } from "./services/session-visibility";
import { isMiBoRenderer, readMiBoDesktopSettings, registerUnavailableMiBo } from "./services/mibo-desktop-settings";
import { registerVoiceInput } from "./services/voice-input-ipc";
import { registerMintRules } from "./services/mint-rules-ipc";
import { registerWebAccessSettings } from "./services/web-access-ipc";
import { SessionCoordinator } from "./services/session-coordinator";
import { RemoteCommandRouter } from "./services/remote-command-router";
import { RemoteTerminalService } from "./services/remote-terminal-service";
import type { SetupController } from "./services/mibo-desktop";
import { scheduleSummary } from "../shared/scheduled-tasks";
import { desktopScheduledTasks } from "./services/schedule/desktop";
import type { ScheduledTasks } from "./services/schedule/service";
import { mobileWebController, stopMobileWebService } from "./services/mobile-web-service";
import { readPolicy, syncBridge } from "./services/bridge-channel";
import { broadcast } from "./services/ipc-broadcast";
import { appEventBus } from "./services/app-event-bus";
import { registerDesktopAppIcon, workspaceIconPath } from "./services/desktop-app-icon";
import { shutdownWindowsExecutionWorkers } from "./services/sandbox/windows-execution-manager";
import { cancelAllWindowsDrafts } from "./services/sandbox/windows-draft-prewarm";
import { releaseSandbox } from "./services/sandbox/manager";
import { backgroundShellRegistry } from "./services/background-shell/registry";
import { startShellLogMaintenance } from "./services/background-shell/log-retention";
import { DesktopTray } from "./services/desktop-tray";
import { saveCloseToTrayNoticeDismissed } from "./services/close-to-tray-notice";
import { closeAllMcpClients } from "./services/mcp-runtime";
import { signalTrackedChildren, snapshotTrackedChildren } from "./services/process-registry";

const isDev = !app.isPackaged;
const rendererEntry = isDev ? "http://localhost:5173"
  : pathToFileURL(path.join(__dirname, "..", "..", "renderer", "dist", "index.html")).href;
let desktopTray:DesktopTray|undefined;
let miBoController:SetupController|undefined;
let desktopCompanion:MiBoDesktopCompanion|undefined;
let lastCompanionWorkspace:BrowserWindow|undefined;

async function openApplicationAbout(checkUpdates: boolean) {
  const focused = BrowserWindow.getFocusedWindow();
  const target = [focused, lastCompanionWorkspace, ...BrowserWindow.getAllWindows()].find(
    win => win && !win.isDestroyed() && isMiBoWorkspace(win.webContents),
  ) ?? await createWindow(undefined, true);
  if (target.isMinimized()) target.restore();
  target.show();
  target.focus();
  if (target.webContents.isLoadingMainFrame()) {
    target.webContents.once("did-finish-load", () => showWorkspaceAbout(target, checkUpdates));
  } else {
    showWorkspaceAbout(target, checkUpdates);
  }
}
async function openCompanionWorkspace():Promise<void> {
  const isWorkspace=(window:BrowserWindow|undefined):window is BrowserWindow=>
    !!window&&!window.isDestroyed()&&!window.webContents.isDestroyed()&&isMiBoWorkspace(window.webContents);
  const window=isWorkspace(lastCompanionWorkspace)?lastCompanionWorkspace:BrowserWindow.getAllWindows().find(isWorkspace);
  if(!window){
    const projectId=sharedServices?.store.getLastProjectId();
    await createWindow((projectId&&sharedServices?.projectService.get(projectId)?.exists?`/project/${projectId}`:"/")+"?miboCompanion=1",true);
    return;
  }
  if(window.isMinimized())window.restore();
  window.show();window.focus();
  window.webContents.send("mintbot:companion-activate");
}
app.on("second-instance",()=>{void desktopTray?.activateWorkspace().catch(error=>console.error("[tray] Restore failed:",error));});
electronAutoUpdater.on("before-quit-for-update",()=>{desktopTray?.beginQuit();desktopCompanion?.beginQuit();});
app.on("will-quit",()=>{desktopTray?.dispose();desktopCompanion?.dispose();});

function loadApp(window: BrowserWindow, hash = ""): void {
  // 将 hash 直接拼入 URL，确保 React 初始化时就拿到完整路由
  const hashPart = hash ? `#${hash}` : "";
  window.loadURL(rendererEntry + hashPart);
  if (isDev) window.webContents.openDevTools({ mode: "detach" });
}

/**
 * 启动期重活一律在**首屏渲染之后**再跑。
 *
 * 这些活（Pi SDK 冷导入 ≈ 近千个模块、会话目录迁移）与首屏争同一块磁盘和 CPU，跑在前面
 * 会让首帧直接变慢——用户看到的就是「窗口出来了但空白/点不动」。窗口出现不等于页面已渲染，
 * 所以判据用 did-finish-load，并兜一个超时：页面加载失败也不能让会话与模型永远不初始化。
 */
function runAfterFirstPaint(window: BrowserWindow, task: () => void): void {
  let started = false;
  const start = (): void => {
    if (started) return;
    started = true;
    try { task(); } catch (e) { console.warn("[startup] 首屏后任务启动失败:", (e as Error).message); }
  };
  if (!window.webContents.isLoading()) { setImmediate(start); return; }
  window.webContents.once("did-finish-load", () => setImmediate(start));
  setTimeout(start, 8000);
}

// Tab 状态备份（macOS 合盖崩溃恢复），新建窗口时需清空防止跨窗口污染
let tabBackup: { tabs: Array<{ id: string; type: string; title: string; titleKey?: string; filePath?: string; sessionId?: string }>; activeTabId: string | null } | null = null;

let sharedServices: {
  store: Store;
  projectService: ProjectService;
  fileService: FileService;
  agentService: AgentService;
  remoteTerminalService: RemoteTerminalService;
  scheduledTasks: ScheduledTasks;
} | null = null;

/**
 * 渲染进程健康诊断：渲染进程非正常退出后，窗口会变成「帧已销毁、窗口对象还在」的僵尸状态，
 * 之后每次广播都会抛「Render frame was disposed before WebFrameMain could be accessed」。
 * 只看那串刷屏判断不出真正原因（崩溃？被系统杀死？页面重载？）——这里把原因打出来。
 * 不自动恢复：崩溃应当被看见，自动重载会把它藏起来（且会与持续崩溃形成重启循环）。
 */
function watchRendererGone(window: BrowserWindow): void {
  window.webContents.on("render-process-gone", (_event, details) => {
    console.error(`[renderer] 渲染进程退出: reason=${details.reason} exitCode=${details.exitCode}`);
  });
}

export async function createWindow(hash?: string, isMain = false): Promise<BrowserWindow> {
  // 主窗口恢复上次的几何状态；其它窗口（Cmd+N / 打开项目到新窗口）不恢复——同一份记录被多窗口
  // 共用会互相覆盖，且新窗口叠在主窗口上不如默认尺寸顺手。
  const saved = isMain ? readWindowState() : null;
  const window = new BrowserWindow({
    width: saved?.width ?? 1400,
    height: saved?.height ?? 900,
    ...(saved ? { x: saved.x, y: saved.y } : {}),
    minWidth: WINDOW_MIN_WIDTH,
    minHeight: WINDOW_MIN_HEIGHT,
    titleBarStyle: "hiddenInset",
    // Windows：隐藏系统标题栏（保留窗口框架/Snap/缩放），窗口按钮由 renderer 自绘（WindowControls）
    ...(process.platform === "win32" ? { titleBarStyle: "hidden" as const } : {}),
    // 窗口图标：Windows / Linux 用（macOS 忽略此选项、图标由 bundle 决定，故 mac 不传）。
    // 按平台选格式（win 认 ico、linux 认 png）—— 曾统一传 icon.icns 且 dev 不传：前者在非 mac
    // 不受支持（形同无效），后者让 dev 下窗口/任务栏顶着 Electron 默认图标。
    ...(process.platform === "darwin" ? {} : {
      icon: workspaceIconPath(),
    }),
    webPreferences: {
      additionalArguments: ["--em-workspace-window", ...(isMain ? [] : ["--em-secondary-workspace"])],
      preload: path.join(__dirname, "..", "..", "preload", "dist", "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  const workspaceContents=window.webContents;
  registerMiBoWorkspace(workspaceContents,isMain);
  window.once("closed",()=>{
    if(!isPrimaryMiBoWorkspace(workspaceContents))return;
    const remaining=BrowserWindow.getAllWindows().find(candidate=>
      !candidate.isDestroyed() && !candidate.webContents.isDestroyed() && isMiBoWorkspace(candidate.webContents));
    if(remaining)registerMiBoWorkspace(remaining.webContents,true);
  });
  window.on("focus",()=>{lastCompanionWorkspace=window;});
  window.once("closed",()=>{if(lastCompanionWorkspace===window)lastCompanionWorkspace=undefined;});
  watchProjectWindow(window);
  if (isMain) trackWindowState(window);

  // 有记录 ⇒ 恢复用户上次的状态（是否最大化照旧）；无记录 ⇒ 保持 macOS 既有的「启动即铺满可用屏幕」
  // 默认（非全屏，保留菜单栏/Dock）——避免固定 1400×900 在小屏上呈「满高不满宽」
  if (saved) {
    if (saved.maximized) window.maximize();
  } else if (process.platform === "darwin") {
    window.maximize();
  }

  // Windows 自绘按钮需要最大化状态：主进程监听并广播
  if (process.platform === "win32") {
    installWorkspaceMenu(window, () => { void createWindow("/?fresh=1"); });
    window.on("maximize", () => window.webContents.send("win:maximized-changed", true));
    window.on("unmaximize", () => window.webContents.send("win:maximized-changed", false));
  }

  // Initialize shared services once. IPC handlers are registered only for the main window;
  // additional windows reuse the same services via the preload bridge.
  if (!sharedServices) {
    const store = new Store();
    const projectService = new ProjectService(store);
    const fileService = new FileService();
    // Migrate the main conversation profile and collaboration settings.
    const { initializePromptConfigurationForStartup } = require("./services/system-prompt-manager");
    const promptWarning = initializePromptConfigurationForStartup();
    if (promptWarning) console.warn("[prompts]", promptWarning);
    const scheduledTasks = desktopScheduledTasks(store, rendererEntry, (): AgentService => agentService, undefined, "desktop");
    const agentService = new AgentService(store, scheduledTasks, "desktop");
    const resumeMemory=()=>{void agentService.memory.resume().catch(error=>console.warn("[memory] 恢复后调度未完成：",(error as Error).message));};
    powerMonitor.on("resume",resumeMemory);
    app.once("will-quit",()=>powerMonitor.removeListener("resume",resumeMemory));
    const wakeSchedules = () => scheduledTasks.wake();
    const sleepSchedules = () => scheduledTasks.sleep();
    powerMonitor.on("resume", wakeSchedules);
    powerMonitor.on("suspend", sleepSchedules);
    app.once("will-quit", () => {
      powerMonitor.removeListener("resume", wakeSchedules);
      powerMonitor.removeListener("suspend", sleepSchedules);
    });
    runAfterFirstPaint(window, () => scheduledTasks.start());
    if (app.isPackaged) runAfterFirstPaint(window, () => app.once("will-quit", startShellLogMaintenance()));
    runAfterFirstPaint(window, () => {
      const stop = startTurnFileChangeMaintenance(path.join(emAgentDir(), "sessions"), id => agentService.canPruneTurnChangeHistory(id));
      app.once("will-quit", stop);
    });
    const coordinator = new SessionCoordinator(projectService, agentService);
    // MiBo 控制器在路由之后才装配（它要 import 一大批模块），所以这里只留一个惰性访问器。
    const commandRouter = new RemoteCommandRouter(coordinator, agentService, store, window, openProjectRemotely, () => miBoController,
      async providerId => (await import("./services/desktop-account-usage")).getDesktopProviderUsage(store).query(providerId),
      () => scheduledTasks.list(undefined, "status").map(({task}) => scheduleSummary(task)));
    const remoteTerminalService = new RemoteTerminalService(
      (deviceId, command, signal) => commandRouter.handle(deviceId, command, signal),
      { port: store.getSettings().mobileAppPort ?? 47_778 },
    );
    appEventBus.subscribe((event) => remoteTerminalService.forwardAppEvent(event));
    sharedServices = {
      store,
      projectService,
      fileService,
      agentService,
      remoteTerminalService,
      scheduledTasks,
    };
    // 已配对手机应能在应用重启后直接重连；首次使用前不监听额外端口。
    // 端口是两条通道共享的：任一开关开着且已有配对设备时才监听，
    // 具体该不该听由 syncBridge 按两个开关合算（见 bridge-channel.ts）。
    if (remoteTerminalService.listDevices().length > 0) {
      void syncBridge(store, remoteTerminalService).catch((error: unknown) => {
        console.error("[mobile-terminal] 启动失败:", error instanceof Error ? error.message : String(error));
      });
    } else {
      remoteTerminalService.setAccessPolicy(readPolicy(store.getSettings()));
    }
    // 冷启动预热(后台,首屏之后):预加载 Pi SDK/model runtime,让首条消息发送不现场初始化
    // (仅首次进程执行一次)。**必须晚于首屏**：它要 import 近千个模块，跑在前面会把首帧吃掉。
    const { prewarm } = require("./services/prewarm");
    runAfterFirstPaint(window, () => {
      prewarm(store).catch(() => {});
      agentService.memory.warmEnvironment();
    });
    // NOTE: Orphan session cleanup — Pi SDK manages sessions via its own SessionManager
    // No automatic cleanup needed; old Claude SDK cache cleanup removed
    // Cleanup is best effort, after the renderer is interactive; it cannot block IPC registration.
    runAfterFirstPaint(window, () => { require("./services/upload-cache").autoClean(); });
    registerIpcHandlers({ mainWindow: window, ...sharedServices });
    registerVoiceInput(store, window.webContents.session, rendererEntry);
    registerMintRules(store, agentService, rendererEntry);
    registerWebAccessSettings(store, rendererEntry, () => agentService.scheduleToolRebuild());
    registerMiBoChatAvatar(store,rendererEntry);
    const mintBotUrl = rendererEntry;
    try {
      const { registerMiBoDesktop } = require("./services/mibo-desktop") as typeof import("./services/mibo-desktop");
      miBoController = registerMiBoDesktop(store, projectService, agentService, mintBotUrl,
        path.join(__dirname, "..", "..", "preload", "dist", "preload.cjs"), remoteTerminalService, undefined, ()=>desktopCompanion?.refresh(),
        {enabled:()=>desktopCompanion?.resultsEnabled??false,receive:r=>desktopCompanion?.receive(r),clear:()=>desktopCompanion?.clearResult(),
          bindVoicePet:()=>desktopCompanion?.bindVoicePet(),
          petTicket:()=>desktopCompanion?.issuePetTicket(),performPet:payload=>desktopCompanion?.performPet(payload)??false,
          actorEnabled:()=>desktopCompanion?.acceptsActorState??false,actorState:s=>desktopCompanion?.receiveActorState(s)});
    } catch (error) {
      console.warn("[mibo] 桌面控制器未启动", error);
      registerUnavailableMiBo(store.getDataDir(),mintBotUrl);
    }
    // 手机浏览器访问：装配静态服务控制器并按磁盘开关启停（默认关闭）。
    // 放在 registerIpcHandlers 之后，确保 firewall-hint 等事件监听已就位再启动服务。
    mobileWebController.configure({
      store,
      remoteTerminalService,
      ensureBridge: () => syncBridge(store, remoteTerminalService),
      broadcast,
      isWindows: process.platform === "win32",
    });
    void mobileWebController.bootstrap();

    // 自动更新检测（4 小时一次）+ IPC
    startAutoUpdater();
    ipcMain.handle("app:get-version", () => app.getVersion());
    ipcMain.handle("app:check-update", event => {
      checkForUpdatesManually(event.sender);
      return true;
    });
    ipcMain.handle("app:install-update", event => {
      installUpdate(event.sender);
      return true;
    });
    ipcMain.handle("app:has-update", () => ({
      hasUpdate: hasDownloadedUpdate(),
      version: getDownloadedVersion(),
    }));
    ipcMain.handle("app:clear-update-cache", () => clearUpdateCache());
    ipcMain.handle("app:update-cache-summary", () => getUpdateCacheSummary());
    ipcMain.handle("app:update-cache-size", () => getUpdateCacheSize());
    ipcMain.handle("app:open-update-cache", () => { openUpdateCacheDir(); });

    // tab 状态主进程备份（macOS 合盖 GPU 恢复时渲染进程 localStorage 不可靠）
    ipcMain.handle("tab:save", (event, data) => {
      tabBackup = data;
      const sender = event.sender;
      const win = BrowserWindow.fromWebContents(sender);
      const tabs = Array.isArray(data?.tabs) ? data.tabs : [];
      const open = tabs.filter((tab: { type?: string; sessionId?: unknown }) => tab.type === "chat" && typeof tab.sessionId === "string").map((tab: { sessionId: string }) => tab.sessionId);
      const valid = () => !!win && !win.isDestroyed() && !sender.isDestroyed() && !sender.isCrashed() && /#\/project\//.test(sender.getURL());
      const first = setDesktopSessions(sender.id, open, valid);
      if (first) sender.once("destroyed", () => removeDesktopSessions(sender.id));
    });
    ipcMain.handle("tab:restore", () => tabBackup);
    const assertCacheWindow = (event: Electron.IpcMainInvokeEvent) => {
      if (!isMiBoWorkspace(event.sender) || !isMiBoRenderer(event, rendererEntry)) throw new Error("Inactive EasyMint workspace");
    };
    ipcMain.handle("app:browser-cache-summary", event => {
      assertCacheWindow(event);
      return app.isPackaged ? readBrowserHttpCache() : null;
    });
    ipcMain.handle("app:clear-browser-cache", event => {
      assertCacheWindow(event);
      return clearBrowserHttpCache();
    });

    // NOTE: Orphan SDK session cleanup removed — will be replaced
    // with a proper session detection/management UI in a future update.

    // Process pending rename cleanup tasks (from project:rename-exec)
    const cleanFile = path.join(emHome(), ".cleanup-pending.json");
    if (fs.existsSync(cleanFile) && !fs.existsSync(path.join(emHome(), "native-config-transaction.json"))) {
      try {
        const { canCleanRenamedDirectory } = await import("./services/project-rename");
        const tasks = JSON.parse(fs.readFileSync(cleanFile, "utf-8")) as Array<{
          identities?: Array<import("./services/project-directory").ProjectDirectory & { dir: string }>;
          oldDir: string; oldSessionDir: string; oldPiSessionDir?: string; timestamp: number;
        }>;
        for (const task of tasks) {
          try {
            if (task.oldDir && fs.existsSync(task.oldDir) && canCleanRenamedDirectory(task, task.oldDir)) {
              fs.rmSync(task.oldDir, { recursive: true, force: true });
            }
            if (task.oldSessionDir && fs.existsSync(task.oldSessionDir) && canCleanRenamedDirectory(task, task.oldSessionDir)) {
              fs.rmSync(task.oldSessionDir, { recursive: true, force: true });
            }
            if (task.oldPiSessionDir && fs.existsSync(task.oldPiSessionDir) && canCleanRenamedDirectory(task, task.oldPiSessionDir)) {
              fs.rmSync(task.oldPiSessionDir, { recursive: true, force: true });
            }
          } catch { /* skip broken tasks */ }
        }
        fs.rmSync(cleanFile);
      } catch { /* corrupted file, delete it */ try { fs.rmSync(cleanFile); } catch { /* ignore */ } }
    }
  }

  desktopTray ??= new DesktopTray({
    renderer:rendererEntry,
    noticeDismissed:()=>sharedServices!.store.getSettings().closeToTrayNoticeDismissed===true,
    rememberNotice:async()=>{
      const store=sharedServices!.store;
      await getNativeConfig(store);
      saveCloseToTrayNoticeDismissed(store,true);
    },
    createWindow:()=>createWindow(undefined,true),
    projectNames:()=>new Map(sharedServices!.store.getProjects().map(project=>[project.id,project.name])),
    appIconPath:workspaceIconPath,
  });
  desktopTray.attach(window);
  if(!desktopCompanion && (process.platform==="darwin" || process.platform==="win32")){
    const store=sharedServices.store;
    desktopCompanion=new MiBoDesktopCompanion({
      renderer:rendererEntry,
      enabled:()=>readMiBoDesktopSettings(store.getDataDir()).enabled,
      read:()=>store.readMiBoDesktopCompanion(),
      save:value=>store.saveMiBoDesktopCompanion(value),
      open:openCompanionWorkspace,
      onWatchingChanged:()=>miBoController?.refreshCompanion?.(),
      appearanceStyle:()=>miBoController?.appearanceStyle?.(),
      actorSnapshot:()=>miBoController?.actorSnapshot?.(),
      throwCard:signal=>miBoController?.throwCard?.(signal),
      directPet:touch=>miBoController?.directPet?.(touch),
    });
  }
  installInputEditMenu(window);
  loadApp(window, hash);
  desktopCompanion?.refresh();

  watchRendererGone(window);

  window.webContents.on("will-frame-navigate", event => {
    if (!event.isMainFrame && event.frame?.url.startsWith("em-asset:")) event.preventDefault();
  });
  const openLink = installLinkBrowser(window, () => sharedServices?.store.getSettings().linkBrowser === "system", () => {
    const id = getWindowProjectId(window.id);
    return id ? sharedServices?.store.getProjects().find(project => project.id === id)?.path : undefined;
  });
  window.webContents.setWindowOpenHandler(({ url }) => {
    openLink(url);
    return { action: "deny" };
  });

  // 链接点击/导航拦截:站内(同 origin 或 file://)放行,外部 URL 按用户偏好打开——
  // 否则 Mint 回复里的链接点击后窗口内跳走,EM 界面被替换无法返回(只能重启)
  window.webContents.on("will-navigate", (event, url) => {
    const current = window.webContents.getURL();
    const sameOrigin = (() => {
      try { return new URL(url).origin === new URL(current).origin; } catch { return false; }
    })();
    if (sameOrigin || url.startsWith("file://")) return; // 站内(hash 路由/同源)放行
    event.preventDefault();
    openLink(url);
  });

  return window;
}

registerAssetScheme();
app.whenReady().then(async () => {
  installAssetProtocol();
  registerDesktopAppIcon(rendererEntry, icon=>desktopTray?.setAppIcon(icon));
  // GUI 环境引导:提取用户完整环境(zsh -lic env,含 PATH/JAVA_HOME 等),
  // 供 bash/init.sh/环境检查继承
  loadUserEnv();
  // 让主进程的 HTTP 跟随系统代理：Node 原生 fetch 不读系统代理、也不读 HTTPS_PROXY（运行期设也无效），
  // 于是会出现"浏览器授权页成功、程序内换 token 被地区拦截"的错位——详见 services/system-proxy.ts。
  // 必须早于任何网络请求；检测不到代理时什么都不做。
  {
    const r = installSystemProxyFetch();
    // 地址要脱敏：代理 URL 允许带 user:pass（企业代理常见），原样打印等于把凭据写进日志/截图
    console.log(`[main] 系统代理: ${r.reason}${r.proxy ? `（${redactProxyUrl(r.proxy)}）` : ""}`);
  }
  // 恢复上次打开的项目（仅在 setup 完成后）
  let startHash: string | undefined;
  const tempStore = new Store();
  await applyUiLanguage(tempStore);
  // 配置迁移在后台进行，不阻塞窗口出现：所有读配置的入口（settings:get / settings:set /
  // agent:*）都经 getNativeConfig 自然等它就绪，「迁移早于任何配置读写」仍然成立。
  // 在此 await 会把窗口出现推迟首次 SDK 冷导入的时长（实测约 9 秒）——与本文件下方
  // 「会话目录对齐 Pi」注释记载的规则（不能在 createWindow 之前 await SDK 导入）同源。
  const configReady = getNativeConfig(tempStore);
  configReady.catch((error) => {
    // 这里会让 EM **完全打不开**，所以错误框必须可操作：只报「配置加载失败」+ 原文的话，
    // 用户既不知道坏的是哪个文件、也不知道备份在哪、下一步做什么——只能重装或来报 bug。
    const dataDir = tempStore.getDataDir();
    const backups = path.join(dataDir, "config-backups");
    const lines = [translateAppText(mainUiI18n, (error as Error).message), "", t("startup.directory", { path: dataDir })];
    if (fs.existsSync(backups)) lines.push(t("startup.backup", { path: backups }));
    lines.push(
      "",
      t("startup.suggestions"),
      t("startup.checkJson"),
      t("startup.reset", { path: dataDir }),
    );
    dialog.showErrorBox(t("startup.failed"), lines.join("\n"));
    app.quit();
  });
  // 会话目录对齐 Pi：① 预热 SessionManager 类（getPiSessionDir 经它向 SDK 取默认路径）
  // ② 把 EM 旧编码目录迁到 Pi 默认编码——必须早于任何会话读写，否则历史会话落在旧目录、
  //    在新编码路径下不可见，故启动时改名并合并。
  // **不能在 createWindow 之前 await**，也别在首屏前就跑：预热要 import SDK（包体大，几乎全是文件 IO），
  // 会把窗口出现与首帧一起推迟。改为「首屏后启动 + 注册会话目录就绪门」：pi-session-dir 的异步会话入口
  // （create/resume/list）先 await 这道门，保证读写发生在迁移之后；门本身在首屏后才放行。
  // 注意：NEW_SESSIONS_DIR 必须与顶部 PI_CODING_AGENT_DIR 推导出的 agentDir/sessions 一致，
  // 否则会话实际落盘目录与本处不一致；改任一处都要同时改另一处。
  // 就绪门现在只等「SDK 预热」完成（旧会话目录迁移已移除）。
  let openSessionBootGate: () => void = () => {};
  const sessionBootGate = new Promise<void>((resolve) => { openSessionBootGate = resolve; });
  armSessionDirReady(
    (async () => {
      await sessionBootGate;
      try {
        await primeSessionManagerClass();
      } catch (e) {
        // 迁移或预热失败不阻断启动：数据保持原样，下次启动重试（迁移幂等）
        console.error("[migrate] 会话目录对齐 Pi 未完成（下次启动重试）:", (e as Error).message);
      }
    })(),
  );
  const settings = tempStore.getSettings();
  if (settings.setupComplete) {
    const lastId = tempStore.getLastProjectId();
    if (lastId) startHash = `/project/${lastId}`;
  }
  // Suppress the stock menu before creating any window. Each Windows workspace
  // installs its own hidden command menu for the custom caption and shortcuts.
  if (process.platform !== "darwin") Menu.setApplicationMenu(null);
  const mainWindow = await createWindow(startHash, true);
  // 首屏渲染完成后再放行「SDK 预热 + 旧会话目录迁移」——两者都要读大量文件，
  // 排在建窗口前面只会把首帧推后（见 runAfterFirstPaint 注释）。
  runAfterFirstPaint(mainWindow, () => {
    openSessionBootGate();
    // An SDK history walk is maintenance, never part of showing the first window.
    if (app.isPackaged) setTimeout(() => {
      void cleanupOrphanCaches().catch(error => { console.warn("[cache] 会话缓存维护未完成，保留缓存:", error); });
    }, 45_000).unref?.();
  });
  // 兜底：即使窗口创建/加载环节出意外，也不能让会话目录门永远不开（否则会话列表恒空）。
  setTimeout(openSessionBootGate, 15000).unref?.();

  if (process.platform === "darwin") {
    const updateApplicationMenu = () => {
      const template: Electron.MenuItemConstructorOptions[] = [
        {
          label: "EasyMint",
          submenu: [
            { label: t("menu.about"), click: () => { void openApplicationAbout(false); } },
            { label: t("about.checkUpdates"), click: () => { void openApplicationAbout(true); } },
            { type: "separator" as const },
            { role: "quit" as const },
          ],
        },
        {
          label: t("menu.file"),
          submenu: [
            {
              label: t("menu.newWindow"),
              accelerator: "Cmd+N",
              click: () => createWindow("/?fresh=1"),
            },
            { type: "separator" as const },
            { role: "close" as const },
          ],
        },
        { label: t("menu.edit"), submenu: [{ role: "undo" as const }, { role: "redo" as const }, { type: "separator" as const }, { role: "cut" as const }, { role: "copy" as const }, { role: "paste" as const }, { role: "selectAll" as const }] },
        { label: t("menu.view"), submenu: [{ role: "reload" as const }, { role: "toggleDevTools" as const }, { type: "separator" as const }, { role: "zoomIn" as const }, { role: "zoomOut" as const }, { role: "resetZoom" as const }] },
      ];
      Menu.setApplicationMenu(Menu.buildFromTemplate(template));
    };
    updateApplicationMenu();
    mainUiI18n.on("languageChanged", updateApplicationMenu);
  }
});

app.on("window-all-closed", () => {
  // A window can still disappear during renderer teardown. Keep the app available
  // through the tray (or the macOS Dock) unless the user explicitly chose Quit.
  if(!desktopTray?.canStayInBackground())app.quit();
});

// ── 退出清场 ──
// Electron 主进程退出**不会**带走自己 spawn 的子进程。EM 的常驻子进程有四类：
// ① 后台 shell 注册表（Mint 的 background:true）
// ② 前台命令通道（bash / install_dependency / shell:exec）③ stdio MCP server
// ④ **沙盒的 macOS 日志监控**——srt 内部 spawn 的常驻 log stream。前三类由本函数直接杀；
//    第四类只能经 srt 的 reset 释放（见 sandbox/manager 的 releaseSandbox）。漏掉它时主进程照样
//    干净退出，但监控进程会变孤儿（PPID=1）→ LaunchServices 把 EasyMint 记为
//    exited-with-subordinates，macOS 26+ 据此在 Dock 上持续提示「仍在后台运行」（2026-09-24 实测）。
// 不收尾的后果：进程成孤儿——占着端口/内存而 EM 再也管不到（下次启动面板显示「未运行」、
// 端口却仍被占），macOS 26+ 还会把「App 退出后仍活跃的后台任务」显性提示给用户。
//
// **唯一例外**：macOS 更新替换脚本是**刻意**留在退出后跑完的（见 auto-updater.installUpdate），
// 它不在任何登记表里，清场不会碰它——所以这套收尾不会打断更新。
//
// 时序：before-quit 先 preventDefault 拦住退出 → 异步清场 → 置位后再 app.quit() 放行。
/** 清场总预算：收尾而已，绝不能让用户卡在「点了退出却迟迟不退」 */
const QUIT_CLEANUP_TIMEOUT_MS = 3000;
/** SIGTERM 与 SIGKILL 之间的宽限期：给进程自己清理的机会 */
const QUIT_KILL_GRACE_MS = 300;

let quitCleanupState: "idle" | "running" | "done" = "idle";
/** 退出请求计数：用户再次要求退出（连点退出 / Ctrl+C 第二次）→ 不再等清场 */
let quitRequests = 0;

async function runQuitCleanup(): Promise<void> {
  // 每一步独立失败：某条通道出问题不能拖累其余清理（清场必须走完）
  const step = async (label: string, fn: () => void | Promise<void>): Promise<void> => {
    try { await fn(); } catch (e) { console.warn(`[quit] ${label} 清理失败（忽略）:`, (e as Error).message); }
  };
  // 第一轮信号后父进程可能先退出、登记表随之删项；先冻结进程组，第二轮仍能杀存活的子进程。
  const shellPids = backgroundShellRegistry.list().map((shell) => shell.child?.pid).filter((pid): pid is number => !!pid);
  const trackedChildren = snapshotTrackedChildren();

  // 远端、会话与 worker 关闭可并行等待；本地 TERM/KILL 不被它们阻塞。
  const mcpCleanup = step("MCP 客户端", () => closeAllMcpClients());
  const windowsCleanup = step("Windows 沙盒 worker", async () => { await Promise.all([cancelAllWindowsDrafts(), shutdownWindowsExecutionWorkers({ permanent: true })]); });
  const scheduleCleanup = step("定时任务", async () => sharedServices?.scheduledTasks.close());
  const sessionCleanup = step("会话与后台命令", async () => {
    if (!sharedServices) return;
    const shutdown = sharedServices.agentService.shutdown();   // 先发全体取消与 shell TERM，再异步排空会话。
    sharedServices.remoteTerminalService.close();
    await shutdown;
  });
  const assetCleanup = step("资产预览服务", () => closeAssetPreviews());
  const mobileCleanup = step("手机网页静态服务", () => stopMobileWebService());
  await step("命令通道进程", () => { signalTrackedChildren("SIGTERM", trackedChildren); });

  // 宽限后仍活着的补 SIGKILL：后台 shell 的「5s 未退出就强杀」兜底此刻不会执行
  // （主进程马上退出，那个定时器永不触发），所以由清场直接补刀。
  await new Promise((resolve) => setTimeout(resolve, QUIT_KILL_GRACE_MS));
  await step("后台命令强制收尾", () => backgroundShellRegistry.forceKillAll(shellPids));
  await step("命令通道进程强制收尾", () => { signalTrackedChildren("SIGKILL", trackedChildren); });
  // 沙盒的常驻监控：位置有两处讲究——必须在进程收尾之后（Linux 侧 reset 会强清 bwrap 挂载点，
  // 子进程还活着时清不安全），又必须排在 MCP 关闭之前（MCP 关闭可能等远端超时，排它后面会被
  // 3s 的清场总预算截断，那就等于没修）。
  await step("沙盒监控", () => releaseSandbox());
  await Promise.all([mcpCleanup, windowsCleanup, scheduleCleanup, sessionCleanup, assetCleanup, mobileCleanup]);
}

app.on("before-quit", (event) => {
  desktopTray?.beginQuit();
  desktopCompanion?.beginQuit();
  if (quitCleanupState === "done") return;      // 清场已完成 → 放行，真正退出
  quitRequests++;
  if (quitRequests > 1) {
    // 再次收到退出请求：清场是「尽量收干净」，不能变成「退不掉」的理由——直接放行
    quitCleanupState = "done";
    return;
  }
  event.preventDefault();                        // 先拦住，等清场做完再退
  quitCleanupState = "running";
  void (async () => {
    try {
      await Promise.race([
        runQuitCleanup(),
        new Promise((resolve) => setTimeout(resolve, QUIT_CLEANUP_TIMEOUT_MS)),  // 超时兜底：绝不阻塞退出
      ]);
    } finally {
      quitCleanupState = "done";
      app.quit();
    }
  })();
});

// 异常退出兜底:dev 模式 Ctrl+C(SIGINT)/进程被 SIGTERM 时不触发 before-quit,
// 后台 shell 会变孤儿进程——显式挂信号监听后退出。
// 注意:注册监听会替换 Node 默认行为,必须显式 app.quit()(清场幂等,重复执行无害)
// 具体的收尾动作已统一收在 before-quit 的清场里,这里只负责把退出请求转进去。
process.on("SIGINT", () => { app.quit(); });
process.on("SIGTERM", () => { app.quit(); });

// ── 全局异常兜底 ──
// Electron 主进程无兜底时:未捕获异常/异步拒绝会弹「Uncaught Exception」崩溃框并终止进程
// (窗口全关、未保存状态丢失)。agent 回合类错误已由 agent-service 广播层降级(用户可见),
// 能漏到这里的多是外围一次性异步任务的偶发故障——记日志 + 落盘后保持运行,明确不弹框、不退出。
const GLOBAL_ERR_LOG = path.join(EM_HOME, "logs", "error.log");
function logGlobalError(kind: "uncaughtException" | "unhandledRejection", detail: unknown): void {
  const stack = detail instanceof Error ? `${detail.name}: ${detail.message}\n${detail.stack ?? ""}` : String(detail);
  console.error(`[process] ${kind}:\n${stack}`);
  // 落盘 ~/.easymint/logs/error.log 供事后诊断;超 5MB 滚动为 .old(保留最近一份),防无限增长
  try {
    fs.mkdirSync(path.dirname(GLOBAL_ERR_LOG), { recursive: true });
    if (fs.existsSync(GLOBAL_ERR_LOG) && fs.statSync(GLOBAL_ERR_LOG).size > 5 * 1024 * 1024) {
      fs.rmSync(`${GLOBAL_ERR_LOG}.old`, { force: true });
      fs.renameSync(GLOBAL_ERR_LOG, `${GLOBAL_ERR_LOG}.old`);
    }
    fs.appendFileSync(GLOBAL_ERR_LOG, `[${new Date().toISOString()}] ${kind}\n${stack}\n\n`, "utf-8");
  } catch { /* 日志目录只读/磁盘满时放弃落盘,不影响主流程 */ }
}
// 同一次故障偶发同时触发两类事件(Exception 先、其异步副作用 Rejection 紧随)——
// 对同一错误 1s 内去重,避免双份日志刷屏
let lastGlobalErr = { at: 0, key: "" };
const reportGlobalErr = (kind: "uncaughtException" | "unhandledRejection", detail: unknown): void => {
  const key = detail instanceof Error ? detail.message : String(detail);
  const now = Date.now();
  if (now - lastGlobalErr.at < 1000 && key === lastGlobalErr.key) return;
  lastGlobalErr = { at: now, key };
  logGlobalError(kind, detail);
};
process.on("uncaughtException", (err) => reportGlobalErr("uncaughtException", err));
process.on("unhandledRejection", (reason) => reportGlobalErr("unhandledRejection", reason));

app.on("activate", () => {
  if(desktopTray){void desktopTray.activateWorkspace().catch(error=>console.error("[tray] Restore failed:",error));return;}
  // 关光窗口后从 Dock 重开：按主窗口处理，恢复上次的几何状态
  if (BrowserWindow.getAllWindows().length === 0) createWindow(undefined, true);
});

// ── Multi-window IPC ──

/** 桌面 IPC 与手机远程共用的开窗入口（只负责开窗口，不判断项目是否已打开）。
 *  远程触发不写「上次项目」：那是桌面端用户的状态，不该被手机端改。 */
async function openProjectWindow(
  projectId: string, sessionId?: string, init?: boolean, touchLastProject = true,
): Promise<void> {
  const hash = projectWindowRoute(projectId, { sessionId, init, remote: !touchLastProject });
  if (touchLastProject && sharedServices) sharedServices.store.setLastProjectId(projectId);
  await createWindow(hash);
}

/** 手机端 project.open：按项目 ID 合并并发请求，避免两台设备/连点开出两个窗口。 */
const openingProjects = new Map<string, Promise<void>>();

async function openProjectRemotely(projectId: string): Promise<void> {
  const inflight = openingProjects.get(projectId);
  if (inflight) return inflight;
  const task = (async () => {
    if (!sharedServices?.projectService.get(projectId)?.exists) {
      throw new Error("项目不存在或路径不可用");
    }
    if (listOpenProjectIds().includes(projectId)) return;
    // 等 watchProjectWindow 登记完成才返回，否则随后的 session.list 仍会撞 PROJECT_NOT_OPEN
    await openProjectWindow(projectId, undefined, undefined, false);
    await waitForProjectWindow(projectId);
  })().finally(() => { openingProjects.delete(projectId); });
  openingProjects.set(projectId, task);
  return task;
}

ipcMain.handle("window:open-project", async (_e, { projectId, sessionId, init }) => {
  await openProjectWindow(projectId, sessionId, init);
});

ipcMain.handle("window:new", () => {
  createWindow("/?fresh=1");
});

ipcMain.handle("settings:set-last-project", (_e, { projectId }) => {
  if (sharedServices) sharedServices.store.setLastProjectId(projectId);
});
