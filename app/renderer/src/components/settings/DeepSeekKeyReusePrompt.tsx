import { uiText } from "../../lib/i18n";

export function DeepSeekKeyReusePrompt({ disabled, onConfirm, className = "" }: {
  disabled: boolean;
  onConfirm: () => void;
  className?: string;
}): JSX.Element {
  return (
    <div className={`em-settings-note-card flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-lg)] bg-surface-alt px-3 py-2 ${className}`}>
      <span className="text-xs text-text-secondary">{uiText("voiceInput.reuseDeepSeekPrompt")}</span>
      <button type="button" className="settings-action shrink-0" disabled={disabled} onClick={onConfirm}>
        {uiText("voiceInput.reuseDeepSeekConfirm")}
      </button>
    </div>
  );
}
