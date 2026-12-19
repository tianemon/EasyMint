import { Gauge, X } from "lucide-react";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useSettingsStore } from "../stores/settings-store";
import { uiText, useUiLocale } from "../lib/i18n";
import { DeepSeekBalanceSection } from "./DeepSeekBalanceSection";
import { CodexQuotaSection } from "./CodexQuotaSection";
import { formatPlanLabel } from "@shared/codex-quota";
import { hasOpenModal } from "./ui/Modal";
import { Tooltip } from "./ui/Tooltip";
import { registerOverlay } from "../lib/overlay-stack";
import { accountUsageLabels, type AccountUsageRow, type AccountUsageResult } from "@shared/provider-usage";
import { codexQuotaLabel } from "../lib/codex-quota-label";
import { ProviderUsageSection, formatUsageValue } from "./ProviderUsageSection";

type SavedUsage = Extract<AccountUsageResult,{ok:true}>;
function remaining(row: AccountUsageRow): number | undefined {
  if (!row.value?.trim() || !Number.isFinite(Number(row.value))) return undefined;
  if (row.unit === "usedPercent") return Math.max(0, 100 - Math.max(0, Number(row.value)));
  if (row.unit === "remainingPercent") return Math.max(0, Number(row.value));
}

function UsageGauge({ saved }: { saved?: SavedUsage }) {
  const values = saved?.rows.map(remaining).filter(value => value !== undefined);
  if (!values?.length) return <Gauge size={18} aria-hidden="true" />;
  const percent = Math.min(100, ...values);
  const color = percent < 10 ? "var(--color-danger)" : percent < 20 ? "var(--color-warning)" : "var(--color-accent)";
  // Same 240° sweep and pivot as the idle Gauge. At zero hide the round stroke cap too.
  const arc = "M3.34 19a10 10 0 1 1 17.32 0";
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
    strokeLinecap="round" aria-hidden="true" data-remaining={percent} style={{color}} className="motion-safe:transition-colors">
    <path d={arc} className="plan-usage-track" />
    <path d={arc} pathLength="100" strokeDasharray="100" strokeDashoffset={100-percent} opacity={percent ? 1 : 0}
      className="motion-safe:transition-[stroke-dashoffset,opacity] motion-safe:duration-300" />
    <path d="M12 14V8" style={{transformOrigin:"12px 14px",transform:`rotate(${percent * 2.4 - 120}deg)`}}
      className="motion-safe:transition-transform motion-safe:duration-300" />
    <circle cx="12" cy="14" r="1.5" stroke="none" fill="currentColor" />
  </svg>;
}

export function usageTip(saved?: SavedUsage): string {
  const parts = saved?.rows.flatMap(row => {
    if (row.value === undefined && row.unit !== "unlimited") return [];
    const label = row.label === "quota" ? codexQuotaLabel(row.label, row.windowSeconds) : uiText(`ui.AccountUsage.${row.label}`);
    const percent = remaining(row);
    const value = percent === undefined ? formatUsageValue(row) : formatUsageValue({...row,unit:"remainingPercent",value:String(percent)});
    return [`${row.scope || label} ${value}`];
  });
  return parts?.join(" · ") || uiText("ui.PlanUsage.title");
}

/** Account usage belongs to the enabled provider, including empty sessions. */
export function PlanUsageButton(): JSX.Element | null {
  useUiLocale();
  const providers = useSettingsStore(state => state.apiProviders);
  const current = providers?.current ? providers.configs[providers.current] : undefined;
  const [tip, setTip] = useState<SavedUsage>();
  const supported = !!current && !!accountUsageLabels(current);
  useEffect(() => {
    setTip(undefined);
    const api = window.electronAPI.provider;
    const id = current?.id;
    if (!id || !supported || !api.onUsageChanged) return;
    let live = true, updated = false;
    const off = api.onUsageChanged((providerId, result) => {
      if (providerId !== id) return;
      if (result.ok && result.providerId === id) { updated = true; setTip(result); }
      else if (!result.ok && (result.clearSnapshot || result.reason === "auth" || result.reason === "changed")) {
        updated = true; setTip(undefined);
      }
    });
    void api.usage(id, false, true).then(saved => {
      if (live && !updated && saved.ok && saved.providerId === id) setTip(saved);
    }).catch(() => { /* no saved usage yet */ });
    return () => { live = false; off(); };
  }, [supported,current?.id,current?.presetId,current?.apiKey,current?.authType,current?.baseUrl]);
  const [openedFor, setOpenedFor] = useState<string | null>(null);
  const open = !!current && openedFor === current.id;
  /** 套餐等级（plus / pro …）由额度块加载后上报，显示在弹窗标题旁 */
  const [plan, setPlan] = useState<string | undefined>(undefined);
  const [snapshot, setSnapshot] = useState<Extract<AccountUsageResult,{ok:true}> | null>();
  const close = useCallback(() => { setOpenedFor(null); setSnapshot(undefined); }, []);
  // Resolve the account-bound local snapshot before mounting the visible panel. Never wait for the network here.
  useEffect(() => {
    if (!openedFor) return;
    let live = true;
    void window.electronAPI.provider.usage(openedFor, false, true).then(result => {
      if (!live) return;
      const saved = result.ok && result.providerId === openedFor ? result : null;
      setSnapshot(saved);
      setPlan(saved?.codex?.plan);
    }).catch(() => { if (live) { setSnapshot(null); setPlan(undefined); } });
    return () => { live = false; };
  }, [openedFor]);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const [placement, setPlacement] = useState({ shift: 0, maxHeight: 400 });
  const place = useCallback(() => {
    const trigger = triggerRef.current?.getBoundingClientRect();
    const panel = panelRef.current;
    if (!trigger || !panel) return;
    const width = panel.getBoundingClientRect().width;
    const center = trigger.left + trigger.width / 2;
    const left = Math.max(8, Math.min(center - width / 2, window.innerWidth - width - 8));
    const shift = left - (center - width / 2), maxHeight = Math.max(0, trigger.top - 16);
    setPlacement(previous => previous.shift === shift && previous.maxHeight === maxHeight ? previous : { shift, maxHeight });
  }, []);
  useLayoutEffect(() => {
    if (!open || snapshot === undefined) return;
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(place);
    const composer = triggerRef.current?.closest(".input-card") ?? wrapRef.current?.parentElement;
    if (composer) observer?.observe(composer);
    if (panelRef.current) observer?.observe(panelRef.current);
    return () => { observer?.disconnect(); window.removeEventListener("resize", place); window.removeEventListener("scroll", place, true); };
  }, [open, snapshot, place]);
  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (!hasOpenModal() && !wrapRef.current?.contains(event.target as Node)) close();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !hasOpenModal() && !event.defaultPrevented) {
        event.preventDefault(); close(); triggerRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    const unregister = registerOverlay(panelRef.current);
    return () => { unregister(); document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  }, [open, snapshot, close]);
  useEffect(() => { close(); setPlan(undefined); }, [current?.id, current?.presetId, current?.authType, current?.apiKey, current?.baseUrl, close]);
  useEffect(() => window.electronAPI.provider.onAuthEvent?.(message => {
    if (message.providerId === current?.id || message.providerId === current?.presetId) { close(); setPlan(undefined); setTip(undefined); }
  }), [current?.id, current?.presetId, close]);
  const codex = current?.presetId === "openai-codex";
  const labels = current ? accountUsageLabels(current) : undefined;
  if (!labels) return null;
  const planLabel = codex ? formatPlanLabel(plan) : "";
  const title = codex ? uiText("ui.CodexQuota.title") : current?.presetId === "deepseek" ? uiText("ui.ProviderAccount.deepseekTitle") : uiText("ui.AccountUsage.title",{provider:current!.name});
  const titleLabel = planLabel ? `${title} ${planLabel}` : title;
  const triggerLabel = uiText("ui.PlanUsage.title");
  const saved = tip?.providerId === current?.id ? tip : undefined;
  const summary = usageTip(saved);

  return (
    <div ref={wrapRef} className="relative inline-flex shrink-0">
      <Tooltip tip={open ? null : summary}>
        <button ref={triggerRef} type="button" className="inp-icon-btn plan-usage-trigger" aria-label={triggerLabel} aria-description={summary !== triggerLabel ? summary : undefined}
          aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? panelId : undefined}
          onClick={() => open ? close() : setOpenedFor(current!.id)}>
          <UsageGauge saved={saved} />
        </button>
      </Tooltip>
      {open && snapshot !== undefined && (
        <div ref={panelRef} id={panelId} role="dialog" aria-label={titleLabel}
          className={`no-drag absolute bottom-full left-1/2 mb-2 z-dropdown plan-usage-surface overflow-y-auto px-3.5 py-3 text-xs ${codex ? "w-max min-w-[min(342px,calc(100vw-16px))] max-w-[min(420px,calc(100vw-16px))]" : "w-max min-w-[min(240px,calc(100vw-16px))] max-w-[min(360px,calc(100vw-16px))]"}`}
          style={{ transform: `translateX(calc(-50% + ${placement.shift}px))`, maxHeight: placement.maxHeight }}>
          <div className="flex items-center justify-between gap-3 mb-3">
            <span className="min-w-0 flex-1 flex items-baseline gap-1.5 text-sm font-medium text-text-primary">
              <span className="truncate">{title}</span>
              {/* 套餐档位（Plus / Pro …）比标题轻一档，不用括号也不抢视线 */}
              {planLabel && <span className="shrink-0 text-xs font-normal text-text-muted">{planLabel}</span>}
            </span>
            <button type="button" onClick={() => { close(); triggerRef.current?.focus(); }} aria-label={uiText("common.close")} className="shrink-0 text-text-muted hover:text-text-primary">
              <X size={16} aria-hidden="true" />
            </button>
          </div>
          {codex ? <CodexQuotaSection key={current!.id} active providerId={current!.id} initial={snapshot?.codex} onPlan={setPlan} /> : current?.presetId === "deepseek" ? <DeepSeekBalanceSection key={current.id} providerId={current.id} initial={snapshot?.rows} />
            : <ProviderUsageSection key={`${current!.id}:${current!.presetId}`} providerId={current!.id} labels={labels} initial={snapshot?.rows} />}
        </div>
      )}
    </div>
  );
}
