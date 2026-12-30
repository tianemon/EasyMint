import { useCallback, useEffect, useRef, useState } from "react";
import { DEFAULT_MINTBOT_NAME, type MintBotAvailability } from "@shared/mintbot";
import { uiText } from "../../lib/i18n";
import { Toggle } from "../ui/Toggle";
import { Modal } from "../ui/Modal";

interface Confirmation {
  action: "disable" | "clear";
  expected: MintBotAvailability;
  history?: MintBotAvailability;
}

export function MintBotControls({ clearOnly = false }: { clearOnly?: boolean } = {}) {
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
      if (clearOnly) await api.clearHistory(expected);
      else await api.configure({ ...expected, enabled, clear });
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
  function confirm(action: Confirmation["action"], expected: MintBotAvailability) {
    const next: Confirmation = {action,expected};
    setConfirmation(next);
    if (expected.link?.state === "offline" || expected.link?.state === "unconfigured") return;
    void api.availability("history").then(history => {
      if (!history.generation || history.link?.instanceId !== expected.link?.instanceId) return;
      setConfirmation(current => current === next ? {...next,history} : current);
    }).catch(() => {});
  }
  const disabling = confirmation?.action === "disable";
  return <div className="space-y-2">
    <div className={clearOnly ? "flex flex-wrap items-center gap-2" : "mh-row"}>
      {clearOnly ? <button ref={clearButton} type="button" disabled={busy} className="settings-action"
        onClick={() => confirm("clear",state)}>{uiText("mintbot.clearHistory")}</button> : <>
      <span className="text-sm font-medium">{DEFAULT_MINTBOT_NAME}</span>
      <Toggle checked={state.enabled} ariaLabel={DEFAULT_MINTBOT_NAME} disabled={busy} onChange={enabled => {
        if (enabled) void change(state, true, false);
        else confirm("disable",state);
      }}/>
      </>}
    </div>
    {error && <p role="alert">{error}</p>}
    {confirmation && <Modal tier="modal" onClose={() => { if (!busy) setConfirmation(undefined); }} overlayClassName="bg-black/40">
      <section className="mintbot-panel mintbot-confirm" role="dialog" aria-modal="true" aria-label={uiText(disabling ? "mintbot.disableTitle" : "mintbot.clearHistory")}>
        <h2>{uiText(disabling ? "mintbot.disableTitle" : "mintbot.clearHistory")}</h2>
        {disabling && <p>{uiText("mintbot.pauseDetail")}</p>}
        <p>{uiText("mintbot.clearDetail")}</p>
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" disabled={busy} data-tone="quiet" className="settings-action" onClick={() => setConfirmation(undefined)}>{uiText("common.cancel")}</button>
          {disabling && <button type="button" disabled={busy} autoFocus data-tone="accent" className="settings-action"
            onClick={() => void change(confirmation.expected, false, false)}>{uiText("mintbot.keepHistory")}</button>}
          <button type="button" disabled={busy || !confirmation.history} data-tone="danger" className="settings-action"
            onClick={() => { if (confirmation.history) void change(confirmation.history, !disabling && confirmation.expected.enabled, true); }}>
            {uiText(disabling ? "mintbot.disableClear" : "mintbot.clearHistory")}
          </button>
        </div>
      </section>
    </Modal>}
  </div>;
}
