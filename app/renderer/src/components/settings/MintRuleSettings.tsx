import { useEffect, useState } from "react";
import type { MintRuleDocument, MintRuleReference, MintRulesApi, MintRuleSnapshot } from "@shared/mint-rules";
import { uiText, useUiLocale } from "../../lib/i18n";
import { useTabStore } from "../../stores/tab-store";
import { PromptEditorDialog } from "../PromptEditorDialog";
import { roleInputClass } from "./ConversationRoleFields";

function RuleEditor({ api, file, close, saved }: {
  api: MintRulesApi; file: MintRuleDocument; close: () => void; saved: (result: MintRuleDocument) => void;
}) {
  const [draft, setDraft] = useState(file.content);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [preview, setPreview] = useState<{ path: string; content: string } | null>(null);
  const reference = async (source: MintRuleReference) => {
    setBusy(true); setNotice(""); setPreview(null);
    try {
      const result = await api.preview(source);
      if (result) setPreview(result);
      else setNotice("mintRules.emptyReference");
    } catch { setNotice("mintRules.referenceError"); }
    finally { setBusy(false); }
  };
  const save = async () => {
    setBusy(true); setNotice("");
    try { saved(await api.save(draft, file.revision)); }
    catch { setBusy(false); setNotice("mintRules.saveError"); }
  };
  return <PromptEditorDialog title={uiText("mintRules.global")} onClose={close} busy={busy}>
    <div className="flex flex-col flex-1 min-h-0 gap-2 px-4 pb-3 text-xs text-text-secondary overflow-y-auto">
      <code className="break-all select-text">{file.path}</code>
      {file.overridePath && <p className="break-all">{uiText("mintRules.override", { path: file.overridePath })}</p>}
      {!file.content.trim() && <>
        <p>{uiText("mintRules.referenceHint")}</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="settings-action" disabled={busy || !!draft.trim()}
            onClick={() => setDraft(uiText("mintRules.template"))}>{uiText("mintRules.start")}</button>
          {(["codex", "claude"] as const).map(source => <button type="button" key={source} className="settings-action"
            disabled={busy} onClick={() => void reference(source)}>
            {uiText("mintRules.preview", { name: source === "codex" ? "Codex" : "Claude" })}
          </button>)}
        </div>
        {preview && <div className="space-y-1">
          <div className="flex items-center gap-2">
            <code className="flex-1 break-all select-text">{preview.path}</code>
            <button type="button" className="settings-action" data-tone="quiet" onClick={() => setPreview(null)}>{uiText("mintRules.hide")}</button>
          </div>
          <textarea className={roleInputClass + " h-36 em-content-input"} aria-label={preview.path} readOnly value={preview.content} />
        </div>}
      </>}
      <textarea className={roleInputClass + " flex-1 min-h-36 em-content-input font-mono"} aria-label={uiText("mintRules.global")}
        value={draft} disabled={busy} spellCheck={false} placeholder={uiText("mintRules.placeholder")}
        onChange={event => setDraft(event.target.value)} />
      {notice && <p role="alert">{uiText(notice)}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex-1">{uiText("mintRules.next")}</span>
        <button type="button" className="settings-action" data-tone="quiet" disabled={busy} onClick={close}>{uiText("common.cancel")}</button>
        <button type="button" className="settings-action" data-tone="accent" disabled={busy || draft === file.content}
          onClick={() => void save()}>{uiText("ui.AgentTemplateSettings.save")}</button>
      </div>
    </div>
  </PromptEditorDialog>;
}

function SessionSources({ api, sessionId, refresh }: { api: MintRulesApi; sessionId: string; refresh: number }) {
  const running = useTabStore(state => state.runningSessions.has(sessionId));
  const [snapshot, setSnapshot] = useState<MintRuleSnapshot | null>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let stale = false;
    setFailed(false);
    void api.session(sessionId).then(result => { if (!stale) setSnapshot(result); },
      () => { if (!stale) setFailed(true); });
    return () => { stale = true; };
  }, [api, sessionId, refresh, running]);
  if (failed) return <p role="alert">{uiText("mintRules.sessionError")}</p>;
  if (snapshot === undefined) return <p>{uiText("ui.AgentTemplateSettings.loading")}</p>;
  if (!snapshot) return <p>{uiText("mintRules.noTurn")}</p>;
  return <>
    {snapshot.pending && <p role="status" className="text-accent">{uiText("mintRules.pending")}</p>}
    {!snapshot.sources.length ? <p>{uiText("mintRules.none")}</p> :
      <ul className="space-y-2">{snapshot.sources.map(item =>
        <li key={item.scope + item.path} className="rounded-[var(--radius-lg)] bg-surface-alt px-3 py-2 space-y-1">
          <div className="flex flex-wrap gap-2">
            <span className="text-text-primary">{uiText(item.scope === "global" ? "mintRules.scopeGlobal" : "mintRules.scopeProject")}</span>
            <span className={item.state === "loaded" ? "text-accent" : undefined}>{uiText("mintRules." + item.state)}</span>
            {item.bytes !== undefined && <span>{item.bytes.toLocaleString()} B</span>}
          </div>
          <code className="block break-all select-text">{item.path}</code>
          {item.selectedInstead && <p className="break-all select-text">{uiText("mintRules.override", { path: item.selectedInstead })}</p>}
        </li>)}</ul>}
  </>;
}

export function MintRuleSettings({ api }: { api: MintRulesApi }) {
  useUiLocale();
  const tab = useTabStore(state => state.tabs.find(item => item.id === state.activeTabId && item.type === "chat"));
  const [file, setFile] = useState<MintRuleDocument | null>();
  const [editing, setEditing] = useState<MintRuleDocument>();
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let stale = false;
    void api.read().then(result => { if (!stale) setFile(result); }, () => { if (!stale) setFile(null); });
    return () => { stale = true; };
  }, [api, refresh]);
  return <div className="space-y-5 text-xs text-text-secondary">
    <section className="space-y-2">
      <div className="flex items-center gap-2">
        <h3 className="text-sm font-medium text-text-primary flex-1">{uiText("mintRules.global")}</h3>
        {file && <button type="button" className="settings-action" onClick={() => setEditing(file)}>
          {uiText(file.revision === null ? "mintRules.create" : "menu.edit")}</button>}
      </div>
      {file ? <>
        <code className="block break-all select-text">{file.path}</code>
        <p>{uiText(file.revision === null ? "mintRules.missing" : file.content.trim() ? "mintRules.globalHint" : "mintRules.blank")}</p>
        {file.overridePath && <p className="break-all select-text">{uiText("mintRules.override", { path: file.overridePath })}</p>}
      </> : file === null ? <p role="alert">{uiText("mintRules.readError")}</p> : <p>{uiText("ui.AgentTemplateSettings.loading")}</p>}
    </section>
    <section className="space-y-2">
      <div className="flex items-center gap-2">
        <h3 className="text-sm font-medium text-text-primary flex-1">{uiText("mintRules.session")}</h3>
        <button type="button" className="settings-action" onClick={() => setRefresh(n => n + 1)}>{uiText("mintRules.refresh")}</button>
      </div>
      {tab?.sessionId ? <>
        <p className="truncate" data-em-tooltip={tab.sessionId}>{tab.title} · {uiText("mintRules.lastTurn")}</p>
        <SessionSources key={tab.sessionId} api={api} sessionId={tab.sessionId} refresh={refresh} />
      </> : <p>{uiText("mintRules.noChat")}</p>}
    </section>
    {editing && <RuleEditor api={api} file={editing} close={() => setEditing(undefined)}
      saved={result => { setFile(result); setEditing(undefined); setRefresh(n => n + 1); }} />}
  </div>;
}
