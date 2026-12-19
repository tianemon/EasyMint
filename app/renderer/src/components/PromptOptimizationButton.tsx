import { LoaderCircle, PencilSparkles } from "lucide-react";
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
        ? <LoaderCircle size={15} className="motion-safe:animate-spin" aria-hidden="true" />
        : <PencilSparkles size={15} aria-hidden="true" />}
    </button>
  </Tooltip>;
}
