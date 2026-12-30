import { Bot, Gauge, Layers, Sigma, UserRound, Wrench, type LucideIcon } from "lucide-react";
import { DialogCloseButton } from "./ui/DialogCloseButton";
import { useChatStore } from "../stores/chat-store";
import { formatNumber } from "../lib/locale-format";
import { uiText, useUiLocale } from "../lib/i18n";
import { useState, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { Modal } from "./ui/Modal";
import { formatTokenWindow, formatTokenCount } from "../lib/token-format";

/**
 * 会话统计弹窗。
 *
 * 两条硬约束（用户 2026-10-29）：
 * 1. **空会话也要有完整骨架**：没有数字就只显示数据项名称，不写 0、也不退化成「暂无数据」；
 * 2. **账户信息与会话分离**：余额与套餐额度统一由输入卡片的供应商账户入口展示。
 *
 * 费用估算已移除（那个数字既不是实付、也与账单对不上，摆在这里只会误导）。
 */

interface SessionStats {
  userMessages: number;
  assistantMessages: number;
  toolCalls: number;
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number };
  contextUsage?: { percent: number; tokens: number; contextWindow: number };
}

/** 一行「名称 —— 数值」：没有值就只留名称（空会话的形态） */
function Row({ label, value, title, emphasis = false, icon: Icon }: {
  label: string;
  value?: string;
  title?: string;
  emphasis?: boolean;
  icon?: LucideIcon;
}): JSX.Element {
  return (
    <div className="flex items-center justify-between gap-5" data-em-tooltip={value ? title : undefined}>
      <span className={`flex items-center gap-1.5 ${emphasis ? "font-semibold text-text-primary" : "text-text-secondary"}`}>
        {Icon && <Icon size={14} strokeWidth={1.75} className="shrink-0 text-text-muted" aria-hidden="true" />}
        {label}
      </span>
      {value ? <span className={`shrink-0 text-right text-text-primary tabular-nums ${emphasis ? "font-semibold" : "font-medium"}`}>{value}</span> : null}
    </div>
  );
}

export function SessionStatsPopup({ anchor, sessionId, projectPath, onClose, onCompress }: { anchor: HTMLButtonElement; sessionId: string; projectPath: string; onClose: () => void; onCompress?: () => void }) {
  useUiLocale();
  const panel = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<{left: number; bottom: number; maxHeight: number}>();
  const [stats, setStats] = useState<SessionStats | null>(null);
  const sessionMessages = useChatStore(state => state.messagesBySession[sessionId]);
  // Keep the original main-session metric: cache reads / all input, including cold starts.
  const cacheRate = useMemo(() => {
    let read = 0, input = 0, write = 0;
    for (const message of sessionMessages ?? []) {
      const usage = message.usage;
      read += usage?.cacheReadTokens ?? 0;
      input += usage?.inputTokens ?? 0;
      write += usage?.cacheWriteTokens ?? 0;
    }
    const total = read + input + write;
    return total > 0 ? ((read / total) * 100).toFixed(2) : null;
  }, [sessionMessages]);

  useEffect(() => {
    let cancelled = false;
    window.electronAPI.agent.sessionStats(sessionId, projectPath).then((data) => {
      if (cancelled || !data) return;
      setStats(data as unknown as SessionStats);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [sessionId, projectPath]);

  useLayoutEffect(() => {
    const update = () => {
      if (!panel.current) return;
      const rect = anchor.getBoundingClientRect();
      const width = panel.current.getBoundingClientRect().width;
      const left = Math.max(8, Math.min(rect.left + (rect.width - width) / 2, window.innerWidth - width - 8));
      const bottom = window.innerHeight - rect.top + 8;
      const maxHeight = Math.max(0, rect.top - 16);
      setPlacement((previous) => previous?.left === left && previous.bottom === bottom && previous.maxHeight === maxHeight
        ? previous : {left, bottom, maxHeight});
    };
    update();
    const resize = new ResizeObserver(update);
    resize.observe(anchor);
    if (panel.current) resize.observe(panel.current);
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      resize.disconnect();
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [anchor]);

  const fmtPct = (p: number) => p > 0 ? `${p.toFixed(2)}%` : "<0.01%";
  // 0 与「还没数据」在这里是同一种表达：留空，不写 0
  const count = (n: number | undefined) => (n ? formatNumber(n) : undefined);
  // Pi's raw total counts journal messages, including results and internal roles.
  // This roll-up describes the three displayed metrics, not journal rows.
  const activityTotal=stats ? stats.userMessages+stats.assistantMessages+stats.toolCalls : undefined;
  const tokens = (n: number | undefined) => (n ? formatTokenCount(n) : undefined);

  return (
    <Modal onClose={onClose}>
      <div ref={panel} aria-label={uiText("ui.SessionStatsPopup.sessionStatistics")}
        className="fixed w-max min-w-[min(200px,calc(100vw-16px))] max-w-[min(320px,calc(100vw-16px))] overflow-y-auto bg-[var(--modal-fill)] rounded-[var(--radius-lg)] px-3 pt-1 pb-2.5 shadow-2xl"
        style={placement ?? {visibility: "hidden"}}>
        <div className="flex items-center justify-between gap-5 mt-1 mb-2.5 session-stats-header">
          <h2 className="text-sm leading-6 font-medium text-text-primary">{uiText("ui.SessionStatsPopup.sessionStatistics")}</h2>
          <DialogCloseButton onClick={onClose} />
        </div>

        <div className="space-y-3 text-xs">
          <div className="space-y-1.5">
            <Row icon={UserRound} label={uiText("ui.SessionStatsPopup.userMessages")} value={count(stats?.userMessages)} />
            <Row icon={Bot} label={uiText("ui.SessionStatsPopup.aiResponses")} value={count(stats?.assistantMessages)} />
            <Row icon={Wrench} label={uiText("ui.SessionStatsPopup.toolCalls")} value={count(stats?.toolCalls)} />
            <Row icon={Sigma} label={uiText("ui.SessionStatsPopup.activityTotal")} value={count(activityTotal)} emphasis />
          </div>

          <div className="-mx-1.5 rounded-[var(--radius-lg)] bg-[var(--surface-inset)] px-1.5 py-2">
            <h3 className="mb-2 flex items-center gap-1.5 font-semibold text-text-primary">
              <Layers size={14} className="text-text-muted" aria-hidden="true" />
              {uiText("ui.SessionStatsPopup.tokenUsage")}
            </h3>
            <div className="space-y-1">
              <Row label={uiText("ui.SessionStatsPopup.input")} value={tokens(stats?.tokens.input)} />
              <Row label={uiText("ui.ChatPanel.output")} value={tokens(stats?.tokens.output)} />
              {!!stats?.tokens.cacheRead && <Row label={uiText("ui.SessionStatsPopup.cacheRead")} value={tokens(stats.tokens.cacheRead)} />}
              {!!stats?.tokens.cacheWrite && <Row label={uiText("ui.SessionStatsPopup.cacheWrite")} value={tokens(stats.tokens.cacheWrite)} />}
              <div className="pt-1">
                <Row label={uiText("ui.SessionStatsPopup.total")} value={tokens(stats?.tokens.total)} emphasis />
              </div>
            </div>
          </div>

          {stats?.contextUsage && (
            <div className="space-y-1">
              <h3 className="mb-2 flex items-center gap-1.5 font-semibold text-text-primary">
                <Gauge size={14} className="text-text-muted" aria-hidden="true" />
                {uiText("ui.SessionStatsPopup.contextUsage")}
              </h3>
              <Row label={uiText("ui.SessionStatsPopup.share")} value={fmtPct(stats.contextUsage.percent)} />
              <Row label={uiText("ui.SessionStatsPopup.used")} value={tokens(stats.contextUsage.tokens)} />
              <Row label={uiText("ui.SessionStatsPopup.limit")} value={formatTokenWindow(stats.contextUsage.contextWindow)} />
            </div>
          )}

          <div className="space-y-2">
            <Row
              label={uiText("ui.ChatInput.averageCacheHitRate").trim()}
              value={cacheRate !== null ? `${cacheRate}%` : undefined}
              title={uiText("ui.ChatInput.includesColdStartTurnsProviderCachesMay")}
            />
            {cacheRate !== null && (
              <div className="h-1 overflow-hidden rounded-full bg-[var(--surface-selected)]" aria-hidden="true">
                <div className="h-full rounded-full bg-accent" style={{ width: `${cacheRate}%` }} />
              </div>
            )}
          </div>

          {onCompress && (
            <button
              type="button"
              onClick={onCompress}
              className="session-stats-compress h-8 w-full rounded-[var(--radius-lg)] text-xs font-medium"
            >
              {uiText("ui.SessionStatsPopup.compactSession")}
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}
