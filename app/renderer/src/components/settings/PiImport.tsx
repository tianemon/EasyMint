import { PiImportDialog } from "./PiImportDialog";
import { uiText, useUiLocale } from "../../lib/i18n";
import { useEffect, useState } from "react";
import type { PiImportSummary } from "@shared/pi-config-import";
import { toast } from "../ui/Toast";

/**
 * pi 配置导入——共享流程 + 两个宿主（2026-09-21 重构，用户拍板布点）：
 *  - 引导页 Step 2：进入即零 IO 探测，命中渲染内嵌卡片（PiImportCard）
 *  - 设置页与引导页共用选择、复核、应用和结果视图。
 * 旧的「供应商设置页顶部」挂载已摘除——导入内容含会话与项目，放供应商区语义偏窄。
 *
 * 检测与导入永不写入 pi 侧文件；导入是一次性复制（事务 + 备份，见主进程 pi-config-import）。
 */

/**
 * Step 2「就绪即自动离开」是否放行（纯函数——这段时序历史上改坏过多次，测试锚定）。
 *  - pi 检测未落定 → 不放（先记账，落定后重放）
 *  - 命中且未导入完成 → 不放：导入入口在本步，自动跳过去等于把选项收走；
 *    跳过只由用户点「下一步」或导入完成触发（用户拍板：不锁定）
 *  - 未命中 / 已导入 → 放行（未命中 = Step 2 保持纯过场原行为，2026-09-15 定位不变）
 */
export function envAutoAdvanceAllowed(piProbe: "pending" | "hit" | "miss", piImported: boolean): boolean {
  if (piProbe === "pending") return false;
  if (piProbe === "hit" && !piImported) return false;
  return true;
}

/**
 * 用户手动离开 Step 2（点「下一步」跳过导入）后，返回重挂时还要不要「就绪即自动离开」。
 * 命中 pi 且未导入 → 收走：跳过是用户的显式决定，返回时 EnvPanel 走普通态
 * （显示依赖状态），pi 卡片仍在可导入；留着的话 onReady 每次都发、每次被门控拦，
 * 行为对但路径绕。未命中 / 已导入 → 保持既有语义（miss 放行、导入完成路径自会收走）。
 */
export function manualSkipDropsAutoAdvance(piProbe: "pending" | "hit" | "miss", piImported: boolean): boolean {
  return piProbe === "hit" && !piImported;
}

function usePiImportRun(onSuccess?: (summary: PiImportSummary) => void) {
  const [source, setSource] = useState<string | null>(null);
  const [result, setResult] = useState("");
  const run = async (choose = false) => {
    const picked = choose ? await window.electronAPI.dialog.openDirectory() : "";
    if (choose && !picked) return;
    setSource(picked || "");
  };
  const dialog =
    source === null ? null : (
      <PiImportDialog
        source={source || undefined}
        close={(summary) => {
          setSource(null);
          if (!summary) return;
          const text = uiText("piTransfer.completed", {
            n: summary.entries?.filter((e) => e.action !== "skip").length ?? 0,
          });
          setResult(text);
          toast(text);
          onSuccess?.(summary);
        }}
      />
    );
  return { busy: source !== null, result, run, dialog };
}

export function PiImportCard({ onImported }: { onImported?: () => void }): JSX.Element {
  useUiLocale();
  const { busy, result, run, dialog } = usePiImportRun(() => onImported?.());
  return (
    <div className="rounded-[var(--radius-lg)] bg-surface-alt p-4 space-y-2">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-sm text-text-primary font-medium">{uiText("ui.PiImport.localPiSettingsDetected")}</div>
          <p className="text-xs text-text-secondary mt-0.5">
            {uiText("ui.PiImport.importNativePiProvidersMcpServersSessions")}
          </p>
        </div>
        <div className="flex gap-2 shrink-0">
          <button
            type="button"
            className="text-xs text-text-secondary em-hover-control transition-all"
            disabled={busy}
            onClick={() => void run(true)}
          >
            {uiText("ui.PiImport.chooseDirectory")}
          </button>
          <button
            type="button"
            className="btn-accent px-3 py-1.5 rounded-[var(--radius-lg)] text-xs font-medium"
            disabled={busy}
            onClick={() => void run()}
          >
            {busy ? uiText("ui.PiImport.importing") : uiText("ui.PiImport.importPiSettings")}
          </button>
        </div>
      </div>
      {dialog}
      {result && <p className="text-xs text-text-secondary leading-relaxed">{result}</p>}
    </div>
  );
}

/**
 * 设置页·通用页宿主：手动触发检测（用户拍板属于手动触发，不随页面挂载自动弹）。
 */
export function PiImportSection(): JSX.Element {
  useUiLocale();
  const { busy, result, run, dialog } = usePiImportRun();
  // 升级合并同供应商多账号的遗留提示（一次性，只在升级备份里还有未选账号时有值）
  const [duplicateAccounts, setDuplicateAccounts] = useState(0);
  useEffect(() => {
    let active = true;
    window.electronAPI.settings
      .get()
      .then((s) => {
        if (active) setDuplicateAccounts(s.nativeConfigMigration?.duplicateConfigIds.length ?? 0);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);
  return (
    <section>
      <h3 className="text-sm font-medium text-text-secondary mb-2">{uiText("ui.PiImport.nativePiSettings")}</h3>
      <div className="bg-surface-alt rounded-[var(--radius-lg)] px-4 py-3">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h4 className="text-xs font-medium text-text-secondary">{uiText("ui.PiImport.importFromPi")}</h4>
            <p className="text-[length:var(--text-11)] text-text-secondary mt-0.5">
              {uiText("ui.PiImport.detectLocalPiSettingsAndSessionsThen")}
            </p>
          </div>
          <div className="flex gap-1.5 shrink-0">
            <button type="button" className="settings-action" disabled={busy} onClick={() => void run(true)}>
              {uiText("ui.PiImport.chooseDirectory")}
            </button>
            <button
              type="button"
              data-pi-detect="true"
              className="px-3 py-1.5 rounded-[var(--radius-lg)] btn-accent text-xs font-medium"
              disabled={busy}
              onClick={() => void run()}
            >
              {busy ? uiText("ui.PiImport.processing") : uiText("ui.PiImport.detect")}
            </button>
          </div>
        </div>
        {duplicateAccounts > 0 && (
          <p className="text-[length:var(--text-11)] text-text-muted mt-2">
            {uiText("ui.PiImport.theUpgradeMergedAccountsForTheSame")}
            {duplicateAccounts} {uiText("ui.PiImport.unselectedAccountsAreSavedInUpgradeBackups")}
          </p>
        )}
        {dialog}
        {result && <p className="text-[length:var(--text-11)] text-text-secondary mt-2 leading-relaxed">{result}</p>}
      </div>
    </section>
  );
}
