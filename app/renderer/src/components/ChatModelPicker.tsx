import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { Check, ChevronRight, CircleHelp } from "lucide-react";
import type { OutputMode } from "@shared/collaboration";
import { createPortal } from "react-dom";
import { uiText, useUiLocale } from "../lib/i18n";
import { registerOverlay } from "../lib/overlay-stack";
import { thinkingLevelLabel, thinkingLevelOptions } from "../lib/thinking-options";
import { ComposerPopover } from "./ui/ComposerPopover";

const levelsWidth = 116;
const levelsGap = 5;

export function ChatModelPicker({ active, model, models, labels, thinkingLevel, thinkingLevels, onSelect, outputMode, onOutputModeChange }: {
  active: boolean;
  model: string;
  models: string[];
  labels: Record<string, string>;
  thinkingLevel: string;
  thinkingLevels?: string[] | null;
  outputMode?: OutputMode;
  onOutputModeChange?: (value: OutputMode) => void;
  onSelect: (model: string, thinkingLevel?: string) => Promise<void> | void;
}): JSX.Element {
  useUiLocale();
  const id = useId();
  const outputHelpId = id + "-output-help";
  const outputHelp = uiText("ui.ChatInput.minimalOutputHelp");
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const levelPanel = useRef<HTMLDivElement>(null);
  const modelList = useRef<HTMLDivElement>(null);
  const levelList = useRef<HTMLDivElement>(null);
  const hideTimer = useRef<number | undefined>(undefined);
  const initialFocus = useRef(false);
  const focusLevels = useRef(false);
  const [open, setOpen] = useState(false);
  const [applying, setApplying] = useState(false);
  const [preview, setPreview] = useState<{ model: string; row: HTMLButtonElement }>();
  const [support, setSupport] = useState<{ model: string; levels: string[] | null }>();
  const fallback = models.includes(model) ? model : models[0];
  const previewModel = preview && models.includes(preview.model) ? preview.model : undefined;
  const knownLevels = previewModel === model ? thinkingLevels : null;
  const levels = knownLevels?.length ? knownLevels : support?.model === previewModel ? support?.levels : undefined;
  const label = labels[model] || model || uiText("ui.ChatInput.noModelsAvailable");
  const levelLabel = thinkingLevelLabel(thinkingLevel);

  const close = useCallback((restoreFocus: boolean) => {
    window.clearTimeout(hideTimer.current);
    focusLevels.current = false;
    setPreview(undefined);
    setOpen(false);
    if (restoreFocus) trigger.current?.focus({ preventScroll: true });
  }, []);
  const dismiss = useCallback((reason: "escape" | "outside") => close(reason === "escape"), [close]);
  function toggle() {
    if (open) { close(true); return; }
    if (!fallback) return;
    setSupport(undefined);
    setOpen(true);
  }

  useEffect(() => { if (!active || !fallback) close(false); }, [active, close, fallback]);
  useEffect(() => () => window.clearTimeout(hideTimer.current), []);
  useLayoutEffect(() => {
    if (!open) return;
    const initial = modelList.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]') ?? modelList.current?.querySelector("button");
    initialFocus.current = true;
    initial?.focus();
    initialFocus.current = false;
  }, [open]);
  useEffect(() => {
    if (!open || !previewModel || knownLevels?.length) return;
    let current = true;
    void window.electronAPI.agent.getModelThinkingSupport(previewModel).then((levels) => {
      if (current) setSupport({ model: previewModel, levels });
    }).catch(() => { if (current) setSupport({ model: previewModel, levels: null }); });
    return () => { current = false; };
  }, [open, previewModel, knownLevels]);

  useLayoutEffect(() => {
    const button = trigger.current, main = panel.current, flyout = levelPanel.current, row = preview?.row;
    if (!open || !previewModel || !button || !main || !flyout || !row) return;
    const place = () => {
      const inset = 8;
      const box = main.getBoundingClientRect();
      const aboveInput = box.bottom <= button.getBoundingClientRect().top;
      const bottom = aboveInput ? box.bottom : window.innerHeight - inset;
      const top = Math.min(row.getBoundingClientRect().top, bottom - flyout.offsetHeight);
      const right = box.right + levelsGap;
      const left = box.left - levelsGap - flyout.offsetWidth;
      flyout.style.left = `${right + flyout.offsetWidth > window.innerWidth - inset && left >= inset ? left : right}px`;
      flyout.style.top = `${Math.max(inset, top)}px`;
    };
    place();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(place);
    observer?.observe(main);
    observer?.observe(flyout);
    const unregister = registerOverlay(flyout);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      observer?.disconnect();
      unregister();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, preview, previewModel]);
  useLayoutEffect(() => {
    if (!focusLevels.current || !levels?.length) return;
    focusLevels.current = false;
    levelList.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus();
    if (!levelList.current?.contains(document.activeElement)) levelList.current?.querySelector("button")?.focus();
  }, [levels, previewModel]);

  function keepPreview() { window.clearTimeout(hideTimer.current); }
  function hidePreview() {
    keepPreview();
    // Keep the submenu reachable while the pointer crosses the gap between panels.
    hideTimer.current = window.setTimeout(() => { focusLevels.current = false; setPreview(undefined); }, 165);
  }
  function showPreview(modelId: string, row: HTMLButtonElement) {
    keepPreview();
    setPreview(current => current?.model === modelId ? current : { model: modelId, row });
  }

  async function choose(modelId: string, level?: string) {
    close(true);
    setApplying(true);
    try { await onSelect(modelId, level); }
    finally { setApplying(false); }
  }
  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    const inLevels = event.target instanceof Node && levelList.current?.contains(event.target);
    if (event.key === "ArrowRight" && !inLevels) {
      const row = event.target;
      if (!(row instanceof HTMLButtonElement) || !row.dataset.model) return;
      event.preventDefault();
      if (previewModel === row.dataset.model) {
        const option = levelList.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')
          ?? levelList.current?.querySelector("button");
        if (option) {
          focusLevels.current = false;
          option.focus();
          return;
        }
      }
      focusLevels.current = true;
      showPreview(row.dataset.model, row);
      return;
    }
    if (event.key === "ArrowLeft" && inLevels) {
      const option = modelList.current?.querySelector<HTMLButtonElement>('[data-preview="true"]');
      if (option) { event.preventDefault(); option.focus(); }
      return;
    }
    const options = Array.from((inLevels ? levelList : panel).current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []);
    if (!options.length) return;
    const index = options.findIndex((option) => option === event.target);
    const next = event.key === "ArrowDown" ? (index + 1) % options.length
      : event.key === "ArrowUp" ? (index <= 0 ? options.length - 1 : index - 1)
      : event.key === "Home" ? 0 : event.key === "End" ? options.length - 1 : -1;
    if (next >= 0) { event.preventDefault(); options[next]?.focus(); }
  }

  return <>
    <button ref={trigger} type="button" className="inp-sel composer-model-trigger" disabled={!active || !fallback || applying}
      aria-label={[label, model && levelLabel, outputMode === "minimal" && uiText("ui.ChatInput.minimalOutput")].filter(Boolean).join(" ")}
      aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined} onClick={toggle}
      onKeyDown={(event) => {
        if (!open && (event.key === "ArrowDown" || event.key === "ArrowUp")) { event.preventDefault(); toggle(); }
      }}>
      <span className="composer-model-name">{label}</span>{model && <span className="composer-thinking-level">{levelLabel}</span>}
    </button>
    {open && <ComposerPopover anchor={trigger} panel={panel} align="center" adjacentPanel={levelPanel} reserveEnd={levelsWidth + levelsGap}
      id={id} onDismiss={dismiss} onKeyDown={navigate} aria-label={uiText("ui.ChatInput.modelAndThinking")} className="composer-model-popup">
      <div ref={modelList} className="composer-model-models" role="listbox" aria-label={uiText("settings.providers")}>
        {models.map((modelId) => <button key={modelId} type="button" role="option" className="composer-option"
          aria-selected={modelId === model} data-model={modelId} data-preview={modelId === previewModel}
          onMouseEnter={(event) => showPreview(modelId, event.currentTarget)} onMouseLeave={hidePreview}
          onFocus={(event) => { if (!initialFocus.current) showPreview(modelId, event.currentTarget); }} onClick={() => void choose(modelId)}>
          <span>{labels[modelId] ?? modelId}</span>
          <ChevronRight size={14} strokeWidth={1.8} aria-hidden="true" />
        </button>)}
      </div>
      {outputMode !== undefined && <div className="composer-model-output">
        <button type="button" className="composer-option" role="checkbox" aria-checked={outputMode === "minimal"}
          aria-describedby={outputHelpId} disabled={!onOutputModeChange} onFocus={() => { keepPreview(); setPreview(undefined); }}
          onClick={() => onOutputModeChange?.(outputMode === "minimal" ? "standard" : "minimal")}>
          <span className="composer-model-output-label">
            {uiText("ui.ChatInput.minimalOutput")}
            <span className="composer-model-output-help" data-em-tooltip={outputHelp} aria-hidden="true"
              onClick={event => event.stopPropagation()}>
              <CircleHelp size={13} />
            </span>
          </span>
          <span className="composer-model-output-check" aria-hidden="true">
            {outputMode === "minimal" && <Check size={11} />}
          </span>
        </button>
        <span id={outputHelpId} hidden>{outputHelp}</span>
      </div>}
    </ComposerPopover>}
    {open && previewModel && createPortal(
      <div ref={levelPanel} className="composer-popover no-drag z-dropdown composer-model-levels" style={{ width: levelsWidth }}
        onMouseEnter={keepPreview} onMouseLeave={hidePreview} onFocus={keepPreview} onKeyDown={navigate}>
        <div className="composer-model-levels-title">{uiText("ui.ChatInput.thinkingLevel")}</div>
        <div ref={levelList} role="listbox" aria-label={uiText("ui.ChatInput.thinkingLevel")}>
          {levels?.length ? thinkingLevelOptions(levels).map(({ value, label }) =>
            <button key={value} type="button" role="option" aria-selected={previewModel === model && value === thinkingLevel}
              className="composer-option" onClick={() => void choose(previewModel, value)}>{label}</button>) :
            <div className="composer-model-levels-status" role="status">{uiText(levels === undefined ? "assets.loading" : "ui.ChatInput.thinkingLevelsUnavailable")}</div>}
        </div>
      </div>, document.body,
    )}
  </>;
}
