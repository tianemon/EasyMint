import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { uiText, useUiLocale } from "../lib/i18n";
import { thinkingLevelLabel, thinkingLevelOptions } from "../lib/thinking-options";
import { ComposerPopover } from "./ui/ComposerPopover";

export function ChatModelPicker({ active, model, models, labels, thinkingLevel, thinkingLevels, onSelect }: {
  active: boolean;
  model: string;
  models: string[];
  labels: Record<string, string>;
  thinkingLevel: string;
  thinkingLevels?: string[] | null;
  onSelect: (model: string, thinkingLevel?: string) => Promise<void> | void;
}): JSX.Element {
  useUiLocale();
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const modelList = useRef<HTMLDivElement>(null);
  const levelList = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [applying, setApplying] = useState(false);
  const [preview, setPreview] = useState("");
  const [support, setSupport] = useState<{ model: string; levels: string[] | null }>();
  const fallback = models.includes(model) ? model : models[0];
  const previewModel = models.includes(preview) ? preview : fallback;
  const knownLevels = previewModel === model ? thinkingLevels : null;
  const levels = knownLevels?.length ? knownLevels : support?.model === previewModel ? support?.levels : undefined;
  const label = labels[model] || model || uiText("ui.ChatInput.noModelsAvailable");
  const levelLabel = thinkingLevelLabel(thinkingLevel);

  const close = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) trigger.current?.focus({ preventScroll: true });
  }, []);
  const dismiss = useCallback((reason: "escape" | "outside") => close(reason === "escape"), [close]);
  function toggle() {
    if (open) { close(true); return; }
    if (!fallback) return;
    setPreview(fallback);
    setSupport(undefined);
    setOpen(true);
  }

  useEffect(() => { if (!active || !fallback) setOpen(false); }, [active, fallback]);
  useLayoutEffect(() => {
    if (!open) return;
    const initial = modelList.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]') ?? modelList.current?.querySelector("button");
    initial?.focus();
  }, [open]);
  useEffect(() => {
    if (!open || !previewModel || knownLevels?.length) return;
    let current = true;
    void window.electronAPI.agent.getModelThinkingSupport(previewModel).then((levels) => {
      if (current) setSupport({ model: previewModel, levels });
    }).catch(() => { if (current) setSupport({ model: previewModel, levels: null }); });
    return () => { current = false; };
  }, [open, previewModel, knownLevels]);

  async function choose(modelId: string, level?: string) {
    close(true);
    setApplying(true);
    try { await onSelect(modelId, level); }
    finally { setApplying(false); }
  }
  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    const inLevels = event.target instanceof Node && levelList.current?.contains(event.target);
    if (event.key === "ArrowRight" && !inLevels) {
      const option = levelList.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]') ?? levelList.current?.querySelector("button");
      if (option) { event.preventDefault(); option.focus(); }
      return;
    }
    if (event.key === "ArrowLeft" && inLevels) {
      const option = modelList.current?.querySelector<HTMLButtonElement>('[data-preview="true"]');
      if (option) { event.preventDefault(); option.focus(); }
      return;
    }
    const options = Array.from((inLevels ? levelList : modelList).current?.querySelectorAll<HTMLButtonElement>("button") ?? []);
    if (!options.length) return;
    const index = options.findIndex((option) => option === event.target);
    const next = event.key === "ArrowDown" ? (index + 1) % options.length
      : event.key === "ArrowUp" ? (index <= 0 ? options.length - 1 : index - 1)
      : event.key === "Home" ? 0 : event.key === "End" ? options.length - 1 : -1;
    if (next >= 0) { event.preventDefault(); options[next]?.focus(); }
  }

  return <>
    <button ref={trigger} type="button" className="inp-sel composer-model-trigger" disabled={!active || !fallback || applying}
      aria-label={model ? `${label} ${levelLabel}` : label}
      aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined} onClick={toggle}
      onKeyDown={(event) => {
        if (!open && (event.key === "ArrowDown" || event.key === "ArrowUp")) { event.preventDefault(); toggle(); }
      }}>
      <span className="composer-model-name">{label}</span>{model && <span className="composer-thinking-level">{levelLabel}</span>}
    </button>
    {open && <ComposerPopover anchor={trigger} panel={panel} id={id} onDismiss={dismiss} onKeyDown={navigate}
      aria-label={uiText("ui.ChatInput.modelAndThinking")} className="composer-model-popup">
      <div ref={modelList} className="composer-model-models" role="listbox" aria-label={uiText("settings.providers")}>
        {models.map((modelId) => <button key={modelId} type="button" role="option" className="composer-option"
          aria-selected={modelId === model} data-preview={modelId === previewModel}
          onMouseEnter={() => setPreview(modelId)} onFocus={() => setPreview(modelId)} onClick={() => void choose(modelId)}>
          <span>{labels[modelId] ?? modelId}</span>
        </button>)}
      </div>
      <div className="composer-model-levels">
        <div className="composer-model-levels-title">{uiText("ui.ChatInput.thinkingLevel")}</div>
        <div ref={levelList} role="listbox" aria-label={uiText("ui.ChatInput.thinkingLevel")}>
          {levels?.length && previewModel ? thinkingLevelOptions(levels).map(({ value, label }) =>
            <button key={value} type="button" role="option" aria-selected={previewModel === model && value === thinkingLevel}
              className="composer-option" onClick={() => void choose(previewModel, value)}>{label}</button>) :
            <div className="composer-model-levels-status" role="status">{uiText(levels === undefined ? "assets.loading" : "ui.ChatInput.thinkingLevelsUnavailable")}</div>}
        </div>
      </div>
    </ComposerPopover>}
  </>;
}
