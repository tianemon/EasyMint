import { useMiBoHostUpdate } from "./settings/MiBoHostUpdate";
import { useTranslation } from "react-i18next";
import { appText } from "../lib/i18n";
import { FILE_READ_HINTS } from "@shared/file-read";
import { useState, useCallback, useEffect, useRef } from "react";
import { isInsideOverlay } from "../lib/overlay-stack";
import { SessionHistory } from "./SessionHistory";
import { useMiBoWorkspace } from "./MiBoWorkspace";
import { openMiBoSettings } from "../lib/settings-navigation";
import { MintBotLauncher } from "./MintBot";
import { FileTreePanel } from "./FileTreePanel";
import { TaskPanel } from "./TaskPanel";
import { IssuePanel } from "./IssuePanel";
import { RunPanel } from "./RunPanel";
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
type DrawerTab = "tasks" | "issues" | "runs";

interface SidebarProps {
  projectPath: string;
  projectId: string;
  projectName: string;
  projectExists: boolean;
  activeSessionId?: string;
  mintBotSessionId?: string;
  sessionRefreshKey?: number;
  onNewSession?: () => void;
  onSessionClick?: (sessionId: string) => void;
  onSessionDelete?: (sessionId: string) => void;
  onNewProject?: () => void;
  onOpenProject?: () => void;
  onRenameProject?: () => void;
  onSettings?: () => void;
  settingsOpen?: boolean;
  onEnvironmentRepair?: (id: string) => void;
  onShowUpdate?: () => void;
}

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
  const { t, i18n } = useTranslation();
  const [drawerTab, setDrawerTab] = useState<DrawerTab>("tasks");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [toolboxOpen, setToolboxOpen] = useState(false);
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
  const mobileGuide = useMobileConnectionGuide(creationGuide.active || toolboxOpen || devicePanelOpen || mobilePanelOpen || menuOpen || drawerOpen);
  const drawerRef = useRef<HTMLDivElement>(null);
  const segRef = useRef<HTMLDivElement>(null);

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
      } else if (data.status === "no-update" || data.status === "error") {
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

  // 点击面板/seg 按钮以外区域 → 收起抽屉
  // 分层检测:点击在上层弹窗内(OutputWindow/子Agent/脚本编辑/Issue 等 portal 弹窗)不关闭抽屉
  useEffect(() => {
    if (!drawerOpen) return;
    const handler = (e: MouseEvent) => {
      const t = e.target as Node;
      if (drawerRef.current && drawerRef.current.contains(t)) return;
      if (segRef.current && segRef.current.contains(t)) return;
      if (isInsideOverlay(t)) return; // 上层弹窗内点击不关下层
      setDrawerOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [drawerOpen]);

  // 抽屉底部箭头精确对齐激活按钮中心:ptr-* 类用百分比近似(按钮宽度随文字变化,
  // 如 46% 对「运行」按钮并不居中)——打开/切换/resize 时实测按钮中心覆盖箭头 left(px)
  useEffect(() => {
    if (!drawerOpen) return;
    const align = () => {
      const drawerEl = drawerRef.current;
      const btn = segRef.current?.querySelector<HTMLButtonElement>(".sb-seg-btn.active, .sb-seg-btn.on");
      const arrow = drawerEl?.querySelector<HTMLDivElement>(".sb-drawer-arrow");
      if (!drawerEl || !btn || !arrow) return;
      const dRect = drawerEl.getBoundingClientRect();
      const bRect = btn.getBoundingClientRect();
      arrow.style.left = `${bRect.left - dRect.left + bRect.width / 2 - arrow.offsetWidth / 2}px`;
    };
    align();
    window.addEventListener("resize", align);
    return () => window.removeEventListener("resize", align);
  }, [drawerOpen, drawerTab, i18n.resolvedLanguage]);

  const mode = useThemeStore((s) => s.mode);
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
        assets?.show({ target: { path: projectPage ? file.path : result.path }, name: file.name, projectFileKind: result.kind });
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

  const toggleDrawer = useCallback((tab: DrawerTab) => {
    if (drawerTab === tab && drawerOpen) {
      setDrawerOpen(false);
    } else {
      setDrawerTab(tab);
      setDrawerOpen(true);
    }
  }, [drawerTab, drawerOpen]);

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
          title={t("nav.openProject")}
          onClick={() => onOpenProject?.()}
        >
          <span className="sb-project-name-clip">
            <span className="sb-project-name-inner">{!projectId ? t("nav.noWorkspace") : (projectDeleted ? t("nav.deletedProject", { name: projectName }) : projectName)}</span>
          </span>
          <svg
            className="sb-project-switch-icon"
            width="14" height="14" viewBox="0 0 24 24" fill="none"
            stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="m6 9 6 6 6-6" />
          </svg>
        </button>
        <div className="sb-menu-wrap" ref={menuWrapRef}>
          <button ref={menuButtonRef} type="button" className="sb-menu-btn" aria-label={t("creation.guide.menuLabel")} aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)}>
            <ProjectMenuIcon />
          </button>
          {menuOpen && (
            <div className="sb-dropdown open">
              <button ref={newProjectRef} className="sb-dropdown-item" onClick={() => { creationGuide.dismiss(); setMenuOpen(false); onNewProject?.(); }}>
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/><path d="M12 10v6"/><path d="M9 13h6"/></svg>
                {t("nav.newProject")}
              </button>
              <button className="sb-dropdown-item" onClick={() => { setMenuOpen(false); onOpenProject?.(); }}>
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"/></svg>
                {t("nav.openProject")}
              </button>
              <button className="sb-dropdown-item" onClick={() => { setMenuOpen(false); onRenameProject?.(); }}>
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M2 11.5V5a2 2 0 0 1 2-2h3.9c.7 0 1.3.3 1.7.9l.8 1.2c.4.6 1 .9 1.7.9H20a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-9.5"/><path d="M11.378 13.626a1 1 0 1 0-3.004-3.004l-5.01 5.012a2 2 0 0 0-.506.854l-.837 2.87a.5.5 0 0 0 .62.62l2.87-.837a2 2 0 0 0 .854-.506z"/></svg>
                {t("nav.renameProject")}
              </button>
              <div className="sb-dropdown-div" />
              <button className="sb-dropdown-item" onClick={() => { setMenuOpen(false); window.electronAPI?.window?.newWindow?.(); }}>
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><rect width="20" height="16" x="2" y="4" rx="2"/><path d="M6 8h.01"/><path d="M10 8h.01"/><path d="M14 8h.01"/></svg>
                {t("nav.newWindow")}
              </button>
            </div>
          )}
        </div>
      </div>

      {creationGuide.active && <ProjectCreationGuide target={menuOpen ? newProjectRef : menuButtonRef} menuOpen={menuOpen} onClose={creationGuide.dismiss} />}

      <div className="sb-actions">
        <button type="button" className="sb-action" onClick={onNewSession}>
          <span className="sb-action-icon" aria-hidden="true">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
              <path d="M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719" />
              <path d="M8 12h8M12 8v8" />
            </svg>
          </span>
          <span className="sb-action-label">{t("nav.newChat")}</span>
        </button>
        <MintBotLauncher active={miBoView.active} sessionId={mintBotSessionId} />
        <button ref={filesButtonRef} type="button" className="sb-action" aria-current={showFiles ? "page" : undefined} onClick={()=>{miBoView.close();openFiles();}}>
          <span className="sb-action-icon" aria-hidden="true">
            <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />
            </svg>
          </span>
          <span className="sb-action-label">{t("nav.files")}</span>
        </button>
      </div>

      {/* 两页分别滚动，隐藏后保留列表状态。 */}
      <section className="sb-content" aria-label={t("nav.sessions")} hidden={showFiles}>
        <div className="sb-session-lists flex flex-col min-h-0 flex-1">
          <SessionHistory
            projectPath={projectPath}
            onSessionClick={onSessionClick}
            onSessionDelete={onSessionDelete}
            activeSessionId={activeSessionId}
            refreshKey={(sessionRefreshKey ?? 0) + sessionRefresh}
            onArchived={() => setSessionRefresh((v) => v + 1)}
          />
        </div>
      </section>
      <section className="flex min-h-0 flex-1 flex-col" aria-label={t("nav.files")} hidden={!showFiles}>
        {showFiles && (
          <div className="shrink-0 px-3 pb-1 no-drag">
            <button type="button" className="sb-action sb-back-action" aria-label={t("nav.backToSessions")} onClick={backToSessions} autoFocus>
              <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="m15 18-6-6 6-6" />
              </svg>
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
          projectPath={projectPath}
          active={showFiles && !showAssets}
          onReferenceFile={referenceFile}
          onOpenFile={(file) => void openProjectFile(file)}
        />
      </section>

      {/* Drawer — Task / Issue / Run panels */}
      <div ref={drawerRef} className={`sb-drawer ${drawerOpen ? "open" : ""} ${drawerTab === "tasks" ? "ptr-left" : drawerTab === "runs" ? "ptr-mid" : "ptr-right"}`}>
        <div className="sb-drawer-body-wrap em-glass">
          <div className="sb-drawer-body">
            {drawerTab === "tasks" && <TaskPanel onCollapse={() => setDrawerOpen(false)} />}
            {drawerTab === "issues" && <IssuePanel projectPath={projectPath} onCollapse={() => setDrawerOpen(false)} />}
            {drawerTab === "runs" && <RunPanel projectPath={projectPath} onCollapse={() => setDrawerOpen(false)} />}
          </div>
        </div>
        <div className="sb-drawer-arrow em-glass" />
      </div>

      {/* Footer */}
      <div className="sb-foot">
        <div className="sb-foot-row">
          <div className="sb-seg-control" ref={segRef}>
            <button className={`sb-seg-btn ${drawerTab === "tasks" && drawerOpen ? "active" : ""} ${drawerTab === "tasks" ? "on" : ""}`} onClick={() => toggleDrawer("tasks")}>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="m3 17 2 2 4-4"/><path d="m3 7 2 2 4-4"/><path d="M13 6h8"/><path d="M13 12h8"/><path d="M13 18h8"/></svg>
              <span className="sb-seg-label">{t("nav.tasks")}</span>
            </button>
            <button className={`sb-seg-btn ${drawerTab === "runs" && drawerOpen ? "active" : ""}`} onClick={() => toggleDrawer("runs")}>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><polygon points="6 3 20 12 6 21 6 3"/></svg>
              <span className="sb-seg-label">{t("nav.runs")}</span>
            </button>
            <button className={`sb-seg-btn ${drawerTab === "issues" && drawerOpen ? "active" : ""}`} onClick={() => toggleDrawer("issues")}>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
              <span className="sb-seg-label">{t("nav.issues")}</span>
            </button>
          </div>
        </div>
        <div className="sb-foot-bottom">
          {/* 左组:设置 + 重启升级(下载完成后显示,同款图标按钮) */}
          <div className="relative inline-flex gap-1">
            {environment.visible && !settingsOpen && !mobileGuide.visible && !creationGuide.active && onEnvironmentRepair && (
              <EnvironmentNotice runtime={environment.id === "windowsRuntime"} onLater={() => { environment.dismiss(); settingsButtonRef.current?.focus(); }} onRepair={openEnvironment} />
            )}
            <button ref={settingsButtonRef} data-settings-launcher="easymint" type="button" aria-label={t("environment.settings")} className={`sb-foot-btn ${showDot ? "has-dot" : ""}`} onClick={handleSettings}>
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 010 2.83 2 2 0 01-2.83 0l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-4 0v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 01-2.83-2.83l.06-.06A1.65 1.65 0 004.68 15a1.65 1.65 0 00-1.51-1H3a2 2 0 010-4h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 012.83-2.83l.06.06A1.65 1.65 0 009 4.68a1.65 1.65 0 001-1.51V3a2 2 0 014 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 012.83 2.83l-.06.06A1.65 1.65 0 0019.4 9a1.65 1.65 0 001.51 1H21a2 2 0 010 4h-.09a1.65 1.65 0 00-1.51 1z"/></svg>
            </button>
            {/* 下载完成 → 「重启升级」文字按钮(比背景略亮的灰,略矮):点击直接执行安装;点设置按钮后消失 */}
            {miBoUpdate?.available && <button className="update-install-btn" type="button" title={"MiBo "+miBoUpdate.available} onClick={()=>openMiBoSettings("host")}>{t("mibo.update.notice")}</button>}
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
          <button
            type="button"
            className={`sb-foot-btn ${toolboxOpen ? "bg-surface-hover" : ""}`}
            aria-label={t("ui.ToolboxPanel.toolbox")}
            aria-expanded={toolboxOpen}
            title={t("ui.ToolboxPanel.toolbox")}
            onClick={() => setToolboxOpen((v) => !v)}
           
          >
            <svg width="17" height="17" viewBox="0 0 256 256" fill="currentColor"><path d="M224,64H176V56a24,24,0,0,0-24-24H104A24,24,0,0,0,80,56v8H32A16,16,0,0,0,16,80V192a16,16,0,0,0,16,16H224a16,16,0,0,0,16-16V80A16,16,0,0,0,224,64ZM96,56a8,8,0,0,1,8-8h48a8,8,0,0,1,8,8v8H96ZM224,80v32H192v-8a8,8,0,0,0-16,0v8H80v-8a8,8,0,0,0-16,0v8H32V80Zm0,112H32V128H64v8a8,8,0,0,0,16,0v-8h96v8a8,8,0,0,0,16,0v-8h32v64Z"/></svg>
          </button>
          <button className="sb-foot-btn" onClick={toggleTheme} >
            {mode === "light" ? (
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"><circle cx="12" cy="12" r="5"/><path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42"/></svg>
            ) : mode === "dark" ? (
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M21 12.79A9 9 0 1111.21 3 7 7 0 0021 12.79z"/></svg>
            ) : (
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"><circle cx="12" cy="12" r="9"/><text x="12" y="16" textAnchor="middle" fill="currentColor" stroke="none" style={{ fontSize: "var(--text-11)" }} fontWeight="700" fontFamily="system-ui">A</text></svg>
            )}
          </button>
        </div>
      </div>
      {/* 工具箱弹层:相对 sidebar 定位(底部按钮上方弹出,不受按钮容器尺寸影响)。
          两个抽屉都是 fixed 全覆盖浮层,同时打开会叠在一起——开一个先关另一个,
          不依赖遮罩挡住工具箱这个隐式前提(将来加托盘/快捷键入口就不成立了) */}
      {mobileGuide.visible && <MobileConnectionGuide onClose={mobileGuide.dismiss} onOpen={() => { mobileGuide.dismiss(); setDevicePanelOpen(false); setMobilePanelOpen(true); }} />}
      <ToolboxPanel
        open={toolboxOpen}
        onClose={() => setToolboxOpen(false)}
        onOpenMigrationPanel={() => { setMobilePanelOpen(false); setDevicePanelOpen(true); }}
        onOpenMobilePanel={() => { mobileGuide.dismiss(); setDevicePanelOpen(false); setMobilePanelOpen(true); }}
      />
      {/* 项目迁移浮层:fixed 覆盖整个视口(电脑↔电脑迁移项目) */}
      <DevicePanel open={devicePanelOpen} onClose={() => setDevicePanelOpen(false)} />
      {/* 连接手机浮层:fixed 覆盖整个视口(手机扫码配对) */}
      <MobileTerminalPanel open={mobilePanelOpen} onClose={() => setMobilePanelOpen(false)} />
    </aside>
  );
}
