import { useLayoutEffect, useRef, useState } from "react";
import { uiText, useUiLocale } from "../lib/i18n";
import { Tooltip } from "./ui/Tooltip";
import { toast } from "./ui/Toast";

interface Props {
  owner: string;
  active: boolean;
  draft: string;
  onOptimize: (draft: string, signal: AbortSignal) => Promise<string>;
  onOptimized: (original: string, result: string) => void;
}

export function PromptOptimizationButton({ owner, active, draft, onOptimize, onOptimized }: Props) {
  useUiLocale();
  const pending = useRef<AbortController | undefined>(undefined);
  const [working, setWorking] = useState(false);
  const label = uiText("ui.ChatInput.optimizePrompt");

  useLayoutEffect(() => () => pending.current?.abort(), [owner, active, draft]);

  async function optimize() {
    if (pending.current || !active || !draft.trim()) return;
    const controller = new AbortController();
    pending.current = controller;
    setWorking(true);
    try {
      const result = await onOptimize(draft, controller.signal);
      if (!controller.signal.aborted && result) onOptimized(draft, result);
    } catch {
      if (!controller.signal.aborted) toast(uiText("ui.ChatInput.promptOptimizationFailed"));
    } finally {
      pending.current = undefined;
      setWorking(false);
    }
  }

  return <Tooltip tip={working ? uiText("ui.ChatInput.optimizingPrompt") : label} className="shrink-0">
    <button type="button" className="inp-icon-btn prompt-optimization-trigger" aria-label={label}
      aria-busy={working || undefined} disabled={!active || !draft.trim() || working} onClick={() => void optimize()}>
      {working
        ? <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="motion-safe:animate-spin" aria-hidden="true">
          <circle cx="8" cy="8" r="6" strokeOpacity=".3" /><path d="M8 2a6 6 0 0 1 5.5 3.5" strokeLinecap="round" />
        </svg>
        : <svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor"
          strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M10 3H8" />
          <path d="m15.007 5.008 3.987 3.986" />
          <path d="M20 15v4" />
          <path d="M21.174 6.813a2.82 2.82 0 0 0-3.986-3.987L3.842 16.175a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z" />
          <path d="M22 17h-4" />
          <path d="M4 5v4" />
          <path d="M6 7H2" />
          <path d="M9 2v2" />
        </svg>}
    </button>
  </Tooltip>;
}
