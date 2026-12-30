import { LinkBrowser } from "./components/LinkBrowser";
import { MiBoWorkspaceRoot } from "./components/MiBoWorkspace";
import { MiBoMobilePairRequestModal } from "./components/settings/MiBoMobilePairRequestModal";
import { DialogCloseButton } from "./components/ui/DialogCloseButton";
import { ApplicationAboutDialog } from "./components/settings/AboutTab";
import { appMessage } from "./lib/i18n";
import { appText } from "./lib/i18n";
import { uiText, useUiLocale } from "./lib/i18n";
import { useState, useEffect } from "react";
import { HashRouter, Routes, Route } from "react-router-dom";
import { ProjectPage } from "./pages/ProjectPage";
import { OnboardingPage } from "./pages/OnboardingPage";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { MigrationIncomingModal } from "./components/device/MigrationIncomingModal";
import { PairRequestModal } from "./components/device/PairRequestModal";
import { ConfirmHost } from "./components/ui/ConfirmDialog";
import {CloseToTrayPrompt} from "./components/CloseToTrayPrompt";
import { MobilePairRequestModal } from "./components/device/MobilePairRequestModal";
import { ToastHost, toast } from "./components/ui/Toast";
import { PiExtensionPromptHost } from "./components/settings/PiExtensionPromptHost";
import { useSettingsStore } from "./stores/settings-store";
import { shouldToastExtensionError } from "./lib/pi-extension-error";
import { useTabStore, type Tab } from "./stores/tab-store";
import { useDelegationStore } from "./stores/delegation-store";

export function App(): JSX.Element {
  useUiLocale();
  const usageProvider = useSettingsStore(state => state.apiProviders?.current);
  useEffect(() => { if (usageProvider) window.electronAPI.provider.watchUsage(); }, [usageProvider]);
  useEffect(() => window.electronAPI.piExtension.onError((error) => {
    // 初始化阶段的扩展失败（加载/注册）每个会话都会重报一次，属于后台状态：只进「设置 → 插件 → 扩展」
    // 的红字，不在聊天里弹（MCP 提醒同一口径）。运行期钩子的失败仍然照弹。
    if (!shouldToastExtensionError(error.event)) return;
    toast(uiText("ui.App.piExtensionError", { v0: error.event, v1: appMessage(error.error) }));
  }), []);
  useEffect(() => window.electronAPI.piExtension.onNotice((notice) => toast(notice.message)), []);
  useEffect(() => window.electronAPI.scheduledTasks?.onNotice(({ title, body }) => toast(`${title} · ${body}`)), []);
  const [setupComplete, setSetupComplete] = useState(
    localStorage.getItem("easymint_setup_complete") === "true"
  );
  // 接收端迁移弹窗(全局监听,不依赖具体项目页)
  const [incomingTransfer, setIncomingTransfer] = useState<{ transferId: string; fromName: string; projectName: string; fileCount: number; totalSize: number; sessionCount: number } | null>(null);
  // 发送端迁移回执提示(接收端恢复完成/失败)
  const [receipt, setReceipt] = useState<{ ok: boolean; text: string } | null>(null);

  // Restore persisted settings (model list, API keys, etc.) on startup.
  // Also fall back to main-process setupComplete if localStorage was lost
  // (e.g. after Electron userData path change or cache clear).
  // settingsLoaded 到位前不渲染任何页面：dev 下渲染层跑在 http://localhost:端口，
  // localStorage 与打包版（file://）不是同一个域，那枚标记往往不存在——
  // 若先按 setupComplete=false 渲染，就会先闪一下引导页再被切走。
  // 初值沿用 localStorage：标记已在就无需等异步结果（打包版启动不白一下），只有“不知道”时才闸住。
  const [settingsLoaded, setSettingsLoaded] = useState(
    () => localStorage.getItem("easymint_setup_complete") === "true"
  );
  // 原生设置（供应商/模型/思考等级）首次投影完整后重取一次：启动首屏那次读取走的是
  // 「文件降级视图」（模型运行时尚未建立），缺的是运行时才发现的内置 provider 与动态模型。
  // 必须排在下面那次 loadFromElectron **之前**建立订阅，否则广播可能早于订阅而漏收。
  useEffect(() => window.electronAPI.settings.onNativeReady?.(() => {
    void useSettingsStore.getState().loadFromElectron().catch(() => { /* 重取失败保留降级结果 */ });
  }), []);

  useEffect(() => {
    useSettingsStore.getState().loadFromElectron()
      .then(() => {
        const fromMain = useSettingsStore.getState().setupComplete;
        if (fromMain && !setupComplete) {
          localStorage.setItem("easymint_setup_complete", "true");
          setSetupComplete(true);
        }
      })
      .catch((e: unknown) => {
        // 读取失败不能把界面卡在启动态：按“未完成设置”处理，交给引导页
        console.error("[App] 加载设置失败:", e);
      })
      .finally(() => setSettingsLoaded(true));
  }, []);

  // 委派/shell 状态全局订阅(App 常驻)——不能只在 ChatPanel 订阅:
  // 所有 tab 关闭时无订阅者,广播无人接收,store 残留旧状态,重开 tab 显示假活跃。
  // store 存全量(带 sessionId),组件按会话过滤。
  useEffect(() => {
    const off1 = window.electronAPI.agent.onDelegationCount((data) => {
      useDelegationStore.getState().setAgentTasks(data.tasks);
    });
    const off2 = window.electronAPI.agent.onShellCount((data) => {
      useDelegationStore.getState().setShellTasks(data);
    });
    // 刷新后广播不重播（主进程只在状态变化时发）——挂载时主动拉取一次快照。
    // 订阅先建立、拉取后到：快照作为初始值，随后到达的事件覆盖它（事件为权威）。
    void window.electronAPI.agent.getRunningState().then((s) => {
      useDelegationStore.getState().setAgentTasks(s.delegations.tasks);
      useDelegationStore.getState().setShellTasks(s.shells);
    }).catch((e) => { console.error("[app] 拉取运行态快照失败:", e); });
    return () => { off1(); off2(); };
  }, []);

  // 从主进程恢复 tab 状态（macOS 合盖 GPU 恢复时 localStorage 不可靠）
  useEffect(() => {
    const restore = async () => {
      try {
        // 新窗口不恢复旧窗口的标签页（URL 参数 fresh=1 标记）
        const hashQuery = window.location.hash.split("?")[1] || "";
        if (new URLSearchParams(hashQuery).get("fresh") === "1") {
          ensureDefaultTab();
          return;
        }
        const backup = await window.electronAPI?.tab?.restore?.();
        if (backup?.tabs?.length) {
          const store = useTabStore.getState();
          if (store.tabs.length === 0) {
            backup.tabs.forEach((t) => store.openTab(t as Tab));
            if (backup.activeTabId) store.setActiveTab(backup.activeTabId);
          }
        }
        // restore 后仍无 tab → 建初始空会话 tab(打开 EM = 聊天页,tab 条隐藏,发送后显示)
        ensureDefaultTab();
      } catch { /* ignore */ }
    };
    restore();
  }, []);

  // 打开 EM 无任何 tab 时,自动建一个"新会话"空 tab(与点新建会话一致,仅 tab 条隐藏)
  function ensureDefaultTab(): void {
    if (useTabStore.getState().tabs.length === 0) {
      useTabStore.getState().openTab({ id: `new-${Date.now()}`, type: "chat", title: uiText("ui.App.newSession"), titleKey: "ui.App.newSession" });
    }
  }

  useEffect(() => {
    const handler = () => setSetupComplete(true);
    window.addEventListener("easymint-setup-complete", handler);
    return () => window.removeEventListener("easymint-setup-complete", handler);
  }, []);

  // 接收端迁移弹窗事件订阅
  useEffect(() => {
    const unsubIncoming = window.electronAPI.migration.onIncoming((d) => {
      setIncomingTransfer(d);
    });
    return () => { unsubIncoming(); };
  }, []);

  // 发送端迁移回执订阅(接收端恢复完成 → 提示)
  useEffect(() => {
    const unsubReceipt = window.electronAPI.migration.onReceipt((d) => {
      setReceipt({
        ok: d.ok,
        text: d.ok
          ? uiText("ui.App.transferCompleteRestoredOnTheTargetDevice", { v0: d.projectName ?? "", v1: d.projectPath ?? "" })
          : uiText("ui.App.transferFailed", { v0: (d.failures && d.failures.length > 0 ? d.failures.join("；") : uiText("ui.extra.receiveRestoreFailed")) }),
      });
      setTimeout(() => setReceipt(null), 8000);
    });
    return () => { unsubReceipt(); };
  }, []);

  // 接收端迁移完成订阅 → 显示迁移完成卡片(模板文案 + 复制,用户粘贴发送给 Mint)
  const [migrateDone, setMigrateDone] = useState<{ projectName: string; projectPath: string; originPath: string; fromName: string; sessionRestoredCount: number } | null>(null);
  useEffect(() => {
    const unsubCompleted = window.electronAPI.migration.onCompleted((d) => {
      setMigrateDone(d);
    });
    return () => { unsubCompleted(); };
  }, []);

  // Windows 防火墙放行提示(项目迁移/连接手机,各通道一次,可关闭)
  const [firewallHint, setFirewallHint] = useState<number | null>(null);
  useEffect(() => {
    return window.electronAPI.onFirewallHint(({ port }) => setFirewallHint(port));
  }, []);
  useEffect(() => {
    if (firewallHint === null) return;
    const timer = window.setTimeout(() => setFirewallHint(null), 8000);
    return () => window.clearTimeout(timer);
  }, [firewallHint]);

  return (
    <ErrorBoundary>
      <div id="app-shell">
        <MiBoWorkspaceRoot><HashRouter>
          {!settingsLoaded ? null : !setupComplete ? (
            <Routes>
              <Route path="*" element={<OnboardingPage />} />
            </Routes>
          ) : (
            <Routes>
              <Route path="/" element={<ProjectPage />} />
              <Route path="/project/:projectId" element={<ProjectPage />} />
            </Routes>
          )}
        </HashRouter></MiBoWorkspaceRoot>
        <LinkBrowser />
        <MiBoMobilePairRequestModal />
        {/* 配对请求弹窗(全局,接收端确认) */}
        <PairRequestModal />
        {/* 手机（App / 浏览器）配对请求：窗口级弹窗，面板关着也能确认 */}
        <MobilePairRequestModal />
        {/* 全局确认框与轻提示（替换 window.confirm / window.alert 的系统弹窗） */}
        <ConfirmHost />
        <ApplicationAboutDialog />
        <CloseToTrayPrompt />
        <PiExtensionPromptHost />
        <ToastHost />
        {/* 迁移回执提示(发送端,3-5s 自动消失)。无描边:靠投影 + 底色分层;
            失败态保留 danger 描边——危险语义元素的描边按约定不参与去边框 */}
        {receipt && (
          <div className={`fixed bottom-6 left-1/2 -translate-x-1/2 z-toast px-4 py-2.5 rounded-[var(--radius-lg)] shadow-lg text-sm modal-card ${receipt.ok ? "bg-surface-alt text-text-primary" : "bg-surface-alt border border-danger-border text-danger"}`}>
            {appText(receipt.text)}
          </div>
        )}
        {/* 迁移完成卡片(接收端):模板文案 + 复制,用户粘贴发送给 Mint 对齐上下文 */}
        {migrateDone && (
          <div className="no-drag fixed inset-0 z-dialog bg-black/40 flex items-center justify-center modal-overlay" onMouseDown={() => setMigrateDone(null)}>
            <div className="bg-[var(--modal-fill)] rounded-[var(--radius-lg)] shadow-2xl modal-card overflow-hidden flex flex-col" style={{ width: 520, maxHeight: "85vh" }} onMouseDown={(e) => e.stopPropagation()}>
              <div className="flex items-center justify-between px-5 pt-4 pb-2 shrink-0 bg-[var(--color-surface-alt)]">
                <h2 className="text-sm font-semibold text-text-primary">{uiText("ui.App.transferComplete")}</h2>
                <DialogCloseButton onClick={() => setMigrateDone(null)} />
              </div>
              <div className="px-5 py-2 text-xs text-text-secondary">
                {uiText("ui.App.projectRestored", { name: migrateDone.projectName, path: migrateDone.projectPath, sessions: migrateDone.sessionRestoredCount > 0 ? uiText("ui.App.sessionsRestored", { v0: migrateDone.sessionRestoredCount }) : "" })}</div>
              <div className="px-5 py-2 flex-1 overflow-y-auto">
                {/* 通知正文:普通文本(div+pre-wrap 保换行)——不是代码块,不用 pre 的等宽/边框外观 */}
                <div className="whitespace-pre-wrap select-text text-xs leading-relaxed text-text-primary">
{`【环境变更通知】

本项目已经迁移到另一台电脑，会话记录${migrateDone.sessionRestoredCount > 0 ? "（" + migrateDone.sessionRestoredCount + " 个）" : ""}与项目文件已完整迁移。

原开发设备的会话历史、项目文件（docs/源码/配置）
都已同步到当前这台电脑。你现在所在的这台电脑，就是迁移的目标设备。

注意事项：
1. 项目路径已变更为 ${migrateDone.projectPath}——记忆中旧路径（${migrateDone.originPath}）已失效，读写以新路径为准
2. 原 git 仓库未迁移，需重新 git init；如有远程仓库（GitHub 等），重新配置 remote origin
3. 结合项目文件和实际运行结果核对进度
4. 平台差异：换行符/可执行权限/包管理器/工具链按本机环境
5. 建议先读一遍项目结构（README/docs），确认环境后再继续`}
                </div>
              </div>
              <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-border shrink-0">
                <button className="px-4 py-1.5 rounded-[var(--radius-lg)] text-text-secondary hover:bg-surface-hover transition-colors text-sm" onClick={() => setMigrateDone(null)}>
                  {uiText("common.close")}</button>
                <button
                  className="px-5 py-1.5 rounded-[var(--radius-lg)] bg-accent text-text-inverse hover:bg-accent-hover transition-colors text-sm font-medium"
                  onClick={async () => {
                    const text = `【环境变更通知】

本项目已经迁移到另一台电脑，会话记录${migrateDone.sessionRestoredCount > 0 ? "（" + migrateDone.sessionRestoredCount + " 个）" : ""}与项目文件已完整迁移。

原开发设备的会话历史、项目文件（docs/源码/配置）
都已同步到当前这台电脑。你现在所在的这台电脑，就是迁移的目标设备。

注意事项：
1. 项目路径已变更为 ${migrateDone.projectPath}——记忆中旧路径（${migrateDone.originPath}）已失效，读写以新路径为准
2. 原 git 仓库未迁移，需重新 git init；如有远程仓库（GitHub 等），重新配置 remote origin
3. 结合项目文件和实际运行结果核对进度
4. 平台差异：换行符/可执行权限/包管理器/工具链按本机环境
5. 建议先读一遍项目结构（README/docs），确认环境后再继续`;
                    await navigator.clipboard.writeText(text).catch(() => {});
                    setMigrateDone(null);
                  }}
                >
                  {uiText("ui.App.copyAndClose")}</button>
              </div>
            </div>
          </div>
        )}
        {/* Windows 防火墙放行提示(项目迁移/连接手机端口,各通道一次) */}
        {firewallHint !== null && (
          <div role="status" className="no-drag fixed top-3 left-1/2 -translate-x-1/2 z-toast flex items-center gap-2 px-3 py-2 rounded-[var(--radius-lg)] bg-surface-alt shadow-lg text-xs text-text-primary">
            <span>{uiText("ui.App.projectTransfersAndPhoneConnectionsRequireWindows")}{firewallHint}{uiText("ui.App.selectPrivateNetworksAndAllowAccessWhen")}</span>
            <DialogCloseButton onClick={() => setFirewallHint(null)} />
          </div>
        )}
        {/* 接收端迁移确认弹窗(全应用层) */}
        <MigrationIncomingModal
          incoming={incomingTransfer}
          onClose={() => setIncomingTransfer(null)}
          onAccept={async (transferId, targetPath) => {
            const r = await window.electronAPI.migration.accept(transferId, targetPath);
            return r;
          }}
          onReject={async (transferId) => {
            await window.electronAPI.migration.reject(transferId);
            setIncomingTransfer(null);
          }}
        />
      </div>
    </ErrorBoundary>
  );
}
