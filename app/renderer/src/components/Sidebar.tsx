import { useWorkspaceDirectories } from "./WorkspaceDirectories";
import {ProjectDock} from "./project-plugins/Dock";
import { AppWindow, ChevronDown, ChevronLeft, Folder, FolderOpen, FolderPen, Folders, FolderPlus, LayoutGrid, MessageCirclePlus, Moon, Search, Settings, Sun, SunMoon } from "lucide-react";
import { useMiBoHostUpdate } from "./settings/MiBoHostUpdate";
import { useTranslation } from "react-i18next";
import { appText } from "../lib/i18n";
import { FILE_READ_HINTS } from "@shared/file-read";
import { lazy, Suspense, useState, useCallback, useEffect, useRef } from "react";
import { SessionHistory } from "./SessionHistory";
import type { OpenSession } from "./SessionSearchDialog";
import { useMiBoWorkspace } from "./MiBoWorkspace";
import { openMiBoSettings } from "../lib/settings-navigation";
import { MintBotLauncher } from "./MintBot";
import { FileTreePanel } from "./FileTreePanel";
import { ScheduledTasksDialog } from "./toolbox/ScheduledTasksDialog";
import { ToolboxPanel } from "./toolbox/ToolboxPanel";
import { DevicePanel } from "./device/DevicePanel";
import { MobileTerminalPanel } from "./device/MobileTerminalPanel";
import { MobileConnectionGuide, useMobileConnectionGuide } from "./device/MobileConnectionGuide";
import { ProjectCreationGuide, useProjectCreationGuide } from "./new-project/ProjectCreationGuide";
import { useThemeStore } from "../stores/theme-store";
import { readVersion, markRead } from "../lib/update-notice";
import { ProjectMenuIcon } from "./ui/ProjectMenuIcon";
import { EnvironmentNotice, useEnvironmentNotice } from "./env/EnvironmentNotice";
import { useTabStore } from "../stores/tab-store";
import { toast } from "./ui/Toast";

import { AssetList } from "./chat-assets/AssetList";
import { useAssets } from "./chat-assets/asset-context";

interface SidebarProps {
  projectPath: string;
  projectId: string;
  projectName: string;
  projectExists: boolean;
  activeSessionId?: string;
  mintBotSessionId?: string;
  sessionRefreshKey?: number;
  onNewSession?: () => void;
  onSessionClick?: OpenSession;
  onSessionDelete?: (sessionId: string) => void;
  onNewProject?: () => void;
  onOpenProject?: () => void;
  onRenameProject?: () => void;
  onSettings?: () => void;
  settingsOpen?: boolean;
  onEnvironmentRepair?: (id: string) => void;
  onShowUpdate?: () => void;
}

const DesignLibrary = lazy(() => import("./toolbox/DesignLibrary"));

export function Sidebar({
  projectPath, projectId, projectName, projectExists,
  activeSessionId, mintBotSessionId, sessionRefreshKey,
  onNewSession, onSessionClick, onSessionDelete,
  onNewProject, onOpenProject, onRenameProject,
  onSettings, settingsOpen, onEnvironmentRepair,
}: SidebarProps): JSX.Element {
  const miBoView=useMiBoWorkspace();
  const [showFiles, setShowFiles] = useState(false);
  const [showAssets, setShowAssets] = useState(false);
  const [fileReference, setFileReference] = useState<{ tabId: string; file: FileNode } | null>(null);
  const assets = useAssets();
  const activeTabId = useTabStore((state) => state.activeTabId);
  const openFileRequest = useRef(0);
  const { t } = useTranslation();
  const [searchOpen, setSearchOpen] = useState(false);
  const workspace = useWorkspaceDirectories(projectExists ? projectId : "", projectPath);
  const [menuOpen, setMenuOpen] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [toolboxOpen, setToolboxOpen] = useState(false);
  const [schedulesOpen, setSchedulesOpen] = useState(false);
  const [devicePanelOpen, setDevicePanelOpen] = useState(false);
  const [mobilePanelOpen, setMobilePanelOpen] = useState(false);
  // 导航后静默刷新当前列表，已有内容保留到新数据返回。
  const [sessionRefresh, setSessionRefresh] = useState(0);
  const menuWrapRef = useRef<HTMLDivElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const settingsButtonRef = useRef<HTMLButtonElement>(null);
  const newProjectRef = useRef<HTMLButtonElement>(null);
  const filesButtonRef = useRef<HTMLButtonElement>(null);
  const creationGuide = useProjectCreationGuide(projectId);
  const mobileGuide = useMobileConnectionGuide(creationGuide.active || libraryOpen || toolboxOpen || schedulesOpen || devicePanelOpen || mobilePanelOpen || menuOpen || searchOpen);

  // 检测是否有可用更新(挂载查询 + 广播实时订阅)
  // 消费式红点:有新版本显示红点(按版本记已读);下载完成升级为「重启升级」气泡
  const [updateInfo, setUpdateInfo] = useState<{ version?: string; downloaded: boolean } | null>(null);
  useEffect(() => {
    window.electronAPI?.app?.hasUpdate?.().then(({ hasUpdate: h, version }) => {
      if (h && version) setUpdateInfo({ version, downloaded: true });
    }).catch(() => {});
    const off = window.electronAPI?.app?.onUpdateStatus?.((data: { status: string; version?: string }) => {
      if (data.status === "available" || data.status === "downloading") {
        setUpdateInfo({ version: data.version, downloaded: false });
      } else if (data.status === "downloaded") {
        setUpdateInfo({ version: data.version, downloaded: true });
      } else if (data.status === "idle" || data.status === "no-update" || data.status === "error") {
        setUpdateInfo(null);
      }
    });
    return () => { off?.(); };
  }, []);

  // 已读状态(按版本):红点 = 有版本且未读;气泡显示时红点隐藏(气泡是更强的未读提示)
  const dotUnread = updateInfo?.version != null && updateInfo.version !== readVersion("dot");
  const bubbleUnread = updateInfo?.downloaded && updateInfo.version != null && updateInfo.version !== readVersion("bubble");
  const miBoUpdate=useMiBoHostUpdate();
  const environment = useEnvironmentNotice();
  const showDot = Boolean(environment.id) || (!!dotUnread && !bubbleUnread);
  const openEnvironment = () => {
    if (!environment.id) return;
    environment.dismiss();
    onEnvironmentRepair?.(environment.id);
  };

  const handleSettings = () => {
    if (updateInfo?.version) {
      markRead("dot", updateInfo.version);
      markRead("bubble", updateInfo.version);
    }
    if (environment.id && onEnvironmentRepair) openEnvironment();
    else onSettings?.();
  };

  // 点击下拉菜单以外区域 → 关闭
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      const t = e.target as Node;
      if (menuWrapRef.current && !menuWrapRef.current.contains(t)) setMenuOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  const mode = useThemeStore((s) => s.mode);
  const ThemeIcon = mode === "light" ? Sun : mode === "dark" ? Moon : SunMoon;
  const toggleTheme = useCallback(() => {
    useThemeStore.getState().toggle();
  }, []);


  const openFiles = () => {
    if (showFiles) return;
    setMenuOpen(false);
    setShowAssets(false);
    setShowFiles(true);
  };

  const backToSessions = () => {
    setShowFiles(false);
    setSessionRefresh((v) => v + 1);
    requestAnimationFrame(() => filesButtonRef.current?.focus({ preventScroll: true }));
  };

  const referenceFile = (file: FileNode) => {
    const { tabs, activeTabId: current } = useTabStore.getState();
    if (!tabs.some((tab) => tab.id === current && tab.type === "chat")) onNewSession?.();
    const { tabs: nextTabs, activeTabId: next } = useTabStore.getState();
    if (next && nextTabs.some((tab) => tab.id === next && tab.type === "chat")) {
      setFileReference({ tabId: next, file });
    }
  };

  useEffect(() => {
    if (!assets || !fileReference || fileReference.tabId !== activeTabId) return;
    const { path, name } = fileReference.file;
    assets.select({ target: { path }, name }, { focusComposer: true });
    setFileReference(null);
  }, [assets, fileReference, activeTabId]);

  useEffect(() => () => { openFileRequest.current++; }, [projectPath, activeTabId]);

  const openProjectFile = async (file: FileNode) => {
    const api = window.electronAPI?.file;
    if (typeof api?.inspectProjectFile !== "function") {
      toast(t("ui.FileTreePanel.restartToOpen"));
      return;
    }
    const request = ++openFileRequest.current;
    try {
      const result = await api.inspectProjectFile(file.path);
      if (request !== openFileRequest.current) return;
      if (!result.ok) {
        toast(appText(FILE_READ_HINTS[result.reason]));
      } else if (result.kind === "text") {
        useTabStore.getState().openTab({ id: "", type: "file", title: file.name, filePath: file.path });
      } else {
        const projectPage = result.kind === "html" || result.kind === "html-project";
        if (projectPage) await api.openProjectPage(file.path);
        else assets?.show({ target: { path: result.path }, name: file.name, projectFileKind: result.kind });
      }
    } catch (error) {
      if (request === openFileRequest.current) {
        const message = error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(error);
        toast(message === "No handler registered for 'file:inspectProjectFile'"
          ? t("ui.FileTreePanel.restartToOpen")
          : appText(message));
      }
    }
  };

  const projectDeleted = !projectExists && !!projectId;

  return (
    <aside className="sidebar">
      {/* Drag strip — macOS 窗口按钮由系统渲染，此处仅占位 */}
      <div className="sb-drag-strip" />

      {/* Project name + actions */}
      <div className="sb-project-area">
        {/* 项目名称区域整体是可点击的「打开项目」入口（图标 + 名称同一按钮，避免两个热区做同一个动作） */}
        <button
          type="button"
          className="sb-project-name sb-project-switch"
          data-em-tooltip={t("nav.openProject")}
          onClick={() => onOpenProject?.()}
        >
          <span className="sb-project-name-clip">
            <span className="sb-project-name-inner">{!projectId ? t("nav.noWorkspace") : (projectDeleted ? t("nav.deletedProject", { name: projectName }) : projectName)}</span>
          </span>
          <ChevronDown size={14} className="sb-project-switch-icon" aria-hidden="true" />
        </button>
        <button
          type="button"
          className="sb-menu-btn sb-session-search"
          data-em-tooltip={t("nav.sessionSearch")}
          aria-label={t("nav.sessionSearch")}
          aria-haspopup="dialog"
          aria-expanded={searchOpen}
          disabled={!!projectId && !projectPath}
          onClick={() => { setMenuOpen(false); setSearchOpen(true); }}
        >
          <Search size={16} aria-hidden="true" />
        </button>
        <div className="sb-menu-wrap" ref={menuWrapRef}>
          <button ref={menuButtonRef} type="button" className="sb-menu-btn" aria-label={t("creation.guide.menuLabel")} aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)}>
            <ProjectMenuIcon />
          </button>
          {menuOpen && (
            <div className="sb-dropdown open">
              <button ref={newProjectRef} className="sb-dropdown-item" onClick={() => { creationGuide.dismiss(); setMenuOpen(false); onNewProject?.(); }}>
                <FolderPlus size={15} strokeWidth={1.6} aria-hidden="true" />
                {t("nav.newProject")}
              </button>
              <button className="sb-dropdown-item" onClick={() => { setMenuOpen(false); onOpenProject?.(); }}>
                <FolderOpen size={15} strokeWidth={1.6} aria-hidden="true" />
                {t("nav.openProject")}
              </button>
              <button className="sb-dropdown-item" disabled={!projectId || !projectExists || !projectPath} onClick={() => { setMenuOpen(false); workspace.open(); }}>
                <Folders size={15} strokeWidth={1.6} aria-hidden="true" />
                {t("nav.workspaces")}
              </button>
              <button className="sb-dropdown-item" onClick={() => { setMenuOpen(false); onRenameProject?.(); }}>
                <FolderPen size={15} strokeWidth={1.6} aria-hidden="true" />
                {t("nav.renameProject")}
              </button>
              <div className="sb-dropdown-div" />
              <button className="sb-dropdown-item" onClick={() => { setMenuOpen(false); window.electronAPI?.window?.newWindow?.(); }}>
                <AppWindow size={15} strokeWidth={1.6} aria-hidden="true" />
                {t("nav.newWindow")}
              </button>
            </div>
          )}
        </div>
      </div>

      {workspace.dialog}
      {creationGuide.active && <ProjectCreationGuide target={menuOpen ? newProjectRef : menuButtonRef} menuOpen={menuOpen} onClose={creationGuide.dismiss} />}

      <div className="sb-actions">
        <button type="button" className="sb-action" onClick={onNewSession}>
          <span className="sb-action-icon" aria-hidden="true">
            <MessageCirclePlus size={18} strokeWidth={1.6} aria-hidden="true" />
          </span>
          <span className="sb-action-label">{t("nav.newChat")}</span>
        </button>
        <MintBotLauncher active={miBoView.active} sessionId={mintBotSessionId} />
        <button ref={filesButtonRef} type="button" className="sb-action" aria-current={showFiles ? "page" : undefined} onClick={()=>{miBoView.close();openFiles();}}>
          <span className="sb-action-icon" aria-hidden="true">
            <Folder size={18} aria-hidden="true" />
          </span>
          <span className="sb-action-label">{t("nav.files")}</span>
        </button>
      </div>

      {/* 两页分别滚动，隐藏后保留列表状态。 */}
      <section className="sb-content" aria-label={t("nav.sessions")} hidden={showFiles}>
        <div className="sb-session-lists flex h-full flex-col min-h-0 flex-1">
          <SessionHistory
            projectPath={projectPath}
            search={searchOpen ? { projectId: projectId ?? "", onClose: () => setSearchOpen(false) } : undefined}
            onSessionClick={onSessionClick}
            onSessionDelete={onSessionDelete}
            activeSessionId={miBoView.active ? undefined : activeSessionId}
            refreshKey={(sessionRefreshKey ?? 0) + sessionRefresh}
            onArchived={() => setSessionRefresh((v) => v + 1)}
          />
        </div>
      </section>
      <section className="flex min-h-0 flex-1 flex-col" aria-label={t("nav.files")} hidden={!showFiles}>
        {showFiles && (
          <div className="shrink-0 px-3 pb-1 no-drag">
            <button type="button" className="sb-action sb-back-action" aria-label={t("nav.backToSessions")} onClick={backToSessions} autoFocus>
              <ChevronLeft size={16} aria-hidden="true" />
              <span>{t("common.back")}</span>
            </button>
          </div>
        )}
        <div className="em-asset-scope shrink-0 px-3 no-drag" role="group" aria-label={t("nav.files")}>
          <button type="button" aria-pressed={!showAssets} onClick={() => setShowAssets(false)}>{t("assets.files")}</button>
          <button type="button" aria-pressed={showAssets} onClick={() => setShowAssets(true)}>{t("assets.session")}</button>
        </div>
        {showFiles && showAssets && <div className="sb-content"><AssetList scope="project" /></div>}
        <FileTreePanel
          additionalRoots={workspace.roots}
          projectPath={projectPath}
          active={showFiles && !showAssets}
          onReferenceFile={referenceFile}
          onOpenFile={(file) => void openProjectFile(file)}
        />
      </section>

      {/* Footer */}
      <div className="sb-foot">
        <div className="sb-foot-bottom">
          {/* 左组:设置 + 重启升级(下载完成后显示,同款图标按钮) */}
          <div className="relative inline-flex gap-1">
            {environment.visible && !settingsOpen && !mobileGuide.visible && !creationGuide.active && onEnvironmentRepair && (
              <EnvironmentNotice runtime={environment.id === "windowsRuntime"} onLater={() => { environment.dismiss(); settingsButtonRef.current?.focus(); }} onRepair={openEnvironment} />
            )}
            <button ref={settingsButtonRef} data-settings-launcher="easymint" type="button" aria-label={t("environment.settings")} className={`sb-foot-btn ${showDot ? "has-dot" : ""}`} onClick={handleSettings}>
              <Settings size={17} aria-hidden="true" />
            </button>
            {/* 下载完成 → 「重启升级」文字按钮(比背景略亮的灰,略矮):点击直接执行安装;点设置按钮后消失 */}
            {miBoUpdate?.available && <button className="update-install-btn" type="button" data-em-tooltip={"MiBo "+miBoUpdate.available} onClick={()=>openMiBoSettings("host")}>{t("mibo.update.notice")}</button>}
            {bubbleUnread && (
              <button
                className="update-install-btn"
                onClick={() => { window.electronAPI?.app?.installUpdate?.(); }}
               
              >
                {t("nav.restartUpdate")}
              </button>
            )}
          </div>
          <div className="flex-1" />
          <ProjectDock project={projectPath} openSession={onSessionClick}/>
          <button
            type="button"
            className={`sb-foot-btn ${toolboxOpen ? "bg-surface-hover" : ""}`}
            aria-label={t("ui.ToolboxPanel.toolbox")}
            aria-expanded={toolboxOpen}
            data-em-tooltip={t("ui.ToolboxPanel.toolbox")}
            onClick={() => setToolboxOpen((v) => !v)}
           
          >
            <LayoutGrid size={17} aria-hidden="true" />
          </button>
          <button type="button" className="sb-foot-btn" onClick={toggleTheme} aria-label={t("ui.Sidebar.switchTheme")}>
            <ThemeIcon size={17} aria-hidden="true" />
          </button>
        </div>
      </div>
      {/* 工具箱弹层:相对 sidebar 定位(底部按钮上方弹出,不受按钮容器尺寸影响)。
          两个抽屉都是 fixed 全覆盖浮层,同时打开会叠在一起——开一个先关另一个,
          不依赖遮罩挡住工具箱这个隐式前提(将来加托盘/快捷键入口就不成立了) */}
      {mobileGuide.visible && <MobileConnectionGuide onClose={mobileGuide.dismiss} onOpen={() => { mobileGuide.dismiss(); setDevicePanelOpen(false); setMobilePanelOpen(true); }} />}
      {libraryOpen && <Suspense fallback={null}><DesignLibrary onClose={() => setLibraryOpen(false)} /></Suspense>}
      <ToolboxPanel
        onOpenLibrary={() => { mobileGuide.dismiss(); setLibraryOpen(true); }}
        open={toolboxOpen}
        onClose={() => setToolboxOpen(false)}
        onOpenSchedules={() => { setMobilePanelOpen(false); setDevicePanelOpen(false); setSchedulesOpen(true); }}
        onOpenMigrationPanel={() => { setMobilePanelOpen(false); setDevicePanelOpen(true); }}
        onOpenMobilePanel={() => { mobileGuide.dismiss(); setDevicePanelOpen(false); setMobilePanelOpen(true); }}
      />
      {/* 项目迁移浮层:fixed 覆盖整个视口(电脑↔电脑迁移项目) */}
      {schedulesOpen && <ScheduledTasksDialog projectPath={projectPath} onClose={() => setSchedulesOpen(false)} />}
      <DevicePanel open={devicePanelOpen} onClose={() => setDevicePanelOpen(false)} />
      {/* 连接手机浮层:fixed 覆盖整个视口(手机扫码配对) */}
      <MobileTerminalPanel open={mobilePanelOpen} onClose={() => setMobilePanelOpen(false)} />
    </aside>
  );
}
