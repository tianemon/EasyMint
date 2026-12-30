import { KeyStorageHelp, SecretInput, savedKeyMask } from "./SecretInput";
import { useEffect, useId, useState, type FormEvent } from "react";
import { uiText, useUiLocale } from "../../lib/i18n";
import { DialogCloseButton } from "../ui/DialogCloseButton";
import { Modal } from "../ui/Modal";
import { DeepSeekKeyReusePrompt } from "./DeepSeekKeyReusePrompt";

export function useVoiceInputConfigured(): boolean {
  const [configured, setConfigured] = useState(false);
  useEffect(() => {
    const api = window.electronAPI?.voiceInput;
    if (!api) return;
    let current = true;
    let refreshed = false;
    const unsubscribe = api.onConfigured((value) => {
      refreshed = true;
      setConfigured(value);
    });
    void api.configured().then((value) => {
      if (current && !refreshed) setConfigured(value);
    }).catch(() => {});
    return () => { current = false; unsubscribe(); };
  }, []);
  return configured;
}

function useVoiceKeyLength(configured: boolean) {
  const [length, setLength] = useState<number>();
  useEffect(() => {
    const api = window.electronAPI?.voiceInput;
    if (!configured || !api?.keyLength) { setLength(undefined); return; }
    let ticket = 0;
    const refresh = () => {
      const current = ++ticket;
      void api.keyLength!().then(n => { if (current === ticket) setLength(n); })
        .catch(() => { if (current === ticket) setLength(undefined); });
    };
    refresh();
    const off = api.onConfigured?.(refresh);
    return () => { ticket++; off?.(); };
  }, [configured]);
  return length;
}

export function VoiceInputSettingsDialog({ configured, onClose }: { configured: boolean; onClose: () => void }): JSX.Element {
  useUiLocale();
  const id = useId();
  const length = useVoiceKeyLength(configured);
  const [key, setKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [reuseAvailable, setReuseAvailable] = useState(false);
  useEffect(() => {
    if (configured) return;
    let current = true;
    void window.electronAPI?.voiceInput?.canReuseDeepSeekKey?.().then((available) => {
      if (current) setReuseAvailable(available);
    }).catch(() => {});
    return () => { current = false; };
  }, [configured]);
  const close = () => { if (!saving) onClose(); };
  async function save(value?: string) {
    const api = window.electronAPI?.voiceInput;
    if (saving || !api) return;
    setFailed(false);
    setSaving(true);
    try {
      if (value !== undefined) await api.saveKey(value);
      else if (!await api.useDeepSeekKey()) { setReuseAvailable(false); setFailed(true); return; }
      onClose();
    }
    catch { setFailed(true); }
    finally { setSaving(false); }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (key.trim()) void save(key.trim());
  }
  return (
    <Modal tier="modal" overlayClassName="bg-black/40" onClose={close}>
      <form role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} onSubmit={submit}
        className="modal-card em-flat-settings flex flex-col rounded-[var(--radius-lg)] bg-[var(--modal-fill)] shadow-2xl" style={{ width: 400, maxWidth: "calc(100% - 32px)" }}>
        <div className="flex items-center justify-between px-5 pt-3">
          <h2 id={`${id}-title`} className="text-sm font-medium text-text-secondary">{uiText("voiceInput.title")}</h2>
          <DialogCloseButton disabled={saving} onClick={close} />
        </div>
        <div className="settings-body px-5 py-4 space-y-2">
          {!configured && reuseAvailable && <DeepSeekKeyReusePrompt className="mb-3" disabled={saving} onConfirm={() => void save()} />}
          <div className="flex flex-wrap items-center gap-1 text-xs font-medium text-text-secondary">
            <label htmlFor={id}>DeepSeek API Key</label><KeyStorageHelp name="DeepSeek API Key" />
          </div>
          <SecretInput id={id} savedLength={length} configured={configured} revealSaved={window.electronAPI?.voiceInput?.revealKey} spellCheck={false} autoFocus maxLength={512} disabled={saving}
            value={key} onChange={(event) => setKey(event.target.value)} className="em-input w-full h-8 px-2.5 text-sm"
            aria-description={configured ? uiText("voiceInput.replaceKey") : undefined}
            placeholder="sk-…" />
          <p className="text-xs text-text-secondary">{uiText("voiceInput.keyDescription")}</p>
          {failed && <p role="alert" className="text-xs text-danger">{uiText("voiceInput.saveFailed")}</p>}
        </div>
        <div className="settings-footer px-5 pb-3 flex items-center justify-end gap-2">
          {configured && <button type="button" data-tone="danger" className="settings-action mr-auto" disabled={saving}
            onClick={() => void save("")}>{uiText("voiceInput.removeKey")}</button>}
          <button type="button" data-tone="quiet" className="settings-action" disabled={saving} onClick={close}>{uiText("common.cancel")}</button>
          <button type="submit" className="settings-action btn-accent" disabled={saving || !key.trim()}>{uiText("voiceInput.save")}</button>
        </div>
      </form>
    </Modal>
  );
}

export function VoiceInputSettingsSection(): JSX.Element | null {
  useUiLocale();
  const configured = useVoiceInputConfigured();
  const length = useVoiceKeyLength(configured);
  const [open, setOpen] = useState(false);
  if (!window.electronAPI?.voiceInput) return null;
  return <section>
    <h3 className="text-sm font-medium text-text-secondary mb-2">{uiText("voiceInput.title")}</h3>
    <div className="bg-surface-alt rounded-[var(--radius-lg)] px-4 py-3 flex items-center justify-between gap-3">
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1 text-xs text-text-secondary">
        <span>DeepSeek API Key</span><KeyStorageHelp name="DeepSeek API Key" />
        {configured && !!length && <span className="min-w-0 flex-1 truncate" aria-hidden="true">{savedKeyMask(length)}</span>}
        <span>{uiText(configured ? "voiceInput.configured" : "voiceInput.unconfigured")}</span>
      </div>
      <button type="button" className="settings-action shrink-0" onClick={() => setOpen(true)}>{uiText("voiceInput.settings")}</button>
    </div>
    {open && <VoiceInputSettingsDialog configured={configured} onClose={() => setOpen(false)} />}
  </section>;
}
