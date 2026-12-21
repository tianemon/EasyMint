import { useEffect, useRef, useState } from "react";
import type { DesktopAppIconChange, DesktopAppIconState } from "@shared/desktop-app-icon";
import { uiText } from "../../lib/i18n";
import { PromptEditorDialog } from "../PromptEditorDialog";
import { Checkbox } from "../ui/Checkbox";
import { Toggle } from "../ui/Toggle";

const restartHintDismissedKey = "easymint_windows_app_icon_restart_hint_dismissed";

function isRestartHintDismissed() {
  try { return localStorage.getItem(restartHintDismissedKey) === "1"; }
  catch { return false; }
}

function WindowsIconRestartHint({ onClose }: { onClose: () => void }) {
  const [dontRemind, setDontRemind] = useState(false);
  const label = uiText("settings.appIcon.dontRemind");
  function close() {
    if (dontRemind) {
      try { localStorage.setItem(restartHintDismissedKey, "1"); } catch { /* storage unavailable */ }
    }
    onClose();
  }

  return <PromptEditorDialog compact title={uiText("settings.appIcon.restartTitle")} onClose={close}>
    <div className="px-4 pb-4 pt-2">
      <p className="text-sm text-text-primary">{uiText("settings.appIcon.restartHint")}</p>
      <div className="mt-4 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-xs text-text-secondary">
          <Checkbox checked={dontRemind} onChange={setDontRemind} ariaLabel={label}/>
          <span className="cursor-pointer" onClick={() => setDontRemind(value => !value)}>{label}</span>
        </div>
        <button type="button" className="h-8 rounded-[var(--radius-lg)] btn-accent px-4 text-xs font-medium"
          onClick={close}>{uiText("settings.appIcon.acknowledge")}</button>
      </div>
    </div>
  </PromptEditorDialog>;
}

export function DesktopAppIconSettings() {
  const api = window.electronAPI?.app?.icon;
  const [state, setState] = useState<DesktopAppIconState>();
  const [busy, setBusy] = useState(false);
  const [restartHint, setRestartHint] = useState(false);
  const [failed, setFailed] = useState(false);
  const revision = useRef(0), pending = useRef(false);
  useEffect(() => {
    if (!api) return;
    let live = true;
    const first = revision.current;
    const off = api.onChange(next => {
      if (live) { revision.current++; setState(next); }
    });
    void api.get().then(next => {
      if (live && revision.current === first) setState(next);
    }).catch(() => {});
    return () => { live = false; off(); };
  }, [api]);

  if (!api || !state?.supported) return null;
  async function apply(change: DesktopAppIconChange, showRestartHint = true) {
    if (!state || !state.supported) return;
    const expected = { legacy: change.legacy ?? state.legacy, dark: change.dark ?? state.dark };
    const changed = expected.legacy !== state.legacy || expected.dark !== state.dark;
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setFailed(false);
    const seen = revision.current;
    try {
      const next = await api!.set(change);
      if (seen === revision.current) setState(next);
      if (showRestartHint && changed && next.supported && next.platform === "windows" &&
          next.legacy === expected.legacy && next.dark === expected.dark &&
          !next.issue && !isRestartHintDismissed()) setRestartHint(true);
    } catch { setFailed(true); }
    finally { pending.current = false; setBusy(false); }
  }
  const label = uiText("settings.appIcon.legacy");
  const darkLabel = uiText("settings.appIcon.dark");
  return <section className="rounded-[var(--radius-lg)] bg-surface-alt px-4 py-3">
    <div className="flex items-center justify-between gap-3">
      <span className="text-sm font-medium text-text-primary">{label}</span>
      <Toggle checked={state.legacy} disabled={busy || restartHint} onChange={legacy => void apply({legacy})} ariaLabel={label}/>
    </div>
    <div className="mt-3 border-t border-border pt-3 flex items-center justify-between gap-3">
      <span className="text-sm font-medium text-text-primary">{darkLabel}</span>
      <Toggle checked={state.dark} disabled={busy || restartHint} onChange={dark => void apply({dark})} ariaLabel={darkLabel}/>
    </div>
    <p className="mt-2 text-xs text-text-secondary">{uiText("settings.appIcon." + state.platform)}</p>
    {(failed || state.issue) && <div className="mt-2 flex items-center justify-between gap-3">
      <p className="text-xs text-danger" role="alert">{uiText("settings.appIcon." + (failed ? "failed" : state.issue))}</p>
      {(state.issue === "shortcuts" || state.issue === "commonStart" || state.issue === "commonStartDesktopApplied") && <button type="button" className="settings-action" disabled={busy}
        onClick={() => void apply({legacy:state.legacy,dark:state.dark}, false)}>{uiText("settings.appIcon.retry")}</button>}
    </div>}
    {restartHint && <WindowsIconRestartHint onClose={() => setRestartHint(false)}/>}
  </section>;
}
