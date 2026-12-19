import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { Bot, ChevronRight, LoaderCircle } from "lucide-react";
import type { SubagentRecord } from "@shared/subagent-history";
import { uiText, useUiLocale } from "../lib/i18n";
import { useDelegationStore } from "../stores/delegation-store";
import type { DelegationUiState } from "./DelegationProgress";
import { SubagentProcessView } from "./SubagentProcessView";
import { Modal } from "./ui/Modal";
import { DialogCloseButton } from "./ui/DialogCloseButton";

type Child = { delegationId: string; index: number; title: string; sessionFile?: string };
type Selection = { live: Child; detail?: string } | { history: unknown; result: string } | { list: true };
const OpenDrawer = createContext<((selection: Selection) => void) | undefined>(undefined);
export const useOpenSubagent = () => useContext(OpenDrawer);

export function SubagentTrigger({ onOpen }: { onOpen?: () => void }): JSX.Element {
  useUiLocale();
  const open = useOpenSubagent();
  const title = uiText("ui.SubagentDrawer.title");
  return <button type="button" className="chat-corner-action"
    data-em-tooltip={title} aria-label={title} aria-haspopup="dialog" onClick={() => { onOpen?.(); open?.({ list: true }); }}>
    <Bot size={16} aria-hidden="true" />
  </button>;
}

function isChild(value: unknown): value is Child {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<Child>;
  return typeof item.delegationId === "string" && !!item.delegationId && typeof item.title === "string"
    && typeof item.index === "number" && Number.isSafeInteger(item.index) && item.index >= 0
    && (item.sessionFile === undefined || typeof item.sessionFile === "string");
}

/** Keep the drawer above virtualized rows, but never reuse it across parent sessions. */
export function SubagentDrawerHost({ children, delegations, active, sessionId }: { children: ReactNode; delegations: DelegationUiState[]; active: boolean; sessionId: string }): JSX.Element {
  const [opened, setOpened] = useState<{ sessionId: string; selection: Selection }>();
  useEffect(() => { setOpened(undefined); }, [active, sessionId]);
  const open = useCallback((selection: Selection) => setOpened({ sessionId, selection }), [sessionId]);
  return <OpenDrawer.Provider value={open}>
    {children}
    {active && opened?.sessionId === sessionId && <Drawer sessionId={sessionId} selection={opened.selection} delegations={delegations} close={() => setOpened(undefined)} />}
  </OpenDrawer.Provider>;
}

function Drawer({ sessionId, selection, delegations, close }: { sessionId: string; selection: Selection; delegations: DelegationUiState[]; close: () => void }): JSX.Element {
  const locale = useUiLocale();
  const [position, setPosition] = useState(0);
  const [showList, setShowList] = useState("list" in selection);
  const [selectedId, setSelectedId] = useState<string>();
  const [records, setRecords] = useState<SubagentRecord[]>();
  const [error, setError] = useState<string>();
  const [revision, setRevision] = useState(0);
  const refresh = () => setRevision(value => value + 1);
  const tasks = "live" in selection ? [selection.live] : "history" in selection && Array.isArray(selection.history) ? selection.history.filter(isChild) : [];
  const child = selectedId ? undefined : tasks[position];
  // Never infer a target from a display title or a path supplied by an old message.
  const matches = records?.filter(item => selectedId ? item.id === selectedId
    : child && item.delegationId === child.delegationId && item.index === child.index);
  const record = matches?.length === 1 ? matches[0] : undefined;
  const delegationId = record?.delegationId ?? child?.delegationId;
  const index = record?.index ?? child?.index;
  const delegation = delegations.find(d => d.delegationId === delegationId);
  const task = delegation?.tasks.find(t => t.index === index);
  const agentTasks = useDelegationStore(s => s.agentTasks);
  const inSession = agentTasks.filter(t => t.sessionId === sessionId);
  const live = !!(delegation && !delegation.finished && task && (task.status === "running" || task.status === "pending"))
    || inSession.some(t => t.delegationId === delegationId && t.index === index);
  const busy = live || inSession.length > 0 || delegations.some(d => !d.finished);
  useEffect(() => {
    if (!sessionId || sessionId.startsWith("__new_")) { setRecords([]); return; }
    let polling = busy;
    let cancelled = false, timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const rows = await window.electronAPI.task.listSubagents(sessionId);
        if (cancelled) return;
        setRecords(rows); setError(undefined);
        polling = busy || rows.some(row => row.running);
      } catch (cause) {
        if (cancelled) return;
        setError(cause instanceof Error ? cause.message : String(cause));
      }
      if (polling) timer = setTimeout(load, 2500);
    };
    void load();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [sessionId, busy, revision]);

  const failure = error && <div role="alert" className="px-4 py-2 text-xs text-danger break-words">{error}
    <button type="button" className="ml-2 text-accent hover:underline" onClick={refresh}>{uiText("ui.ChatPanel.retry")}</button>
  </div>;
  if (showList) return <Modal overlayClassName="bg-black/20" onClose={close}>
    <div role="dialog" aria-modal="true" aria-label={uiText("ui.SubagentDrawer.title")}
      className="em-chat-drawer em-glass ml-auto flex flex-col w-[300px] max-w-full h-full rounded-l-[var(--radius-lg)] shadow-2xl animate-[drawer-in_200ms_ease-out]">
      <header className="em-asset-panel-header"><span>{uiText("ui.SubagentDrawer.title")}</span><DialogCloseButton onClick={close} /></header>
      {failure}
      <div className="em-chat-drawer-scroll space-y-1">
        {!error && !records?.length && <div role="status" className="flex h-full items-center justify-center text-xs text-text-muted">
          {records ? uiText("ui.SubagentDrawer.empty") : uiText("ui.EditorPanel.loading")}
        </div>}
        {records?.map(item => <button key={item.id} type="button" className="em-chat-drawer-item flex items-center gap-2"
          onClick={() => { setSelectedId(item.id); setShowList(false); }}>
          <Bot size={17} className="shrink-0 text-text-secondary" aria-hidden="true" />
          <span className="flex-1 min-w-0">
            <span className="line-clamp-2 break-words text-xs text-text-primary">{item.title || uiText("ui.SubagentProcessView.aiAssistant")}</span>
            <span className="mt-1 flex items-center gap-1 text-[length:var(--text-2xs)] text-text-secondary tabular-nums">
              {item.running && <LoaderCircle className="animate-spin text-accent" size={11} aria-hidden="true" />}
              {item.running ? uiText("ui.OutputWindow.running") : uiText("ui.OutputWindow.finished")}
              {item.updatedAt > 0 && <span>{new Date(item.updatedAt).toLocaleString(locale, { dateStyle: "short", timeStyle: "short" })}</span>}
            </span>
          </span>
          <ChevronRight size={14} className="shrink-0 text-text-muted" aria-hidden="true" />
        </button>)}
      </div>
    </div>
  </Modal>;

  return <SubagentProcessView key={selectedId ?? position} delegationId={delegationId ?? ""} index={index ?? 0}
    title={record?.title || child?.title || uiText("ui.SubagentProcessView.aiAssistant")} running={live || !!record?.running} onClose={close}
    resolvedModel={task?.resolvedModel} liveDelegation={live} followUps={record?.followUps} parentId={sessionId} recordId={record?.id} archived={record?.archived} onRefresh={refresh} onBack={() => { setShowList(true); refresh(); }}
    sessionFile={child?.sessionFile} fallback={selectedId ? undefined : "result" in selection ? selection.result : "live" in selection ? selection.detail : undefined}
    navigation={<>{failure}
      {!record && records && !live && <div className="px-4 py-2 text-xs text-text-muted">{selectedId ? uiText("ui.SubagentDrawer.missing") : uiText("ui.SubagentDrawer.legacy")}</div>}
      {!selectedId && tasks.length > 1 && <div className="flex flex-wrap gap-1 px-4 py-2 border-b border-border max-h-[25vh] overflow-y-auto">
        {tasks.map((item, i) => <button key={i} type="button" aria-pressed={position === i} onClick={() => setPosition(i)}
          className="truncate max-w-full px-2 py-1 text-xs rounded-[var(--radius-sm)] text-text-secondary hover:bg-surface-alt aria-pressed:bg-accent-bg aria-pressed:text-accent">
          {i + 1}. {item.title}
        </button>)}
      </div>}
    </>} />;
}
