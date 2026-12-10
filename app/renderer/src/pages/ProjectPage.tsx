import { ProjectTabSurface, useMiBoWorkspace } from "../components/MiBoWorkspace";
import { AssetPanelContent } from "../components/chat-assets/AssetPanel";
import { AssetWorkspace } from "../components/chat-assets/AssetWorkspace";
import { DialogCloseButton } from "../components/ui/DialogCloseButton";
import { appText,uiText, useUiLocale } from "../lib/i18n";
import React, { useState, useEffect, useCallback, useRef } from "react";
import { useParams, useNavigate, useLocation } from "react-router-dom";
import { Sidebar } from "../components/Sidebar";
import { TabBar } from "../components/TabBar";
import { ChatPanel } from "../components/ChatPanel";
import { ImageViewer } from "../components/ImageViewer";
import { shouldRememberProject } from "@shared/project-window";
import { SettingsDialog, type SettingsTab } from "../components/SettingsDialog";
import { NewProjectDialog } from "../components/NewProjectDialog";
import { confirmDialog } from "../components/ui/ConfirmDialog";
import { Modal } from "../components/ui/Modal";
import { toast } from "../components/ui/Toast";
import { useProcessStore } from "../stores/process-store";
import { useTabStore } from "../stores/tab-store";
import { sessionListActions } from "../stores/session-list-actions";
import { useViewerStore, baseName } from "../stores/viewer-store";
import { useTaskStore, type TaskStatus } from "../stores/task-store";
import { useProjectStatusStore } from "../stores/project-status-store";
import { getWorkspaceDir } from "../lib/getWorkspaceDir";

/**
 * 编辑器按需加载：EditorPanel 静态依赖 monaco 内核（4.4MB chunk）。以前它挂在 ProjectPage
 * 的静态图上，入口 chunk 因此 modulepreload 整个 monaco——用户即使从不打开文件编辑，
 * 首屏也要先解析这 4.4MB。改成 React.lazy 后该 chunk 只在首次打开文件 tab 时加载。
 */
const EditorPanel = React.lazy(() =>
  import("../components/EditorPanel").then((mod) => ({ default: mod.EditorPanel })),
);

export function ProjectPage(): JSX.Element {
  const locale = useUiLocale();
  // 重命名弹窗遮罩完整点击:仅 mousedown 也在遮罩上才关闭(拖选输入文字移出遮罩松开不误关)
  const renameOverlayDownRef = useRef(false);
  const { projectId } = useParams<{ projectId: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const [showSettings, setShowSettings] = useState(false);
  const {active:miBoOpen,close:closeMiBo,slot:miBoSlot,obscure} = useMiBoWorkspace();
  React.useLayoutEffect(()=>{obscure(showSettings);return ()=>obscure(false);},[showSettings,obscure]);
  useEffect(()=>{closeMiBo();},[projectId,closeMiBo]);
  const [environmentTarget, setEnvironmentTarget] = useState<string>();
  const [settingsTab, setSettingsTab] = useState<SettingsTab | undefined>(undefined);
  const [showNewProject, setShowNewProject] = useState(false);
  const [projectPath, setProjectPath] = useState("");
  const [deferSandboxPrewarm, setDeferSandboxPrewarm] = useState(false);
  const [projectName, setProjectName] = useState("");
  const [showOpenProject, setShowOpenProject] = useState(false);
  /** 正被任何窗口打开的项目 id（这些项目隐藏删除按钮——删除进行中的项目会造成不可预期的状态） */
  const [openedInWindows, setOpenedInWindows] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (!showOpenProject) return;
    window.electronAPI.project.openedInWindows()
      .then((ids) => setOpenedInWindows(new Set(ids)))
      .catch(() => setOpenedInWindows(new Set()));
  }, [showOpenProject]);
  const [openProjectList, setOpenProjectList] = useState<Array<{ id: string; name: string; path: string; exists?: boolean }>>([]);
  const relocatingRef = useRef(false);
  const [relocatingId, setRelocatingId] = useState<string | null>(null);
  const [projectReload, reloadProject] = useState(0);
  const [windowChoiceTarget, setWindowChoiceTarget] = useState<{ id: string; sid?: string | null; init?: boolean } | null>(null);
  const [projectExists, setProjectExists] = useState(true);
  const [showRenameDialog, setShowRenameDialog] = useState(false);
  const [renameNewName, setRenameNewName] = useState("");
  const [renamePhase, setRenamePhase] = useState<"input" | "copying" | "finalizing">("input");

  // 监听重命名进度
  useEffect(() => {
    return window.electronAPI.agent.onRenameProgress(({ phase }) => {
      setRenamePhase(phase as "copying" | "finalizing");
    });
  }, []);

  // 会话改名（自动命名 / 右键改名 / 手机端改名）→ 列表项 + 已打开 tab 标题统一在此更新，
  // 改名入口不再各自手写同步（落点见 sessionListActions.applyTitle）
  useEffect(() => {
    const offRenamed = window.electronAPI.agent.onSessionRenamed(({ sessionId, title }) => {
      sessionListActions.applyTitle(sessionId, title);
    });
    // SDK setSessionName 在回合内 emit 的改名回执（event-bridge → agent:stream）。
    // 空闲态改名没有这条（订阅随回合拆除），靠上面的改名广播覆盖
    const offStream = window.electronAPI.agent.onStream((event: StreamEvent) => {
      if (event.type === "session_info_changed" && event.sessionId) {
        sessionListActions.applyTitle(event.sessionId, event.title ?? "");
      }
    });
    return () => { offRenamed(); offStream(); };
  }, []);

  // 会话归属校验基准路径：真 useRef + 同步 effect。订阅 effect deps=[] 只在挂载跑一次，
  // 直接读 state 的闭包值会陈旧成初始 ""（曾用普通对象 {current: projectPath} 冒充 ref，
  // 同样只捕获首帧值——校验实际从未生效）；ref 随 projectPath 变化同步，事件回调总是读到当前窗口路径
  const projectPathRef = useRef("");
  useEffect(() => {
    projectPathRef.current = projectPath;
  }, [projectPath]);

  // 监听新会话的 sessionId → 更新 Tab，使历史列表点击能复用而非重复打开
  useEffect(() => {
    return window.electronAPI.agent.onChatSession(({ sessionId, tabId, projectPath: eventPath }) => {
      const ts = useTabStore.getState();
      // 无 tabId 的会话创建（旁路 workspace 翻译/推荐等）不能 fallback 绑到本项目的空 tab：
      // 仅事件归属本项目才允许——归属未知（eventPath 缺失）或本项目路径未就绪（空）时保守不绑
      if (!tabId) {
        const own = projectPathRef.current;
        if (!own || !eventPath || eventPath !== own) return;
      }
      // 精确锚定发送时所在的 tab；发送中用户已关掉该 tab → 丢弃(会话无处显示,不复活旧 tab)
      const tab = tabId
        ? ts.tabs.find((t) => t.id === tabId && t.type === "chat" && !t.sessionId)
        : ts.tabs.find((t) => t.type === "chat" && !t.sessionId);
      if (tab) {
        ts.updateTab(tab.id, { sessionId });
        setActiveSessionId(sessionId);
      }
    });
  }, []);

  const tabs = useTabStore((s) => s.tabs);
  const activeTabId = useTabStore((s) => s.activeTabId);
  const openTab = useTabStore((s) => s.openTab);
  const closeTab = useTabStore((s) => s.closeTab);
  const [setupPrompts, setSetupPrompts] = useState<Record<string, string>>({});
  useEffect(() => window.electronAPI.mintBot?.onSetupPrompt?.(prompt => {
    closeMiBo();
    setShowSettings(false);
    const tabId = "mibo-setup-" + crypto.randomUUID();
    setSetupPrompts(current => ({ ...current, [tabId]: prompt }));
    openTab({ id: tabId, type: "chat", title: uiText("mintbot.setupTitle") });
  }), [openTab, closeMiBo]);
  // 图片查看器挂在这一层（全局唯一）：文件树与聊天里的图片入口都要能打开它，
  // 挂进 ChatPanel 时「没有聊天 tab / 多个聊天 tab」两种情况下会分别失效与重复挂载
  const viewerImage = useViewerStore((s) => s.image);
  const closeViewer = useViewerStore((s) => s.closeImage);

  const [activeSessionId, setActiveSessionId] = useState<string | undefined>();
  const [sessionRefreshKey, setSessionRefreshKey] = useState(0);

  useEffect(() => {
    // 切换项目时清空标签页和任务
    let current = true;
    useTabStore.getState().clearTabs();
    // 补建空会话 tab(与打开 EM 初始态一致):切换项目后内容区不空白、新建会话按钮保持可用
    useTabStore.getState().openTab({ id: `new-${Date.now()}`, type: "chat", title: uiText("ui.App.newSession"), titleKey: "ui.App.newSession" });
    useTaskStore.getState().clearTasks();
    useProjectStatusStore.getState().reset();
    if (projectId) {
      window.electronAPI.project.get(projectId).then((p) => {
        if (!current) return;
        if (p) {
          setProjectExists(p.exists ?? false);
          if (!p.exists) {
            setProjectPath("");
            setProjectName(p.name);
            document.title = uiText("ui.ProjectPage.projectDeletedEasymint");
            return;
          }
          setDeferSandboxPrewarm(p.creationKind === "blank");
          setProjectPath(p.path);
          setProjectName(p.name);
          document.title = `${p.name} — EasyMint`;
          if (shouldRememberProject(location.search)) window.electronAPI.settings.setLastProject(projectId);
          // 加载项目开发状态 + 同步任务（集中式 refreshAll）
          refreshAll(p.path);
          // 如果 URL 带有 session 参数，自动打开该会话
          const params = new URLSearchParams(location.search);
          const urlSessionId = params.get("session");
          const isNewProject = params.get("init") === "1";
          if (urlSessionId) {
            setActiveSessionId(urlSessionId);
            openTab({ id: urlSessionId, type: "chat", title: uiText("ui.ProjectPage.newProject"), titleKey: "ui.ProjectPage.newProject", sessionId: urlSessionId, isNewProject });
            // URL 直达真实会话 → 关掉补建的空 tab
            useTabStore.getState().closeEmptyTab();
          }
        }
      });
    } else {
      document.title = "EasyMint";
    }
    return () => { current = false; };
  }, [projectId, projectReload]);

  useEffect(() => {
    if (projectId && !projectExists && projectName) document.title = uiText("ui.ProjectPage.projectDeletedEasymint");
  }, [projectId, projectExists, projectName, locale]);

  // tab 切换 → 会话列表选中态跟随:当前 tab 是哪个会话,列表选中哪个;
  // 非会话 tab / 新会话 tab(无 sessionId)→ 都不选中
  useEffect(() => {
    const ts = useTabStore.getState();
    const activeTab = ts.tabs.find((t) => t.id === ts.activeTabId);
    if (activeTab?.type === "chat" && activeTab.sessionId) {
      setActiveSessionId(activeTab.sessionId);
    } else {
      setActiveSessionId(undefined);
    }
  }, [activeTabId]);

  // Listen for real-time task status updates from set_task_status MCP tool
  useEffect(() => {
    const unsub = window.electronAPI.agent.onTaskStatus(({ status, projectPath: eventPath }) => {
      if (eventPath && projectPath && eventPath !== projectPath) return;
      if (projectPath) {
        window.electronAPI.task.read(projectPath).then(function(r) {
          const ts = useTaskStore.getState();
          ts.clearTasks();
          r.tasks.filter(function(t) { return !t.title.includes("{{"); }).forEach(function(t) {
            ts.addTask({ id: t.id, title: t.title, description: t.description, command: t.command, status: (t.status || "pending") as TaskStatus });
          });
          useProjectStatusStore.getState().refreshAll(projectPath);
          if (status === "done") useProcessStore.getState().detect(projectPath);
        });
      }
    });
    return () => unsub();
  }, [projectPath]);

  // 项目切换时检测可运行程序（开启软件/打开项目自动检测）
  useEffect(() => {
    if (projectPath) useProcessStore.getState().detect(projectPath);
  }, [projectPath]);

  // Mint-D 生成原型后自动打开编辑器
  useEffect(() => {
    const unsub = window.electronAPI.editor.onOpenPrototype(({ projectPath: eventPath, filePath: sourceFile }) => {
      if (!eventPath || eventPath !== projectPath) return;
      const filePath = sourceFile ?? eventPath + "/prototype/index.html";
      window.electronAPI.editor.open(filePath);
    });
    return () => unsub();
  }, [projectPath]);

  // 会话点击序号:conv.get 异步期间点击了其他会话/新建 → 解析结果作废(防乱序激活)
  const clickSeqRef = useRef(0);
  const handleSessionClick = useCallback(
    (sessionId: string) => {
      setActiveSessionId(sessionId);
      const seq = ++clickSeqRef.current;
      // 先取标题再打开(openSession 统一:关闭空 tab + 激活/新建),避免"对话"占位
      window.electronAPI.conv.get(sessionId, projectPath || getWorkspaceDir()).then((info) => {
        if (seq !== clickSeqRef.current) return;
        useTabStore.getState().openSession(sessionId, info?.title);
      }).catch(() => {
        if (seq !== clickSeqRef.current) return;
        useTabStore.getState().openSession(sessionId);
      });
    },
    [projectPath]
  );

  const handleNewSession = useCallback(() => {
    const ts = useTabStore.getState();
    // 默认页面(无真实 tab:刚打开 EM 或全关 tab)时已是新会话空 tab,再点新建无操作
    if (!ts.hasRealTabs()) return;
    // 已有空会话 tab(无 sessionId)→ 激活它,不重复新建
    const emptyTab = ts.tabs.find((t) => t.type === "chat" && !t.sessionId);
    if (emptyTab) {
      ts.setActiveTab(emptyTab.id);
      return;
    }
    const tabId = `new-${Date.now()}`;
    // sessionId undefined = ChatPanel treats as brand-new session, not resume
    ts.openTab({ id: tabId, type: "chat" as const, title: uiText("ui.App.newSession"), titleKey: "ui.App.newSession" });
  }, []);

  const handleSessionDelete = useCallback((sessionId: string) => {
    if (activeSessionId === sessionId) setActiveSessionId(undefined);
    // Close any tab that holds this session (match by sessionId, not tab id)
    const tab = tabs.find((t) => t.type === "chat" && t.sessionId === sessionId);
    if (tab) closeTab(tab.id);
  }, [activeSessionId, closeTab, tabs]);

  const closeSettings = useCallback(() => {
    setShowSettings(false);
    setEnvironmentTarget(undefined);
    setSettingsTab(undefined);
  }, []);

  // Sync tasks from task.json → taskStore, then refresh button states
  const refreshAll = useCallback((path?: string) => {
    const p = path || projectPath;
    if (!p) return;
    window.electronAPI.task.read(p).then((r) => {
      const ts = useTaskStore.getState();
      const jsonIds = new Set(r.tasks.map((t) => t.id));
      ts.tasks.forEach((t) => { if (!jsonIds.has(t.id)) ts.updateTask(t.id, { status: "pending" }); });
      const realTasks = r.tasks.filter((t) => !t.title.includes("{{"));
      realTasks.forEach((t) => {
        const existing = ts.tasks.find((x) => x.id === t.id);
        const newStatus = (t.status || "pending") as TaskStatus;
        if (existing) {
          if (existing.status !== newStatus) ts.updateTask(t.id, { status: newStatus });
        } else {
          ts.addTask({ id: t.id, title: t.title, description: t.description, command: t.command, status: newStatus });
        }
      });
      // Refresh button states after task sync
      useProjectStatusStore.getState().refreshAll(p);
    }).catch((e: unknown) => { console.error("[refreshAll]", e); });
  }, [projectPath]);

  const handleOpenProject = useCallback(async () => {
    const projects = await window.electronAPI.project.list();
    setOpenProjectList(projects);
    setShowOpenProject(true);
  }, []);

  // 删除确认弹窗：项目会移到系统回收站/废纸篓（主进程 shell.trashItem）
  const [deleteTarget, setDeleteTarget] = useState<{ id: string } | null>(null);
  const handleDeleteProject = useCallback((e: React.MouseEvent, projectIdToDelete: string) => {
    e.stopPropagation();
    setDeleteTarget({ id: projectIdToDelete });
  }, []);
  const confirmDeleteProject = useCallback(async () => {
    if (!deleteTarget) return;
    try {
      await window.electronAPI.project.delete(deleteTarget.id);
      setOpenProjectList((prev) => prev.filter((p) => p.id !== deleteTarget.id));
      setDeleteTarget(null);
    } catch(error) {
      toast(appText(error instanceof Error?error.message:String(error)));
      setDeleteTarget(null);
      try {setOpenedInWindows(new Set(await window.electronAPI.project.openedInWindows()));}
      catch(refreshError){console.warn("[project] Open-window status refresh failed:",refreshError);}
    }
  }, [deleteTarget]);

  const openRegisteredProject = useCallback((id: string) => {
    setShowOpenProject(false);
    if (projectId && projectId !== id) {
      setWindowChoiceTarget({ id });
    } else {
      navigate(`/project/${id}`);
    }
  }, [navigate, projectId]);

  const handleBrowseFolder = useCallback(async () => {
    const dir = await window.electronAPI.dialog.openDirectory();
    if (!dir) return;
    const imported = await window.electronAPI.project.import(dir);
    if (imported.warning) toast(appText(imported.warning));
    openRegisteredProject(imported.id);
  }, [openRegisteredProject]);

  const handleRelocate = useCallback(async (id: string) => {
    if (relocatingRef.current) return;
    relocatingRef.current = true;
    setRelocatingId(id);
    try {
      const relocated = await window.electronAPI.project.relocate(id);
      if (!relocated) return;
      setOpenProjectList(projects => projects.map(project => project.id === id ? relocated : project));
      if (id === projectId) {
        setShowOpenProject(false);
        reloadProject(value => value + 1);
      } else {
        openRegisteredProject(id);
      }
    } catch (error) {
      toast(appText(error instanceof Error ? error.message : String(error)));
    } finally {
      relocatingRef.current = false;
      setRelocatingId(null);
    }
  }, [openRegisteredProject, projectId]);

  const handleRenameProject = useCallback(() => {
    setRenameNewName(projectName);
    setRenamePhase("input");
    setShowRenameDialog(true);
  }, [projectName]);

  const handleRenameConfirm = useCallback(async () => {
    const trimmed = renameNewName.trim();
    if (!trimmed || trimmed === projectName || !projectPath) {
      setShowRenameDialog(false);
      return;
    }
    // 二次确认：提醒用户 EM 将关闭
    const ok = await confirmDialog({
      title: uiText("ui.ProjectPage.renamingWillCloseEasymintContinue"),
      message: uiText("ui.ProjectPage.newNameNewPathSaveYourWork", { v0: trimmed, v1: projectPath.replace(/[^/]+$/, trimmed) }),
      confirmText: uiText("ui.SessionHistory.rename"),
      danger: true,
    });
    if (!ok) return;
    setRenamePhase("copying");
    window.electronAPI.project.renameExec(projectPath, trimmed).then((res) => {
      if (!res.ok) {
        toast(res.error || uiText("ui.ProjectPage.couldNotRename"));
        setRenamePhase("input");
      }
    });
  }, [renameNewName, projectName, projectPath]);

  /* 引导 CTA 的跟手柔光：指针位置直接写进 CSS 变量（原生 DOM 写，不走 state——
     pointermove 频率高，走 state 会让整个 ProjectPage 重渲染）。视觉全在样式里：
     .creation-welcome-action::before 用 --mx/--my 定位光斑，--glow-o 控制亮灭。 */
  const trackCtaGlow = (e: React.PointerEvent<HTMLButtonElement>) => {
    const el = e.currentTarget;
    const rect = el.getBoundingClientRect();
    el.style.setProperty("--mx", `${Math.round(e.clientX - rect.left)}px`);
    el.style.setProperty("--my", `${Math.round(e.clientY - rect.top)}px`);
    el.style.setProperty("--glow-o", "1");
  };
  const fadeCtaGlow = (e: React.PointerEvent<HTMLButtonElement>) => {
    e.currentTarget.style.setProperty("--glow-o", "0");
  };

  const renderTabContent = () => {
    return (
      <>
        {tabs.map((tab) => {
          const isActive = tab.id === activeTabId;
          if (tab.type === "chat") {
            return (
              <div key={tab.id} className="absolute inset-0 transition-opacity duration-200" style={{ opacity: isActive ? 1 : 0, pointerEvents: isActive ? "auto" : "none" }}>
                <ChatPanel
                  active={isActive}
                  projectPath={projectPath}
                  projectId={projectId}
                  deferSandboxPrewarm={deferSandboxPrewarm}
                  sessionId={tab.sessionId}
                  tabId={tab.id}
                  isDesigner={tab.isDesigner}
                  initialPrompt={setupPrompts[tab.id]}
                  onInitialPromptConsumed={() => setSetupPrompts(current => {
                    const { [tab.id]: _sent, ...remaining } = current;
                    return remaining;
                  })}
                  onSessionCreated={(sid) => {
                    useTabStore.getState().updateTab(tab.id, { sessionId: sid, title: uiText("ui.App.newSession"), titleKey: "ui.App.newSession" });
                    setActiveSessionId(sid);
                    setSessionRefreshKey((k) => k + 1);
                  }}
                  onActivity={() => { setSessionRefreshKey((k) => k + 1); }}
                />
              </div>
            );
          }
          if (tab.type === "file") {
            return (
              <div key={tab.id} className="absolute inset-0 transition-opacity duration-200" style={{ opacity: isActive ? 1 : 0, pointerEvents: isActive ? "auto" : "none" }}>
                {/* 编辑器 chunk 加载期间留白（不是空态提示）：首次打开文件才有一次几十 ms 的空白 */}
                <React.Suspense fallback={<div className="absolute inset-0" />}>
                  <EditorPanel filePath={tab.filePath} fileName={tab.title} />
                </React.Suspense>
              </div>
            );
          }
          return null;
        })}
      </>
    );
  };

  return (
    <AssetWorkspace key={projectId} root={projectPath} onSource={handleSessionClick} draftTab={activeTabId ?? undefined} session={tabs.find(tab => tab.id === activeTabId)?.sessionId}>
    <div className="shell-v3" data-mibo-open={miBoOpen||undefined} data-settings-open={showSettings||undefined}>
      <Sidebar
        projectPath={projectPath}
        projectId={projectId!}
        projectName={projectName}
        projectExists={projectExists}
        activeSessionId={activeSessionId}
        mintBotSessionId={tabs.find(tab => tab.id === activeTabId && tab.type === "chat")?.sessionId}
        sessionRefreshKey={sessionRefreshKey}
        onNewSession={()=>{closeMiBo();handleNewSession();}}
        onSessionClick={id=>{closeMiBo();handleSessionClick(id);}}
        onSessionDelete={handleSessionDelete}
        onNewProject={() => setShowNewProject(true)}
        onOpenProject={handleOpenProject}
        onRenameProject={projectId && projectExists ? handleRenameProject : undefined}
        settingsOpen={showSettings}
        onSettings={() => { setEnvironmentTarget(undefined); setSettingsTab(undefined); setShowSettings(true); }}
        onEnvironmentRepair={id => { setEnvironmentTarget(id); setSettingsTab("general"); setShowSettings(true); }}
      />

      <ProjectTabSurface>
        {projectId && !projectExists ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 px-4 text-sm text-text-secondary">
            <p>{uiText("ui.ProjectPage.directoryDeleted2")}</p>
            <button type="button" className="settings-action" data-tone="accent"
              disabled={relocatingId !== null} onClick={() => void handleRelocate(projectId)}>
              {uiText(relocatingId === projectId ? "ui.ProjectPage.relocatingProject" : "ui.ProjectPage.relocateProject")}
            </button>
          </div>
        ) : <>
        <TabBar />

        {/* tab 内容全部保持挂载、按 activeTabId 切显隐(不卸载)：卸载会丢会话/编辑器的组件内状态(输入框草稿、滚动位置) */}
        <div className="project-chat-area flex-1 min-h-0 relative">
          {renderTabContent()}
          {/* 空项目引导：三行文案分三级（见 index.css .creation-welcome），按钮独立成第四行。
              不放进 ChatPanel 的居中空态组：那组的居中位移是围绕「角色选择 + 输入卡片」调的，
              多一段内容会连带把输入卡片顶上去，位置就不对了 */}
          {!projectId && !tabs.some((tab) => tab.sessionId || tab.type === "file") && (
            <div className="creation-welcome">
              <div className="creation-welcome-copy">
                <span className="creation-eyebrow">{uiText("creation.welcome.eyebrow")}</span>
                <h2>{uiText("creation.welcome.title")}</h2>
                <p>{uiText("creation.welcome.description")}</p>
              </div>
              <button
                type="button"
                className="creation-welcome-action btn-accent"
                onClick={() => setShowNewProject(true)}
                onPointerEnter={trackCtaGlow}
                onPointerMove={trackCtaGlow}
                onPointerLeave={fadeCtaGlow}
              >
                {uiText("creation.welcome.action")}
              </button>
            </div>
          )}
        </div>
        </>}
      </ProjectTabSurface>
      <AssetPanelContent />
      <div className="mibo-embedded-slot" ref={miBoSlot} hidden={!miBoOpen||showSettings} />

      <SettingsDialog
        open={showSettings}
        onRequestOpen={() => setShowSettings(true)}
        onClose={closeSettings}
        initialTab={settingsTab}
        environmentTarget={environmentTarget}
        projectPath={projectPath}
        sessionRefreshKey={sessionRefreshKey}
        onOpenArchivedChat={(sessionId) => { closeMiBo(); handleSessionClick(sessionId); closeSettings(); }}
        onArchivedChatRestored={() => setSessionRefreshKey((key) => key + 1)}
      />

      {/* 图片查看器：聊天文件链接 / 文件树图片 / 附件缩略图共用（状态在 viewer-store） */}
      <ImageViewer
        view={viewerImage}
        onClose={closeViewer}
        // 看源码：关掉查看器，按原路径在编辑器 tab 打开（仅 svg 会给出这个入口）
        onOpenSource={(path) => {
          closeViewer();
          openTab({ id: "", type: "file", title: baseName(path), filePath: path });
        }}
      />

      {/* Rename Project Dialog */}
      {showRenameDialog && (
        <div className="no-drag fixed inset-0 bg-black/40 flex items-center justify-center z-dialog"
          onMouseDown={(e) => { renameOverlayDownRef.current = e.target === e.currentTarget; }}
          onClick={(e) => { if (renamePhase === "input" && e.target === e.currentTarget && renameOverlayDownRef.current) setShowRenameDialog(false); }}
        >
          <div className="bg-[var(--modal-fill)] rounded-[var(--radius-lg)] shadow-2xl w-[400px]" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between px-5 pt-4 pb-2">
              <h2 className="text-base font-semibold text-text-primary">{uiText("nav.renameProject")}</h2>
              {renamePhase === "input" && (
                <DialogCloseButton onClick={() => setShowRenameDialog(false)} />
              )}
            </div>

            {renamePhase === "input" ? (
              <>
                <p className="px-5 pb-3 text-xs text-text-secondary">
                  {uiText("ui.ProjectPage.easymintWillCloseCopyTheProjectTo")}</p>
                <div className="px-5 pb-4">
                  <label className="block text-xs text-text-secondary mb-1.5">{uiText("ui.ProjectPage.newName")}</label>
                  <input
                    className="w-full input px-3 py-2"
                    value={renameNewName}
                    onChange={(e) => setRenameNewName(e.target.value)}
                    onKeyDown={(e) => { if (e.key === "Enter") handleRenameConfirm(); if (e.key === "Escape") setShowRenameDialog(false); }}
                    autoFocus
                    placeholder={uiText("ui.ProjectPage.enterANewName")}
                  />
                </div>
                <div className="flex items-center justify-end gap-2 px-5 pb-4">
                  <button
                    className="px-4 py-2 text-sm text-text-secondary hover:bg-surface-hover rounded-[var(--radius-lg)] transition-colors"
                    onClick={() => setShowRenameDialog(false)}
                  >
                    {uiText("common.cancel")}</button>
                  <button
                    className="px-4 py-2 text-sm bg-accent text-text-inverse rounded-[var(--radius-lg)] hover:bg-accent-hover transition-colors disabled:opacity-40"
                    disabled={!renameNewName.trim() || renameNewName.trim() === projectName}
                    onClick={handleRenameConfirm}
                  >
                    {uiText("ui.ProjectPage.confirmRename")}</button>
                </div>
              </>
            ) : (
              <div className="px-5 pb-5 text-center">
                <div className="mx-auto w-8 h-8 mb-3">
                  <svg className="animate-spin w-8 h-8 text-accent" viewBox="0 0 24 24" fill="none">
                    <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" className="opacity-25" />
                    <path d="M12 2a10 10 0 019.95 9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
                  </svg>
                </div>
                <p className="text-sm text-text-primary font-medium mb-1">
                  {renamePhase === "copying" ? uiText("ui.ProjectPage.copyingProjectFiles") : uiText("ui.ProjectPage.finishing")}
                </p>
                <p className="text-xs text-text-secondary">
                  {renamePhase === "copying" ? uiText("ui.ProjectPage.largeProjectsMayTakeAWhile") : uiText("ui.ProjectPage.easymintWillRestartShortly")}
                </p>
                <div className="mt-4 w-full bg-surface-alt rounded-full h-1.5 overflow-hidden">
                  <div className="h-full bg-accent rounded-full animate-progress-indeterminate" style={{ width: "40%" }} />
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Open Project Picker */}
      {showOpenProject && (
        <Modal overlayClassName="bg-black/40" onClose={() => { if (!relocatingRef.current) setShowOpenProject(false); }}>
          <div className="bg-[var(--modal-fill)] rounded-[var(--radius-lg)] shadow-2xl w-[420px] max-w-[calc(100vw_-_2rem)] max-h-[70vh] flex flex-col">
            <div className="flex items-center justify-between px-5 pt-4 pb-2 shrink-0">
              <h2 className="text-base font-semibold text-text-primary">{uiText("nav.openProject")}</h2>
              <DialogCloseButton disabled={relocatingId !== null} onClick={() => setShowOpenProject(false)} />
            </div>
            <p className="px-5 pb-2 text-xs text-text-secondary">{uiText("ui.ProjectPage.chooseAProjectToOpenInThis")}</p>
            <div className="overflow-y-auto flex-1 px-3 pb-3">
              {openProjectList.length === 0 ? (
                <div className="text-center py-8">
                  <p className="text-xs text-text-secondary mb-3">{uiText("ui.ProjectPage.noProjects")}</p>
                  <button
                    className="px-4 py-2 text-sm bg-accent text-text-inverse rounded-[var(--radius-lg)] hover:bg-accent-hover transition-colors"
                    onClick={() => { setShowOpenProject(false); setShowNewProject(true); }}
                  >
                    {uiText("ui.ProjectPage.createProject")}</button>
                </div>
              ) : (
                openProjectList.map((p) => (
                  <div key={p.id} className="relative group mb-0.5">
                    {p.exists === false ? (
                      <div className="flex items-center gap-3 px-3 py-2.5 pr-9 rounded-[var(--radius-lg)] bg-surface-hover">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="text-sm font-medium text-text-primary truncate">{p.name}</span>
                            <span className="shrink-0 text-[length:var(--text-2xs)] text-text-secondary">{uiText("ui.ProjectPage.directoryDeleted2")}</span>
                          </div>
                          <div className="text-[length:var(--text-11)] text-text-secondary truncate" title={p.path}>{p.path}</div>
                        </div>
                        <button type="button" className="settings-action settings-action--compact"
                          disabled={relocatingId !== null} onClick={() => void handleRelocate(p.id)}>
                          {uiText(relocatingId === p.id ? "ui.ProjectPage.relocatingProject" : "ui.ProjectPage.relocateProject")}
                        </button>
                      </div>
                    ) : (
                      <button type="button" disabled={relocatingId !== null}
                        className={`w-full text-left px-3 py-2.5 pr-9 rounded-[var(--radius-lg)] transition-colors ${p.id === projectId ? "bg-accent-bg" : "hover:bg-surface-hover"}`}
                        onClick={() => openRegisteredProject(p.id)}>
                        <div className={`text-sm font-medium truncate ${p.id === projectId ? "text-accent" : "text-text-primary"}`}>{p.name}</div>
                        <div className="text-[length:var(--text-11)] text-text-secondary truncate" title={p.path}>{p.path}</div>
                      </button>
                    )}
                    {!openedInWindows.has(p.id) && (
                      <button
                        className="absolute top-2 right-2 w-5 h-5 rounded-full flex items-center justify-center text-text-secondary hover:text-danger hover:bg-danger-bg transition-colors opacity-0 group-hover:opacity-100 focus-visible:opacity-100 text-[length:var(--text-11)]"
                        type="button" disabled={relocatingId !== null}
                        onClick={(e) => handleDeleteProject(e, p.id)}
                        
                      >
                        ✕
                      </button>
                    )}
                  </div>
                ))
              )}
              {/* 浏览文件夹入口 */}
              <div className="border-t border-border mt-2 pt-2">
                <button
                  className="w-full text-left px-3 py-2.5 rounded-[var(--radius-lg)] text-sm text-text-secondary hover:bg-surface-hover transition-colors flex items-center gap-2"
                  type="button" disabled={relocatingId !== null}
                  onClick={handleBrowseFolder}
                >
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="w-4 h-4">
                    <path d="M2 4a1 1 0 011-1h3l1.5 2H13a1 1 0 011 1v6a1 1 0 01-1 1H3a1 1 0 01-1-1V4z"/>
                  </svg>
                  {uiText("ui.ProjectPage.browseFolders")}</button>
              </div>
            </div>
          </div>
        </Modal>
      )}

      {/* 窗口选择弹窗：打开/新建项目时，让用户选在当前窗口还是新窗口 */}
      {windowChoiceTarget && (
        <Modal overlayClassName="bg-black/40" overlayClose={false} onClose={() => setWindowChoiceTarget(null)}>
          <div className="bg-[var(--modal-fill)] rounded-[var(--radius-lg)] shadow-2xl p-6 w-[400px] flex flex-col gap-4">
            <p className="text-sm text-text-primary font-medium">{uiText("ui.ProjectPage.thisWindowAlreadyHasAProjectWhere")}</p>
            <div className="flex gap-3 justify-end">
              <button
                className="px-5 py-2 rounded-[var(--radius-lg)] text-text-secondary text-sm hover:bg-surface-hover transition-colors"
                onClick={async () => {
                  const t = windowChoiceTarget;
                  setWindowChoiceTarget(null);
                  await window.electronAPI.window.openProject(t.id, t.sid ?? undefined, t.init ?? false);
                }}
              >
                {uiText("ui.ProjectPage.openInNewWindow")}</button>
              <button
                className="px-5 py-2 rounded-[var(--radius-lg)] bg-accent text-text-inverse text-sm hover:bg-accent-hover transition-colors font-medium"
                onClick={() => {
                  const t = windowChoiceTarget;
                  setWindowChoiceTarget(null);
                  const params = new URLSearchParams();
                  if (t.sid) params.set("session", t.sid);
                  if (t.init) params.set("init", "1");
                  const qs = params.toString();
                  navigate(`/project/${t.id}${qs ? `?${qs}` : ""}`);
                }}
              >
                {uiText("ui.ProjectPage.openInThisWindow")}</button>
            </div>
          </div>
        </Modal>
      )}

      {/* 删除项目确认弹窗：与窗口选择弹窗同风格 */}
      {deleteTarget && (
        <Modal overlayClassName="bg-black/40" overlayClose={false} onClose={() => setDeleteTarget(null)}>
          <div className="bg-[var(--modal-fill)] rounded-[var(--radius-lg)] shadow-2xl p-6 w-[400px] flex flex-col gap-4">
            <p className="text-sm text-text-primary font-medium">{uiText("ui.ProjectPage.deleteThisProject")}</p>
            <p className="text-xs text-text-secondary">{uiText("ui.ProjectPage.moveTo")}{window.electronAPI?.platform === "darwin" ? uiText("ui.ProjectPage.trash") : uiText("ui.ProjectPage.recycleBin")}）</p>
            <div className="flex gap-3 justify-end">
              <button
                className="px-5 py-2 rounded-[var(--radius-lg)] text-text-secondary text-sm hover:bg-surface-hover transition-colors"
                onClick={() => setDeleteTarget(null)}
              >
                {uiText("common.cancel")}</button>
              <button
                className="px-5 py-2 rounded-[var(--radius-lg)] bg-danger text-white text-sm hover:opacity-90 transition-opacity font-medium"
                onClick={confirmDeleteProject}
              >
                {uiText("ui.AgentTemplateSettings.delete")}</button>
            </div>
          </div>
        </Modal>
      )}

      {showNewProject && (
        <NewProjectDialog
          onClose={() => setShowNewProject(false)}
          onCreated={(project, sessionId) => {
            setShowNewProject(false);
            if (projectId && projectId !== project.id) {
              setWindowChoiceTarget({ id: project.id, sid: sessionId, init: !!sessionId });
            } else {
              const params = new URLSearchParams();
              if (sessionId) {
                params.set("session", sessionId);
                params.set("init", "1");
              }
              navigate(`/project/${project.id}${sessionId ? `?${params.toString()}` : ""}`);
            }
          }}
        />
      )}
    </div>
    </AssetWorkspace>
  );
}
