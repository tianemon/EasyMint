import { useCallback, useEffect, useRef, useState } from "react";
import { DEFAULT_MINTBOT_NAME, type MintBotAvailability } from "@shared/mintbot";
import { MintBotRoleButton } from "./MintBotRoleButton";
import { MintBotLayoutControls } from "./MintBotLayoutControls";
import { uiText } from "../../lib/i18n";
import { Toggle } from "../ui/Toggle";
import { Modal } from "../ui/Modal";

interface Confirmation {
  action: "disable" | "clear";
  /** Bind the user's confirmation to the chat and enabled state displayed when the dialog opened. */
  expected: MintBotAvailability;
}

export function MintBotControls() {
  const api = window.electronAPI.mintBot;
  const [state, setState] = useState<MintBotAvailability>();
  const [confirmation, setConfirmation] = useState<Confirmation>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const clearButton = useRef<HTMLButtonElement>(null);
  const refresh = useCallback(async () => {
    const next = await api.availability();
    setState(next);
  }, [api]);

  useEffect(() => {
    if (!api?.availability) return;
    let live = true, revision = 0;
    const update = () => {
      const request = ++revision;
      void api.availability().then(next => {
        if (live && request === revision) setState(next);
      }).catch(e => { if (live) setError(String(e)); });
    };
    update();
    const off = api.onChange(update);
    return () => { live = false; off(); };
  }, [api]);

  async function change(expected: MintBotAvailability, enabled: boolean, clear: boolean) {
    if (busy) return;
    setBusy(true); setError("");
    try {
      await api.configure({ ...expected, enabled, clear });
      await refresh();
      setConfirmation(undefined);
      clearButton.current?.focus();
    } catch (e) {
      setError(String(e));
      setConfirmation(undefined);
      await refresh().catch(failure => setError(String(failure)));
    } finally { setBusy(false); }
  }
  if (!state) return error ? <p role="alert">{error}</p> : null;
  const disabling = confirmation?.action === "disable";
  return <div className="space-y-2">
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-sm font-medium">{DEFAULT_MINTBOT_NAME}</span>
      <Toggle checked={state.enabled} ariaLabel={DEFAULT_MINTBOT_NAME} disabled={busy} onChange={enabled => {
        if (enabled) void change(state, true, false);
        else setConfirmation({action:"disable",expected:state});
      }}/>
      <span className="ml-auto"><MintBotRoleButton disabled={busy} /></span>
      <button ref={clearButton} disabled={busy} className="settings-action"
        onClick={() => setConfirmation({action:"clear",expected:state})}>{uiText("mintbot.clearHistory")}</button>
    </div>
    <MintBotLayoutControls disabled={busy} />
    {error && <p role="alert">{error}</p>}
    {confirmation && <Modal tier="modal" onClose={() => { if (!busy) setConfirmation(undefined); }} overlayClassName="bg-black/40">
      <section className="mintbot-panel mintbot-confirm" role="dialog" aria-modal="true" aria-label={uiText(disabling ? "mintbot.disableTitle" : "mintbot.clearHistory")}>
        <h2>{uiText(disabling ? "mintbot.disableTitle" : "mintbot.clearHistory")}</h2>
        {disabling && <p>{uiText("mintbot.pauseDetail")}</p>}
        <p>{uiText("mintbot.clearDetail")}</p>
        <div className="flex flex-wrap justify-end gap-2">
          <button disabled={busy} data-tone="quiet" className="settings-action" onClick={() => setConfirmation(undefined)}>{uiText("common.cancel")}</button>
          {disabling && <button disabled={busy} autoFocus data-tone="accent" className="settings-action"
            onClick={() => void change(confirmation.expected, false, false)}>{uiText("mintbot.keepHistory")}</button>}
          <button disabled={busy} data-tone="danger" className="settings-action"
            onClick={() => void change(confirmation.expected, !disabling && confirmation.expected.enabled, true)}>
            {uiText(disabling ? "mintbot.disableClear" : "mintbot.clearHistory")}
          </button>
        </div>
      </section>
    </Modal>}
  </div>;
}
