import { NativeAiSettings } from "./NativeAiSettings";
import { thinkingLevelOptions } from "../../lib/thinking-options";
import { uiText, useUiLocale } from "../../lib/i18n";
import { useSettingsStore } from "../../stores/settings-store";
import { ProvidersManager } from "./ProviderSettings";
import { Select } from "../Select";
import { confirmFullAccess } from "../permission-confirmation";
import { WebCapabilityConfig } from "./WebCapabilityConfig";
import { useEnvironment } from "../env/useEnvironment";

// ── Chat Thinking Level Section ───────────────────────────────────────────────

/** 全局聊天思考等级:仅作为新聊天会话的初始默认,不控制 agent/task 委派 */
function ChatThinkingLevelSection(): JSX.Element {
  useUiLocale();
  const chatThinkingLevel = useSettingsStore((s) => s.chatThinkingLevel);
  const setChatThinkingLevel = useSettingsStore((s) => s.setChatThinkingLevel);

  return (
    <section>
      <h3 className="text-sm font-medium text-text-secondary mb-2">{uiText("ui.ProvidersTab.defaultThinkingLevelChat")}</h3>
      <div className="bg-surface-alt rounded-[var(--radius-lg)] px-4 py-3">
        <Select
          block
          value={chatThinkingLevel}
          onChange={setChatThinkingLevel}
          options={thinkingLevelOptions()}
         
        />
        <p className="text-[length:var(--text-2xs)] text-text-secondary mt-1.5">{uiText("ui.ProvidersTab.initialThinkingLevelForNewChatsAnd")}</p>
      </div>
    </section>
  );
}

/** 全局默认权限模式:仅作为新聊天会话的初始默认;输入条开关切换时同步更新此默认 */
function ChatPermissionModeSection(): JSX.Element {
  useUiLocale();
  const chatPermissionMode = useSettingsStore((s) => s.chatPermissionMode);
  const setChatPermissionMode = useSettingsStore((s) => s.setChatPermissionMode);
  const isWindows = window.electronAPI?.platform === "win32";
  const { report, checking, probeFailed } = useEnvironment({ enabled: isWindows });
  const sandbox = report?.items.find(item => item.id === "winSandbox");
  const sandboxAvailable = sandbox?.status === "ok";
  const standardLabel = isWindows && !sandboxAvailable
    ? uiText(checking ? "permission.windowsStandardChecking"
      : !report && !probeFailed ? "permission.windowsStandardUnchecked" : "permission.windowsStandardUnavailable")
    : uiText("ui.ProvidersTab.standardOsSandboxWorkspaceWritesAllowed");
  const handleChange = async (value: string): Promise<void> => {
    const mode = value as "readonly" | "standard" | "full";
    if (mode === "full" && chatPermissionMode !== "full" && !(await confirmFullAccess())) return;
    setChatPermissionMode(mode);
  };

  return (
    <section>
      <h3 className="text-sm font-medium text-text-secondary mb-2">{uiText("ui.ProvidersTab.defaultPermissionModeChat")}</h3>
      <div className="bg-surface-alt rounded-[var(--radius-lg)] px-4 py-3">
        <Select
          block
          value={chatPermissionMode}
          onChange={(v) => { void handleChange(v); }}
          options={[
            { value: "readonly", label: uiText("ui.ProvidersTab.readOnlyOrdinaryProjectContentExcludingCredentials") },
            { value: "standard", label: standardLabel },
            { value: "full", label: uiText("ui.ProvidersTab.fullAccessUnrestrictedOrdinaryFiles") },
          ]}
        />
        <p className="text-[length:var(--text-2xs)] text-text-secondary mt-1.5">{isWindows && !sandboxAvailable && chatPermissionMode === "standard"
          ? sandbox?.detail ?? uiText("permission.windowsStandardNeedsMxc")
          : uiText("ui.ProvidersTab.readOnlyAllowsOrdinaryProjectReadsExcluding")}</p>
      </div>
    </section>
  );
}

// ── Built-in Tools Section ────────────────────────────────────────────────────

function BuiltinToolsSection(): JSX.Element {
  useUiLocale();

  return (
    <section>
      <h3 className="text-sm font-medium text-text-secondary mb-2">{uiText("ui.ProvidersTab.modelCapabilities")}</h3>
      <div className="space-y-2">
        {/* 联网能力：搜索与抓取**共用同一个 Tavily Key**，因此收成一处填写。
            此前拆成「网页抓取 / 联网搜索」两行、各带一个同 keyId 的输入框——写的是同一处存储，
            用户既不知道该填哪个，也看不出两者共用一份凭据。字段与引导页同源（WebCapabilityConfig）。 */}
        <div className="bg-surface-alt rounded-[var(--radius-lg)] px-4 py-3">
          <div className="text-xs font-medium text-text-secondary">{uiText("ui.ProvidersTab.webAccess")}</div>
          <div className="text-[length:var(--text-2xs)] text-text-muted mt-0.5">
            {uiText("ui.ProvidersTab.searchTheWebAndReadPagesWith")}</div>
          <div className="mt-2">
            <WebCapabilityConfig />
          </div>
        </div>
      </div>
    </section>
  );
}

/** 模型设置:供应商管理 + 全局思考等级 + 模型能力增强。
 *  供应商的添加/编辑在独立弹窗中完成(ProviderFormDialog),本页始终是列表态。 */
export function ProvidersTab(): JSX.Element {
  return (
    <div className="space-y-5">
      <ProvidersManager />
      <ChatThinkingLevelSection />
      <ChatPermissionModeSection />
      <BuiltinToolsSection />
      <NativeAiSettings />
    </div>
  );
}
