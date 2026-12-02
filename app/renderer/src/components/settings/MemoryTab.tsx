import { useCallback, useEffect, useRef, useState } from "react";
import { MEMORY_DOCUMENT_FILES, type MemoryDocument, type MemoryDocumentScope, type MemorySettings, type MemoryView } from "@shared/memory";
import { Toggle } from "../ui/Toggle";
import { Select } from "../Select";
import { appText, uiText, useUiLocale } from "../../lib/i18n";

function errorText(error: unknown): string {
  return appText(error instanceof Error ? error.message : String(error));
}

export function MemoryTab(): JSX.Element {
  useUiLocale();
  const [view, setView] = useState<MemoryView | null>(null);
  const [scope, setScope] = useState<MemoryDocumentScope>("global");
  const [document, setDocument] = useState<MemoryDocument | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [stateError, setStateError] = useState("");
  const [documentError, setDocumentError] = useState("");
  const [actionError, setActionError] = useState("");
  const [busy, setBusy] = useState<"settings" | "document" | null>(null);
  const active = useRef(true);
  const latestRequest = useRef(0);
  const draftRef = useRef<string | null>(null);
  const pending = useRef(false);

  const reload = useCallback(async () => {
    const request = ++latestRequest.current;
    const [status, file] = await Promise.allSettled([
      window.electronAPI.memory.state(),
      window.electronAPI.memory.readDocument(scope),
    ]);
    if (!active.current || request !== latestRequest.current) return;
    if (status.status === "fulfilled") {
      setView(status.value);
      setStateError("");
    } else setStateError(errorText(status.reason));
    if (file.status === "fulfilled") {
      if (file.value.file.split(/[\\/]/u).at(-1) !== MEMORY_DOCUMENT_FILES[scope]) {
        setDocumentError(uiText("memory.documentScopeMismatch"));
      } else {
        if (draftRef.current === null) setDocument(file.value);
        setDocumentError("");
      }
    } else setDocumentError(errorText(file.reason));
  }, [scope]);

  useEffect(() => {
    active.current = true;
    void reload();
    const unsubscribe = window.electronAPI.memory.onChanged(() => void reload());
    return () => {
      active.current = false;
      latestRequest.current++;
      unsubscribe();
    };
  }, [reload]);

  const edit = (text: string | null) => {
    draftRef.current = text;
    setDraft(text);
  };

  const run = async (operation: "settings" | "document", apply: () => Promise<void>) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(operation);
    setActionError("");
    try { await apply(); }
    catch (error) { if (active.current) setActionError(errorText(error)); }
    finally {
      pending.current = false;
      if (active.current) setBusy(null);
    }
  };

  const configure = (patch: Partial<MemorySettings>) => run("settings", async () => {
    await window.electronAPI.memory.configure(patch);
    if (active.current) await reload();
  });

  const save = () => {
    if (!document || draft === null) return;
    void run("document", async () => {
      const saved = await window.electronAPI.memory.saveDocument(draft, document.hash, scope);
      if (!active.current) return;
      latestRequest.current++;
      setDocument(saved);
      edit(null);
      await reload();
    });
  };

  const discard = () => {
    edit(null);
    setActionError("");
    void reload();
  };

  const changeScope = (next: string) => {
    if ((next !== "bot" && next !== "global") || next === scope || pending.current || draftRef.current !== null) return;
    latestRequest.current++;
    setDocument(null);
    setDocumentError("");
    setActionError("");
    setScope(next);
  };

  const settings = view?.settings;
  return (
    <div className="flex h-full min-h-0 flex-col gap-4 text-xs">
      <div className="flex shrink-0 items-center justify-between gap-3">
        <p className="text-text-primary">{uiText("memory.enabled")}</p>
        <Toggle checked={settings?.enabled ?? false} disabled={!settings || !!busy}
          onChange={enabled => void configure({ enabled })} ariaLabel={uiText("memory.enabled")} />
      </div>
      <div className="flex shrink-0 items-center justify-between gap-3">
        <div>
          <p className="text-text-primary">{uiText("memory.background")}</p>
          <p className="mt-1 text-text-secondary">{uiText("memory.backgroundHelp")}</p>
        </div>
        <Toggle checked={settings?.background ?? false} disabled={!settings?.enabled || !!busy}
          onChange={background => void configure({ background })} ariaLabel={uiText("memory.background")} />
      </div>
      {!view && !stateError && <p role="status" className="text-text-secondary">{uiText("memory.loadingState")}</p>}
      {busy === "settings" && <p role="status" className="text-text-secondary">{uiText("memory.savingSettings")}</p>}
      {settings?.enabled && view?.status.error && <p role="alert" className="text-danger break-words">
        {uiText("memory.backgroundIssue")} {appText(view.status.error)}
      </p>}
      {stateError && <p role="alert" className="text-danger">{uiText("memory.stateFailed")} {stateError}</p>}
      <div className="shrink-0">
        <Select value={scope} onChange={changeScope} disabled={!!busy || draft !== null} borderless
          options={[
            { value: "global", label: uiText("memory.globalDocument") },
            { value: "bot", label: uiText("memory.botDocument") },
          ]} />
      </div>
      <label className="flex flex-1 min-h-40 flex-col gap-2">
        <span className="text-text-primary">{MEMORY_DOCUMENT_FILES[scope]}</span>
        <textarea aria-label={MEMORY_DOCUMENT_FILES[scope]} aria-busy={!document && !documentError}
          spellCheck={false} disabled={!document || busy === "document"}
          value={draft ?? document?.content ?? ""} onChange={event => edit(event.target.value === document?.content ? null : event.target.value)}
          className="em-input em-content-input min-h-0 flex-1 w-full resize-none px-3 py-2 text-text-primary" />
      </label>
      {documentError && <p role="alert" className="text-danger break-words">{documentError}</p>}
      {actionError && <p role="alert" className="text-danger break-words">{actionError}</p>}
      {draft !== null && <div className="flex shrink-0 justify-end gap-2">
        <button type="button" className="settings-action" data-tone="quiet" onClick={discard} disabled={!!busy}>
          {uiText("common.cancel")}
        </button>
        <button type="button" className="settings-action btn-accent" onClick={save} disabled={!!busy}>
          {uiText("ui.AgentTemplateSettings.save")}
        </button>
      </div>}
    </div>
  );
}
