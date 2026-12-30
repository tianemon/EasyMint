import { useLayoutEffect, useRef, useState, type DragEvent } from "react";
import { Check, Ellipsis, Folder, FolderOpen, FolderPlus, FolderMinus, Pencil, Pin, PinOff, X } from "lucide-react";
import type { PaperItem } from "@shared/paper/client";
import type { Folder as FolderDoc, Note } from "@shared/paper/model";
import { Btn, Dialog, Sync, uid, useBack, usePaper } from "../../../renderer/src/components/paper/common";
import { useRowMenu } from "../../../renderer/src/components/paper/RowMenu";

type Group = PaperItem & { doc: FolderDoc };
export type FolderMode = { kind: "filter" } | { kind: "move" | "drag"; id: string };

export function folderIndex(items: PaperItem[]) {
  const groups = items
    .filter((row): row is Group => row.doc.kind === "folder" && !row.doc.trashed)
    .sort(
      (a, b) =>
        Number(!!b.doc.pinned) - Number(!!a.doc.pinned) ||
        a.doc.title.localeCompare(b.doc.title, undefined, { numeric: true }),
    );
  const byId = new Map(groups.map((g) => [g.id, g]));
  const valid = (id?: string) => (id && byId.has(id) ? id : "");
  const counts = new Map<string, number>();
  let total = 0;
  for (const item of items) {
    const n = item.draft?.doc ?? item.doc;
    if (n.kind !== "note" || n.trashed || item.doc.trashed) continue;
    const key = valid(n.folder);
    counts.set(key, (counts.get(key) ?? 0) + 1);
    total++;
  }
  return { groups, byId, valid, counts, total };
}

// The drawer belongs to the list column, even when that column is centered
// inside a wider window. Modal top-layer positioning uses viewport coordinates.
export function NoteFolders({
  index,
  current,
  mode,
  select,
  close,
}: {
  index: ReturnType<typeof folderIndex>;
  current: string;
  mode: FolderMode;
  select: (key: string) => void;
  close: () => void;
}) {
  const { words: w, port, view, showError } = usePaper();
  const dialog = useRef<HTMLDialogElement>(null);
  const menu = useRowMenu();
  const [editing, edit] = useState<Group | "new">();
  const [name, rename] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const moving = mode.kind !== "filter" ? view.items.find((i) => i.id === mode.id) : undefined;
  const destination = mode.kind !== "filter";
  const dragging = mode.kind === "drag";
  const [over, setOver] = useState<string>();
  const doc = moving?.draft?.doc.trashed ? moving.doc : (moving?.draft?.doc ?? moving?.doc);
  const selected = destination ? index.valid(doc?.kind === "note" ? doc.folder : undefined) : current;
  useBack(() => {
    if (!saving) close();
    return true;
  });
  useLayoutEffect(() => {
    const node = dialog.current!;
    const column = node.parentElement!;
    function place() {
      const box = column.getBoundingClientRect();
      Object.assign(node.style, {
        left: box.left + "px",
        top: box.top + "px",
        height: box.height + "px",
        maxWidth: box.width + "px",
      });
    }
    place();
    if (dragging) node.show();
    else {
      node.showModal();
      node.querySelector<HTMLButtonElement>('[aria-current="true"]')?.focus();
    }
    const resize = new ResizeObserver(place);
    resize.observe(column);
    window.addEventListener("resize", place);
    return () => {
      resize.disconnect();
      window.removeEventListener("resize", place);
      node.close();
    };
  }, [dragging]);
  function start(item: Group | "new") {
    rename(item === "new" ? "" : item.doc.title);
    setError("");
    edit(item);
  }
  async function choose(id: string) {
    if (!destination) select(id);
    else if (!moving || moving.doc.trashed || doc?.kind !== "note" || moving.conflict || moving.draft?.error) {
      throw Error(w.stale);
    } else if (id !== selected) {
      const note: Note = { ...doc, folder: id || undefined };
      await port.command({ type: "edit", id: moving.id, from: doc, doc: note });
    }
    close();
  }
  async function save() {
    const title = name.trim();
    if (!editing || !title || saving) return;
    const row = editing === "new" ? undefined : editing;
    if (index.groups.some((g) => g.id !== row?.id && g.doc.title === title)) {
      setError(w.life.groupExists);
      return;
    }
    setSaving(true);
    try {
      const id = row?.id ?? uid();
      await port.command({ type: "edit", id, from: row?.doc, doc: { ...row?.doc, kind: "folder", title } });
      if (!row) await choose(id);
      edit(undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }
  function dropTarget(id: string, apply: () => void) {
    if (!dragging) return {};
    return {
      "data-drop": over === id,
      onDragOver(e: DragEvent) {
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        setOver(id);
      },
      onDragLeave() {
        setOver(undefined);
      },
      onDrop(e: DragEvent) {
        e.preventDefault();
        e.stopPropagation();
        setOver(undefined);
        apply();
      },
    };
  }
  function moveTo(id: string) {
    if (saving) return;
    setSaving(true);
    void choose(id).catch((e) => {
      setSaving(false);
      showError(e);
      close();
    });
  }
  function row(id: string, title: string, item?: Group) {
    const active = id === selected;
    const Icon = !id ? FolderMinus : active ? FolderOpen : Folder;
    const update = (doc: FolderDoc) => port.command({ type: "edit", id, from: item?.doc, doc });
    const actions =
      item && !destination
        ? [
            {
              icon: item.doc.pinned ? PinOff : Pin,
              label: item.doc.pinned ? w.unpin : w.pin,
              run: () => update({ ...item.doc, pinned: !item.doc.pinned }),
            },
            { icon: Pencil, label: w.rename, run: () => start(item) },
            {
              label: w.life.removeGroup,
              confirm: title,
              hint: w.life.removeGroupHint,
              run: async () => {
                await update({ ...item.doc, trashed: true });
                if (active) select("all");
              },
            },
          ]
        : undefined;
    return (
      <div className="note-group-row" key={id} data-current={active}>
        <button
          type="button"
          className="note-group"
          aria-current={active}
          aria-label={title}
          title={title}
          {...menu.bind(actions ?? false)}
          {...dropTarget(id, () => moveTo(id))}
          disabled={saving}
          onClick={() => moveTo(id)}
        >
          <Icon size={17} strokeWidth={1.7} />
          <span>{title}</span>
          {active && destination ? (
            <Check size={16} />
          ) : (
            <small>{id === "all" ? index.total : (index.counts.get(id) ?? 0)}</small>
          )}
        </button>
        {actions && (
          <button
            className="note-group-more"
            type="button"
            aria-label={w.menu + " · " + title}
            aria-haspopup="dialog"
            onClick={(e) => menu.openAt(e.currentTarget, actions)}
          >
            <Ellipsis size={17} />
          </button>
        )}
      </div>
    );
  }
  const label = destination ? w.life.moveGroup : w.life.groups;
  return (
    <>
      <dialog
        className="note-folders"
        aria-label={label}
        ref={dialog}
        onCancel={(e) => {
          e.preventDefault();
          if (!saving) close();
        }}
        onClick={(e) => {
          if (e.target === dialog.current && !saving) close();
        }}
      >
        <div className="note-folders-body" data-drag={dragging}>
          <header className="pp-row">
            <strong className="pp-grow">{label}</strong>
            <Btn icon={X} quiet label={w.close} onClick={close} />
          </header>
          <button
            type="button"
            className="note-new-folder"
            onClick={() => start("new")}
            {...dropTarget("new", () => start("new"))}
          >
            <FolderPlus size={17} />
            {w.life.newGroup}
          </button>
          <div className="pp-scroll">
            {!destination && row("all", w.allNotes)}
            {index.groups.map((group, i) => (
              <div key={group.id}>
                {group.doc.pinned && !i && (
                  <h2>
                    <Pin size={12} />
                    {w.pin}
                  </h2>
                )}
                {!group.doc.pinned && index.groups[i - 1]?.doc.pinned && <h2>{w.life.groups}</h2>}
                {row(group.id, group.doc.title, group)}
              </div>
            ))}
            {row("", w.none)}
          </div>
          {!destination && <Sync />}
        </div>
      </dialog>
      {menu.popup}
      {editing && (
        <Dialog
          title={editing === "new" ? w.life.newGroup : w.renameFolder}
          close={() => {
            if (!saving) {
              edit(undefined);
              if (dragging) close();
            }
          }}
        >
          <form
            className="pp-stack"
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <input
              autoFocus
              aria-label={w.folderName}
              placeholder={w.folderName}
              value={name}
              disabled={saving}
              onChange={(e) => {
                rename(e.target.value);
                setError("");
              }}
            />
            {error && <p role="alert">{error}</p>}
            <button type="submit" className="pp-btn pp-primary" disabled={saving || !name.trim()}>
              {w.save}
            </button>
          </form>
        </Dialog>
      )}
    </>
  );
}
