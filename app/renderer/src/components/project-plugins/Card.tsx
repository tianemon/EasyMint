import { useEffect, useState, useRef } from "react";
import { Check, ChevronRight, Search, Pin, PinOff, RefreshCw, Send } from "lucide-react";
import type { CardItem, CardNode, ProjectCard } from "@shared/project-plugins";
import type { ChatMessage } from "../chat-utils";
import { useUiLocale } from "../../lib/i18n";
import { label, request } from "./use-project-plugins";
import "./project.css";

type Receipt = { uiId: string; revision: number; fallback: string };
export function cardRows(messages: readonly ChatMessage[]) {
  const calls = new Set<string>(),
    latest = new Map<string, { index: number; ref: Receipt }>();
  messages.forEach((message, index) => {
    if (message.role !== "ai" || message.outOfContext || message.forwarded) return;
    for (const e of message.entries ?? []) {
      if (e.kind === "tool_use" && e.name === "render_ui" && e.id) calls.add(e.id);
      if (e.kind !== "tool_result" || e.isError || !(e.name === "render_ui" || calls.has(e.toolUseId))) continue;
      try {
        const ref = JSON.parse(e.content);
        if (
          ref?.state === "stored" &&
          typeof ref.uiId === "string" &&
          typeof ref.fallback === "string" &&
          Number.isSafeInteger(ref.revision)
        )
          latest.set(ref.uiId, { index, ref });
      } catch {
        /* An invalid receipt remains ordinary tool output. */
      }
    }
  });
  const rows = new Map<number, Receipt[]>();
  for (const { index, ref } of latest.values()) rows.set(index, [...(rows.get(index) ?? []), ref]);
  return rows;
}
function Checklist({
  node,
  selected,
  disabled,
  onSelect,
}: {
  node: CardNode;
  selected: string[];
  disabled: boolean;
  onSelect: (v: string[]) => void;
}) {
  const [filter, search] = useState("");
  const [closed, toggle] = useState<Set<string>>(() => new Set());
  const groups = new Map<string, CardItem[]>(),
    checked = new Set(selected);
  const needle = filter.trim().toLowerCase();
  const rows = node.items ?? [];
  for (const row of rows) {
    if (needle && !(row.label + " " + (row.detail ?? "")).toLowerCase().includes(needle)) continue;
    const name =
      node.groupBy === "detail"
        ? (row.detail ?? "")
        : node.groupBy === "folder"
          ? row.label.replaceAll("\\", "/").split("/").slice(0, -1).join("/")
          : "";
    const parts = groups.get(name) ?? [];
    parts.push(row);
    groups.set(name, parts);
  }
  return (
    <>
      {rows.length > 5 && (
        <label className="ep-filter">
          <Search size={14} />
          <input value={filter} onChange={(e) => search(e.target.value)} placeholder={label("filter")} />
        </label>
      )}
      <div className="ep-items">
        {!groups.size && <small>{label("none")}</small>}
        {[...groups].map(([name, parts]) => {
          const collapsed = closed.has(name) && !needle;
          return (
            <div key={name} className="ep-group">
              {name && (
                <button
                  type="button"
                  className="ep-folder"
                  aria-expanded={!collapsed}
                  disabled={!!needle}
                  onClick={() => {
                    const next = new Set(closed);
                    if (collapsed) next.delete(name);
                    else next.add(name);
                    toggle(next);
                  }}
                >
                  <ChevronRight size={13} data-expanded={String(!collapsed)} />
                  {name}
                  <small>{parts.length}</small>
                </button>
              )}
              {!collapsed &&
                parts.map((row) => {
                  const on = checked.has(row.id);
                  return (
                    <button
                      key={row.id}
                      type="button"
                      role="checkbox"
                      aria-checked={on}
                      disabled={disabled}
                      onClick={() => onSelect(on ? selected.filter((x) => x !== row.id) : [...selected, row.id])}
                    >
                      <span className="ep-tick">{on && <Check size={12} />}</span>
                      <span>{row.label}</span>
                      {row.detail !== name && <small>{row.detail ?? row.value}</small>}
                    </button>
                  );
                })}
            </div>
          );
        })}
      </div>
    </>
  );
}
export function selectedFields(card: ProjectCard, button: CardNode) {
  const fields = new Set(button.fields ?? []);
  const selection = Object.create(null) as ProjectCard["values"];
  const refs = Object.create(null) as Record<string, string>;
  const visit = (node: CardNode) => {
    if (node.id && fields.has(node.id) && (node.type === "input" || node.type === "checklist")) {
      selection[node.id] = card.values[node.id] ?? (node.type === "input" ? "" : []);
      if (node.dataRef) refs[node.id] = node.dataRef;
    }
    node.children?.forEach(visit);
  };
  visit(card.root);
  return { selection, ...(Object.keys(refs).length ? { refs } : {}) };
}
type Props = Receipt & {
  project: string;
  sessionId: string;
  onSubmit?: (text: string) => Promise<unknown>;
  pinned?: boolean;
};
export function Card({ project, sessionId, uiId, revision, fallback, onSubmit, pinned = false }: Props) {
  useUiLocale();
  const [card, set] = useState<ProjectCard>(),
    [error, fail] = useState(""),
    [busy, wait] = useState(false),
    [pin, mark] = useState(pinned);
  const id = { sessionId, uiId, revision };
  const [retry, reload] = useState(0);
  const live = useRef(0);
  const sequence = useRef<Promise<unknown>>(Promise.resolve());
  const values = useRef<ProjectCard["values"]>({});
  const version = useRef(0);
  const editing = useRef(0),
    sending = useRef(false);
  useEffect(() => {
    const epoch = ++live.current;
    const fetch = () => {
      const at = editing.current;
      sequence.current = sequence.current
        .then(async () => {
          if (epoch !== live.current || at !== editing.current) return;
          const v = await request<ProjectCard>(project, { ...id, action: "card" });
          if (epoch !== live.current || at !== editing.current) return;
          values.current = v.values;
          version.current = v.version;
          set(v);
          mark(v.pinned ?? pinned);
          fail("");
        })
        .catch((e) => {
          if (epoch === live.current) fail(String(e));
        });
    };
    fetch();
    const off = window.electronAPI?.projectPlugins?.changed((p, changed) => {
      if (p === project && (!changed || changed === uiId)) fetch();
    });
    return () => {
      live.current++;
      off?.();
    };
  }, [project, sessionId, uiId, revision, retry]);
  function select(key: string, value: string | string[]) {
    editing.current++;
    const next = (values.current = { ...values.current, [key]: value });
    set((c) => c && { ...c, values: next, receipt: undefined });
    const epoch = live.current;
    sequence.current = sequence.current
      .then(async () => {
        if (epoch !== live.current) return;
        const result = await request<ProjectCard>(project, {
          ...id,
          action: "select",
          version: version.current,
          values: next,
        });
        if (epoch !== live.current) return;
        version.current = result.version;
      })
      .catch((e) => {
        if (epoch === live.current) {
          fail(String(e));
          live.current++;
        }
      });
  }
  async function action(button?: CardNode) {
    if (!card || busy || sending.current) return;
    sending.current = true;
    wait(true);
    const epoch = live.current;
    try {
      await sequence.current;
      if (epoch !== live.current) return;
      if (!button) {
        await request(project, { ...id, action: "pin", title: pin ? null : card.root.title || fallback });
        mark(!pin);
        return;
      }
      if (button.action === "submit") {
        const current = await request<ProjectCard>(project, { ...id, action: "card" });
        if (epoch !== live.current) return;
        if (current.stale || current.version !== version.current) throw Error(label("stale"));
        const contribution = selectedFields(current, button);
        const ok = await onSubmit?.(button.title + "\n" + JSON.stringify({ uiId, revision, ...contribution }));
        if (ok !== true) throw Error(label("notSent"));
      } else {
        const result = await request<ProjectCard>(project, {
          ...id,
          action: "act",
          version: version.current,
          button: button.action,
        });
        if (epoch === live.current) set(result);
      }
    } catch (e) {
      fail(String(e));
    } finally {
      sending.current = false;
      wait(false);
    }
  }
  const locked = busy || !!card?.stale || !!error;
  function render(n: CardNode, key: string): JSX.Element {
    const rows = n.items ?? [],
      field = n.id ?? "",
      value = card?.values[field];
    const selected = Array.isArray(value) ? value : [];
    const max = rows.reduce((m, r) => Math.max(m, Math.abs(r.value ?? 0)), 1);
    return (
      <div className={"ep-node ep-" + n.type} key={key}>
        {n.title && n.type !== "button" && <strong>{n.title}</strong>}
        {n.text && <span>{n.text}</span>}
        {n.type === "input" && (
          <input
            aria-label={n.title || field}
            disabled={locked}
            placeholder={n.placeholder}
            value={typeof value === "string" ? value : ""}
            onChange={(e) => select(field, e.target.value)}
          />
        )}
        {n.type === "button" && (
          <button
            className="ep-action"
            disabled={locked || (n.action === "submit" && !onSubmit)}
            onClick={() => void action(n)}
          >
            {n.action === "submit" && <Send size={14} />}
            {n.title}
          </button>
        )}
        {n.type === "checklist" ? (
          <Checklist node={n} selected={selected} disabled={locked} onSelect={(next) => select(field, next)} />
        ) : (
          rows.length > 0 && (
            <div className="ep-items">
              {rows.map((r) => (
                <div key={r.id}>
                  {n.type === "bars" && <i style={{ width: (Math.abs(r.value ?? 0) * 100) / max + "%" }} />}
                  <span>{r.label}</span>
                  <small>{r.detail ?? r.value}</small>
                </div>
              ))}
            </div>
          )
        )}
        {n.children?.map((child, i) => render(child, key + "-" + i))}
      </div>
    );
  }
  return (
    <section className="ep ep-card" aria-busy={busy}>
      {card && (
        <button
          className="ep-pin"
          aria-label={label(pin ? "unpin" : "pin")}
          disabled={busy}
          onClick={() => void action()}
        >
          {pin ? <PinOff size={15} /> : <Pin size={15} />}
        </button>
      )}
      {card ? render(card.root, "root") : <p>{fallback}</p>}
      {card?.receipt && <pre>{card.receipt}</pre>}
      {card?.stale && <p role="status">{label("stale")}</p>}
      {error && (
        <button className="ep-error" onClick={() => reload((n) => n + 1)}>
          <RefreshCw size={14} />
          {error}
        </button>
      )}
    </section>
  );
}
