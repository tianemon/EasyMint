import { NativeAiSettings } from "./NativeAiSettings";
import { uiText, useUiLocale } from "../../lib/i18n";
import { ProvidersManager } from "./ProviderSettings";
import { WebCapabilityConfig } from "./WebCapabilityConfig";

// ── Built-in Tools Section ────────────────────────────────────────────────────

function BuiltinToolsSection(): JSX.Element {
  useUiLocale();

  return (
    <section>
      <h3 className="text-sm font-medium text-text-secondary mb-2">{uiText("ui.ProvidersTab.modelCapabilities")}</h3>
      <div className="space-y-2">
        <div className="bg-surface-alt rounded-[var(--radius-lg)] px-4 py-3">
          <div className="text-xs font-medium text-text-secondary">{uiText("ui.ProvidersTab.webAccess")}</div>
          <div className="text-[length:var(--text-2xs)] text-text-muted mt-0.5">
            {uiText("ui.ProvidersTab.chooseOneWebService")}</div>
          <div className="mt-2">
            <WebCapabilityConfig />
          </div>
        </div>
      </div>
    </section>
  );
}

/** 模型设置:供应商管理 + 模型能力增强。
 *  供应商的添加/编辑在独立弹窗中完成(ProviderFormDialog),本页始终是列表态。 */
export function ProvidersTab(): JSX.Element {
  return (
    <div className="em-flat-settings space-y-5">
      <ProvidersManager />
      <NativeAiSettings>
        <BuiltinToolsSection />
      </NativeAiSettings>
    </div>
  );
}
