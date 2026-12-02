import { useState } from "react";
import { uiText } from "../../lib/i18n";
import { launcherSize, saveLauncherPosition, setLauncherSize, useMintBotLauncherLayout } from "../../stores/mintbot-launcher-layout";

export function MintBotLayoutControls({ disabled = false }: { disabled?: boolean }) {
  const { size, position } = useMintBotLauncherLayout();
  const [error, setError] = useState(false);
  function change(action: () => void) {
    try { action(); setError(false); }
    catch { setError(true); }
  }
  return <div>
    <div className="flex flex-wrap items-center gap-3">
      <label className="inline-flex items-center gap-3 text-sm text-text-secondary">
        {uiText("mintbot.launcherSize")}
        <input type="range" className="w-28 max-w-full accent-accent cursor-pointer" disabled={disabled}
          min={launcherSize.min} max={launcherSize.max} step={launcherSize.step} value={size}
          onChange={event => change(() => setLauncherSize(event.target.valueAsNumber))} />
      </label>
      <button type="button" className="settings-action ml-auto" disabled={disabled || !position}
        onClick={() => change(() => saveLauncherPosition(null))}>{uiText("mintbot.resetLauncherPosition")}</button>
    </div>
    {error && <p role="alert" className="text-xs text-danger">{uiText("mintbot.layoutSaveFailed")}</p>}
  </div>;
}
