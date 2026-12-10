import { useCallback, useEffect, useState } from "react";
import type { MiBoMobilePairRequest } from "@shared/mibo-runtime";
import { appText, uiText, useUiLocale } from "../../lib/i18n";
import { Modal } from "../ui/Modal";

/**
 * 手机接入 MiBo 的确认弹窗：窗口级，设置面板关着也能确认。
 *
 * 与 `MobilePairRequestModal` 同一个理由：手机扫码那一刻用户的眼睛在**手机上**，
 * 回到电脑只为点一下；请求只有 90 秒寿命，内联在「MiBo 设置 → 设备」面板里，
 * 面板被关掉或滚出视口时它等于不存在。
 *
 * 弹窗不响应遮罩点击（overlayClose=false）：配对是授权动作，误触关闭应等价于拒绝。
 */
export function MiBoMobilePairRequestModal(): JSX.Element | null {
  useUiLocale();
  const api = window.electronAPI?.mintBot;
  // preload 与 renderer 版本不同步时（改了 preload 但没重启 Electron）不要整页抛错：
  // 缺这两个 API 就当作「这条通道还没接上」，静默不工作。
  const available = typeof api?.pendingMobilePairs === 'function' && typeof api?.onMobilePairRequest === 'function';
  const [pending, setPending] = useState<MiBoMobilePairRequest[]>([]);
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async (): Promise<void> => {
    if (!available) return;
    try {
      setPending(await api!.pendingMobilePairs());
    } catch {
      // 主进程暂时不可用（MiBo 模块没起来）：保留上一次结果，别把用户正在看的请求抹掉
    }
  }, [api, available]);

  useEffect(() => {
    if (!available) return;
    void load();
    return api!.onMobilePairRequest(() => void load());
  }, [api, available, load]);

  // 只有存在请求时才走秒：既显示剩余时间，也能在主进程尚未回收时把过期项从视图里摘掉
  useEffect(() => {
    if (pending.length === 0) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [pending.length]);

  if (!available) {
    // 版本不同步时不崩，但要留痕：否则「扫码后电脑不弹确认框」会被误判成主进程没收到请求
    console.warn("[MiBo] preload 未提供手机配对 API，确认框不可用——重启 Electron 后再试");
    return null;
  }
  const live = pending.filter((item) => item.expiresAt > now);
  if (live.length === 0) return null;
  const current = live[0]!;
  const secondsLeft = Math.max(0, Math.ceil((current.expiresAt - now) / 1000));

  const finish = async (accept: boolean): Promise<void> => {
    setBusy(true);
    setError("");
    try {
      const result = accept
        ? await window.electronAPI.mintBot.acceptMobilePair(current.requestId)
        : await window.electronAPI.mintBot.rejectMobilePair(current.requestId);
      if (!result.ok) setError(uiText("ui.MobileWebTab.expired"));
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e ?? ""));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal tier="dialog" overlayClassName="bg-black/40 modal-overlay" overlayClose={false}
      onClose={() => void finish(false)}>
      <div className="bg-[var(--modal-fill)] rounded-[var(--radius-lg)] shadow-2xl modal-card overflow-hidden" style={{ width: 380 }}>
        <div className="px-6 pt-5 pb-2 bg-[var(--color-surface-alt)]">
          <h2 className="text-base font-semibold text-text-primary">{uiText("mintbot.mobilePairingRequest")}</h2>
        </div>

        <div className="px-6 py-4">
          <div className="text-xs text-text-secondary">{uiText("mintbot.mobilePairingDevice")}</div>
          <div className="text-sm font-medium text-text-primary break-all">{current.deviceName}</div>
          <div className="text-xs text-text-secondary mt-3">{uiText("mintbot.mobilePairingHost")}</div>
          <div className="font-mono text-sm text-text-primary break-all select-text">{current.host}</div>
          <div className="text-[length:var(--text-2xs)] text-text-muted mt-3">
            {uiText("ui.MobileWebTab.pendingExpires", { v0: secondsLeft })}
          </div>
          {live.length > 1 && (
            <div className="text-[length:var(--text-2xs)] text-text-muted mt-1">
              {uiText("ui.MobileWebTab.pairRequestMore", { v0: live.length - 1 })}
            </div>
          )}
          {error && <div className="text-[length:var(--text-11)] text-danger mt-2">{appText(error)}</div>}
        </div>

        <div className="flex items-center justify-end gap-2 px-6 py-4 border-t border-border">
          <button type="button" disabled={busy}
            className="px-4 py-1.5 rounded-[var(--radius-lg)] text-text-secondary hover:bg-surface-hover transition-colors text-sm"
            onClick={() => void finish(false)}>
            {uiText("mintbot.mobilePairingDeny")}
          </button>
          <button type="button" disabled={busy}
            className="px-5 py-1.5 rounded-[var(--radius-lg)] btn-accent text-sm font-medium"
            onClick={() => void finish(true)}>
            {uiText("mintbot.mobilePairingAllow")}
          </button>
        </div>
      </div>
    </Modal>
  );
}
