import { resetOnboardingProgress } from "../../lib/onboarding-progress";
import { appText } from "../../lib/i18n";
import { useTranslation } from "react-i18next";
import "../../lib/i18n";
import { useEffect, useState } from "react";
import { ArrowDownToLine, CircleAlert, CircleCheck, LoaderCircle } from "lucide-react";
import { Modal } from "../ui/Modal";
import { DialogCloseButton } from "../ui/DialogCloseButton";
import { confirmDialog } from "../ui/ConfirmDialog";
import { useThemeStore } from "../../stores/theme-store";

function formatMB(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export interface UpdateStatusState {
  status: string; version?: string; percent?: number; transferred?: number; totalSize?: number;
  /** 仅在 status === "error" 时有值：失败原因原文（供排查，不替代人话文案） */
  errorMessage?: string;
  /** 失败出在哪个阶段（主进程按是否已进过下载阶段判定） */
  errorPhase?: "check" | "download";
}

/** 关于:版本号 + 更新检测 + 开源链接 */
export function AboutTab(): JSX.Element {
  const { t } = useTranslation();
  const downloadManually = window.electronAPI?.platform === "linux";
  const isDark = useThemeStore((s) => s.effective) === "dark";
  const [appVersion, setAppVersion] = useState("");

  useEffect(() => {
    window.electronAPI?.app?.getVersion?.().then((v) => setAppVersion(v)).catch(() => {});
  }, []);

  /** 重跑初始设置，并在返回工作台后重播新建项目蒙版。 */
  const handleRerunOnboarding = async () => {
    const ok = await confirmDialog({
      title: t("about.rerunOnboarding"),
      message: t("about.rerunMessage"),
      confirmText: t("about.rerun"),
    });
    if (!ok) return;
    await resetOnboardingProgress((value) => window.electronAPI.settings.set("setupComplete", value));
    window.location.reload();
  };

  return (
    <div className="flex flex-col items-center justify-center py-12 space-y-6">
      {/* 应用图标：跟随主题取亮/暗版（与 Dock 图标同一套素材 appicon-{light,dark}.png，
          形状口径一致（自带圆角）；不再固定用亮色版的 icon.png */}
      <img src={isDark ? "./appicon-dark.png" : "./appicon-light.png"} className="w-20 h-20 mb-2" />
      <div className="text-center">
        <h2 className="text-2xl font-bold text-text-primary">EasyMint</h2>
        <p className="text-sm text-text-secondary mt-1">{t("about.tagline")}</p>
      </div>

      <div className="flex items-center gap-2 text-sm">
        <span className="text-text-primary font-medium">v{appVersion || "..."}</span>
        <button
          type="button"
          className="w-5 h-5 flex items-center justify-center text-text-secondary hover:text-accent transition-colors"
          aria-label={t(downloadManually ? "about.releaseDownloads" : "about.checkUpdates")}
          data-em-tooltip={downloadManually ? t("about.releaseDownloads") : undefined}
          onClick={openUpdateDialog}
        >
          <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M23 4v6h-6"/><path d="M1 20v-6h6"/><path d="M3.51 9a9 9 0 0114.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0020.49 15"/>
          </svg>
        </button>
      </div>

      <div className="flex items-center gap-2 text-sm">
        <span className="text-text-secondary">{t("about.repository")}</span>
        <a
          href="https://github.com/tianemon/EasyMint"
          target="_blank"
          rel="noopener noreferrer"
          className="text-accent hover:underline"
        >
          github.com/tianemon/EasyMint
        </a>
      </div>

      <div className="flex flex-col items-center gap-2 text-sm">
        <span className="text-text-secondary">{t("about.contact")}</span>
        <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1">
          <a
            href="mailto:811978297@qq.com"
            target="_blank"
            rel="noopener noreferrer"
            className="text-accent hover:underline"
          >
            811978297@qq.com
          </a>
          <span className="text-text-muted">·</span>
          <a
            href="mailto:th811978291@gmail.com"
            target="_blank"
            rel="noopener noreferrer"
            className="text-accent hover:underline"
          >
            th811978291@gmail.com
          </a>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <span className="text-text-secondary">{t("about.qqGroup")}</span>
          <span className="text-text-primary select-all">730870205</span>
        </div>
      </div>

      <div className="text-xs text-text-muted space-x-4">
        <span>Electron · React · TypeScript</span>
        <span>Pi Agent SDK</span>
      </div>

      <button
        type="button"
        className="settings-action"
        onClick={handleRerunOnboarding}
      >
        {t("about.rerunOnboarding")}
      </button>
    </div>
  );
}

const checkUpdatesEvent = "em:check-app-updates";

function openUpdateDialog() {
  window.dispatchEvent(new Event(checkUpdatesEvent));
}

function UpdateStrip({ update, onRetry }: { update: UpdateStatusState; onRetry: () => void }) {
  const { t } = useTranslation();
  const { status, version, transferred, totalSize, errorPhase, errorMessage } = update;
  const percent = Math.min(100, Math.max(0, update.percent ?? 0));
  const downloading = status === "downloading";
  const ready = status === "downloaded";
  const failed = status === "error";
  const Icon = failed ? CircleAlert : ready || status === "no-update" ? CircleCheck
    : downloading ? ArrowDownToLine : LoaderCircle;

  function statusText() {
    switch (status) {
      case "no-update": return t("about.latest");
      case "available": return t("about.available", { version });
      case "downloading": return t("about.downloading", { version, percent });
      case "downloaded": return t("about.updateReady");
      case "error": return t(errorPhase === "download" ? "about.downloadFailed" : "about.checkFailed");
      default: return t("about.checking");
    }
  }

  return (
    <div className="flex items-center gap-4 py-5 ps-5 pe-12">
      <div className="grid size-10 shrink-0 place-items-center rounded-full bg-surface-alt">
        <Icon size={21} aria-hidden="true" className={failed ? "text-danger" : Icon === LoaderCircle ? "motion-safe:animate-spin text-text-primary" : "text-text-primary"} />
      </div>
      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <h2 className="text-sm font-semibold text-text-primary">EasyMint</h2>
          {downloading && transferred != null && totalSize != null && totalSize > 0 &&
            <span className="text-xs tabular-nums text-text-secondary">{formatMB(transferred)} / {formatMB(totalSize)}</span>}
        </div>
        <p role="status" className="text-xs text-text-secondary tabular-nums">{statusText()}</p>
        {(downloading || ready) && (
          <div role="progressbar" aria-label={t("about.checkUpdates")} aria-valuenow={ready ? 100 : percent}
            className="h-1.5 overflow-hidden rounded-full bg-surface-hover">
            <div className="h-full rounded-full bg-accent motion-safe:transition-[width]" style={{ width: `${ready ? 100 : percent}%` }} />
          </div>
        )}
        {failed && errorMessage && (
          <p className="max-h-20 overflow-y-auto break-all text-xs text-text-muted select-text">{appText(errorMessage)}</p>
        )}
      </div>
      {failed && <button type="button" className="settings-action shrink-0" onClick={onRetry}>{t("about.retry")}</button>}
      {ready && <button type="button" className="settings-action btn-accent" onClick={() => window.electronAPI.app.installUpdate()}>
        {t("about.restart", { version })}
      </button>}
    </div>
  );
}

export function ApplicationAboutDialog() {
  const { t } = useTranslation();
  const [view, setView] = useState<"about" | "update">();
  const [update, setUpdate] = useState<UpdateStatusState>({ status: "idle" });
  const close = () => setView(undefined);

  useEffect(() => {
    const api = window.electronAPI?.app;
    // Keep listening while closed. A check during an existing download gets no new start event.
    const offStatus = api?.onUpdateStatus?.(data => {
      setUpdate(data);
      if (data.status === "idle") setView(current => current === "update" ? undefined : current);
    });
    function check() {
      setView("update");
      setUpdate(current => ["available", "downloading", "downloaded"].includes(current.status)
        ? current : { status: "checking" });
      api?.checkUpdate?.().catch(() => setUpdate({ status: "error", errorPhase: "check" }));
    }
    const offMenu = window.electronAPI?.win?.onShowAbout?.(checkUpdates => {
      if (checkUpdates) check();
      else setView("about");
    });
    window.addEventListener(checkUpdatesEvent, check);
    return () => {
      offStatus?.();
      offMenu?.();
      window.removeEventListener(checkUpdatesEvent, check);
    };
  }, []);

  if (!view) return null;
  const about = view === "about";
  return (
    <Modal key={view} onClose={close} overlayClassName="bg-black/40">
      <div role="dialog" aria-modal="true" aria-label={t(about ? "menu.about" : "about.checkUpdates")}
        className="modal-card relative max-h-[85vh] max-w-[92vw] overflow-y-auto rounded-[var(--radius-xl)] bg-[var(--modal-fill)] shadow-xl"
        style={{ width: about ? 440 : 480 }}>
        <div className="absolute top-3 right-3"><DialogCloseButton onClick={close} /></div>
        {about ? <div className="px-6"><AboutTab /></div> : <UpdateStrip update={update} onRetry={openUpdateDialog} />}
      </div>
    </Modal>
  );
}
