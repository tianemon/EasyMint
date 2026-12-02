import { useState } from "react";
import { Toggle } from "../ui/Toggle";
import { uiText } from "../../lib/i18n";
import { launcherSize, saveLauncherPosition, setLauncherSize, setCharacterHidden, useMintBotLauncherLayout } from "../../stores/mintbot-launcher-layout";

export function MintBotLayoutControls({ disabled = false }: { disabled?: boolean }) {
  const { size, position, hidden } = useMintBotLauncherLayout();
  const [error, setError] = useState(false);
  function change(action: () => void) {
    try { action(); setError(false); }
    catch { setError(true); }
  }
  return <div className="space-y-3">
    <div className="flex items-center gap-3 text-sm text-text-secondary">
      <span>{uiText("mintbot.showCharacter")}</span>
      <Toggle ariaLabel={uiText("mintbot.showCharacter")} checked={!hidden} disabled={disabled}
        onChange={shown => change(() => setCharacterHidden(!shown))} />
    </div>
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
