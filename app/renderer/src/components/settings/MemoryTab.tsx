import { useCallback, useEffect, useRef, useState } from "react";
import { MEMORY_DOCUMENT_FILES, type MemoryDocument, type MemoryDocumentScope, type MemorySettings, type MemoryView } from "@shared/memory";
import { Toggle } from "../ui/Toggle";
import { appText, uiText, useUiLocale } from "../../lib/i18n";

function errorText(error: unknown): string {
  return appText(error instanceof Error ? error.message : String(error));
}

export function MemoryTab({ scope = "global" }: { scope?: MemoryDocumentScope }): JSX.Element {
  useUiLocale();
  const [view, setView] = useState<MemoryView | null>(null);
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
      scope === "global" ? window.electronAPI.memory.state() : Promise.resolve(null),
      scope === "bot" ? window.electronAPI.mintBot.readMemory() : window.electronAPI.memory.readDocument(scope),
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
    const subscribe = scope === "bot" ? window.electronAPI.mintBot.onMemoryChanged : window.electronAPI.memory.onChanged;
    const unsubscribe = subscribe(() => void reload());
    return () => {
      active.current = false;
      latestRequest.current++;
      unsubscribe();
    };
  }, [reload, scope]);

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
      const saved = scope === "bot" ? await window.electronAPI.mintBot.saveMemory(draft, document.hash)
        : await window.electronAPI.memory.saveDocument(draft, document.hash, scope);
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

  const settings = view?.settings;
  return (
    <div className={`flex min-h-0 flex-col gap-4 text-xs ${scope === "global" ? "em-global-memory" : "min-w-0"}`}>
      {scope === "global" && <>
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
      </>}
      {scope==="bot"&&<p className="text-text-secondary leading-relaxed">{uiText("mintbot.tone.recallHint")}</p>}
      <label className={scope === "bot" ? "flex flex-col gap-2 min-h-56" : "flex flex-col gap-2 min-h-40 flex-1"}>
        {scope !== "bot" && <span className="text-text-primary">{MEMORY_DOCUMENT_FILES[scope]}</span>}
        <textarea aria-label={MEMORY_DOCUMENT_FILES[scope]} aria-busy={!document && !documentError}
          spellCheck={false} disabled={!document || busy === "document"}
          value={draft ?? document?.content ?? ""} onChange={event => edit(event.target.value === document?.content ? null : event.target.value)}
          className="em-input em-content-input min-h-0 w-full resize-none px-3 py-2 text-text-primary flex-1" />
      </label>
      {documentError && <p role="alert" className="text-danger break-words">{documentError}</p>}
      {actionError && <p role="alert" className="text-danger break-words">{actionError}</p>}
      {(draft !== null || scope === "bot") && <div className="flex shrink-0 justify-end gap-2">
        <button type="button" className="settings-action" data-tone="quiet" onClick={event => {
          if (draft !== null) discard();
          if (scope === "bot") {
            const details = event.currentTarget.closest("details");
            if (details) {
              details.open = false;
              details.querySelector("summary")?.focus();
            }
          }
        }} disabled={!!busy}>
          {uiText("common.cancel")}
        </button>
        <button type="button" className="settings-action btn-accent" onClick={save} disabled={!!busy || draft === null}>
          {uiText("ui.AgentTemplateSettings.save")}
        </button>
      </div>}
    </div>
  );
}
