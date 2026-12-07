import { useEffect, useId, useState } from "react";
import type { TurnFileChangeSummary } from "@shared/turn-file-changes";
import type { ChatMessage } from "./chat-utils";
import type { TurnPresentation } from "./chat-turn-presentation";
import { DiffView } from "./ChatBlocks";
import { appText, uiText, useUiLocale } from "../lib/i18n";
import { toast } from "./ui/Toast";
import "./turn-file-changes.css";

const FILE_PREVIEW_LIMIT = 3;

export function useTurnFileChanges(root: string, sessionId: string, active: boolean): TurnFileChangeSummary[] {
  const [snapshot, setSnapshot] = useState<{ root: string; sessionId: string; rows: TurnFileChangeSummary[] }>();
  useEffect(() => {
    setSnapshot(undefined);
    if (!active || !root || !sessionId || sessionId.startsWith("__new_") || !window.electronAPI?.turnFileChanges) return;
    let seq = 0;
    let expiration: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      const current = ++seq;
      try {
        const rows = await window.electronAPI.turnFileChanges.list(root, sessionId);
        if (current !== seq) return;
        clearTimeout(expiration);
        const now = Date.now();
        const visible = rows.filter(row => row.expiresAt > now);
        setSnapshot({ root, sessionId, rows: visible });
        const next = visible.reduce((earliest, row) => Math.min(earliest, row.expiresAt), Infinity);
        if (Number.isFinite(next)) expiration = setTimeout(() => {
          setSnapshot(current => current && { ...current, rows: current.rows.filter(row => row.expiresAt > Date.now()) });
          void load();
        }, Math.min(2_147_483_647, next - now + 1));
      } catch (error) {
        if (current === seq) console.warn("[turn-changes] 无法读取文件变更:", error);
      }
    };
    void load();
    const off = window.electronAPI.turnFileChanges.onChange((project, sid) => {
      if (project === root && sid === sessionId) void load();
    });
    const offError = window.electronAPI.turnFileChanges.onError((project, sid) => {
      if (project === root && sid === sessionId) toast(uiText("turnFileChanges.recordError"));
    });
    return () => { seq++; clearTimeout(expiration); off(); offError(); };
  }, [root, sessionId, active]);
  return snapshot?.root === root && snapshot.sessionId === sessionId ? snapshot.rows : [];
}

/** Only attach records whose original assistant entry is still in the visible branch. */
export function turnFileChangeRows(messages: readonly ChatMessage[], turns: Map<number, TurnPresentation>, records: readonly TurnFileChangeSummary[]) {
  const result = new Map<number, TurnFileChangeSummary[]>();
  for (const record of records) {
    let index = messages.findIndex(message => message.role === "ai" && message.entryId === record.anchorEntryId);
    if (index < 0 && record.source === "delegated" && record.detached) {
      for (let i = messages.length - 1; i >= 0; i--) if (messages[i]!.role === "ai") { index = i; break; }
      if (index < 0) index = messages.length - 1;
    }
    if (index < 0) continue;
    const turn = turns.get(index);
    if (turn?.active) continue;
    const row = [...(turn?.finalEntries.keys() ?? [])].at(-1) ?? turn?.last ?? index;
    result.set(row, [...(result.get(row) ?? []), record]);
  }
  return result;
}

export function TurnFileChangesCard({ root, sessionId, record, busy }: {
  root: string; sessionId: string; record: TurnFileChangeSummary; busy: boolean;
}): JSX.Element {
  useUiLocale();
  const filesId = useId();
  const [expanded, setExpanded] = useState(false);
  const [showAllFiles, setShowAllFiles] = useState(false);
  const [pending, setPending] = useState(false);
  const [diffs, setDiffs] = useState<Map<string, string> | null>(null);
  const hasDiff = record.files.some(file => file.hasDiff);
  useEffect(() => {
    if (!expanded || !hasDiff) return;
    let current = true;
    void window.electronAPI.turnFileChanges.details(root, sessionId, record.id).then(details => {
      if (current) setDiffs(new Map(details.map(file => [file.path, file.diff])));
    }).catch(error => {
      if (!current) return;
      setDiffs(new Map());
      console.warn("[turn-changes] 无法读取变更内容:", error);
    });
    return () => { current = false; };
  }, [expanded, hasDiff, record.id, root, sessionId]);
  const applied = record.files.some(file => file.state === "applied");
  const reverted = record.files.some(file => file.state === "reverted");
  const unavailable = record.files.some(file => file.unavailable);
  const partial = record.files.some(file => file.added === null || file.removed === null);
  const title = uiText(record.source === "delegated" ? "turnFileChanges.delegatedTitle" : "turnFileChanges.title", { count: record.files.length });
  const added = record.files.reduce((sum, file) => sum + (file.added ?? 0), 0);
  const removed = record.files.reduce((sum, file) => sum + (file.removed ?? 0), 0);
  const hiddenFileCount = record.files.length - FILE_PREVIEW_LIMIT;
  const visibleFiles = showAllFiles ? record.files : record.files.slice(0, FILE_PREVIEW_LIMIT);
  const act = async (action: "undo" | "redo") => {
    setPending(true);
    try { await window.electronAPI.turnFileChanges.apply(root, sessionId, record.id, action); }
    catch (error) { toast(appText(error instanceof Error ? error.message : String(error))); }
    finally { setPending(false); }
  };
  return <section className="turn-file-changes" aria-label={title}>
    <div className="turn-file-changes-header">
      <div className="turn-file-changes-heading">
        <span className="turn-file-changes-icon" aria-hidden="true">
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
            <rect x="4" y="3" width="16" height="18" rx="3"/><path d="M12 7v6M9 10h6M9 17h6"/>
          </svg>
        </span>
        <div><div>{title}</div>
          {record.detached && <div className="turn-file-changes-muted">{uiText("turnFileChanges.detached")}</div>}
          <div className="turn-file-changes-count"><span className="text-success">+{added}</span>{" "}<span className="text-danger">-{removed}</span>{partial ? " · " + uiText("turnFileChanges.partial") : ""}</div>
        </div>
      </div>
      <div className="turn-file-changes-actions">
        {applied && <button type="button" disabled={busy || pending || unavailable} title={unavailable ? uiText("turnFileChanges.restoreUnavailable") : undefined} onClick={() => void act("undo")}>{uiText("turnFileChanges.undo")}</button>}
        {reverted && <button type="button" disabled={busy || pending || unavailable} title={unavailable ? uiText("turnFileChanges.restoreUnavailable") : undefined} onClick={() => void act("redo")}>{uiText("turnFileChanges.redo")}</button>}
        <button type="button" aria-expanded={expanded} onClick={() => {
          if (expanded) setDiffs(null);
          setExpanded(!expanded);
        }}>
          {uiText(expanded ? "turnFileChanges.hide" : "turnFileChanges.view")}
        </button>
      </div>
    </div>
    <div className="turn-file-changes-files" id={filesId}>
      {visibleFiles.map(file => {
        const diff = expanded ? diffs?.get(file.path) : undefined;
        return <div className="turn-file-changes-file" key={file.path}>
          <div className="turn-file-changes-row">
            <span className="turn-file-changes-path" title={file.path}>{file.path}</span>
            {file.state === "reverted" && <span className="turn-file-changes-muted">{uiText("turnFileChanges.reverted")}</span>}
            {file.unavailable && file.added !== null && <span className="turn-file-changes-muted">{uiText("turnFileChanges.restoreUnavailable")}</span>}
            {file.added === null || file.removed === null
              ? <span className="turn-file-changes-muted">{uiText(file.unavailable ? "turnFileChanges.unavailable" : "turnFileChanges.uncounted")}</span>
              : <span className="turn-file-changes-count"><span className="text-success">+{file.added}</span>{" "}<span className="text-danger">-{file.removed}</span></span>}
          </div>
          {expanded && <div className={`turn-file-changes-diff${diff ? "" : " turn-file-changes-muted"}`}>
            {diff ? <DiffView text={diff} filePath={file.path} format="unified" />
              : uiText(diffs === null && file.hasDiff ? "turnFileChanges.diffLoading" : "turnFileChanges.diffUnavailable")}
          </div>}
        </div>;
      })}
    </div>
    {hiddenFileCount > 0 && <button type="button" className="turn-file-changes-more" aria-controls={filesId}
      aria-expanded={showAllFiles} onClick={() => setShowAllFiles(current => !current)}>
      {showAllFiles ? uiText("turnFileChanges.hideFiles") : uiText("turnFileChanges.showMoreFiles", { count: hiddenFileCount })}
      <span className="turn-file-changes-chevron" aria-hidden="true" />
    </button>}
  </section>;
}
