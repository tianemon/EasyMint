import { useEffect, useMemo, useRef, useState } from "react";
import type { Editor } from "@tiptap/core";
import {
  ArrowLeft,
  CheckSquare,
  ChevronRight,
  Download,
  Ellipsis,
  Folder,
  FolderPlus,
  History,
  ListFilter,
  Lock,
  NotebookPen,
  Pin,
  PinOff,
  Plus,
  RotateCcw,
  Search,
  Send,
  Settings2,
  SquarePen,
  Trash2,
  X,
} from "lucide-react";
import { assets, plain, tasks, type AssetRef, type Note, type Revision } from "@shared/paper/model";
import type { PaperItem } from "@shared/paper/client";
import {
  Btn,
  Dialog,
  DownloadFile,
  EditField,
  Picker,
  Sync,
  Toggle,
  fetchFile,
  isPhoto,
  newNoteBody,
  safeName,
  uid,
  useBack,
  useDraft,
  usePaper,
  type Jump,
} from "../../../renderer/src/components/paper/common";
import { fileNode, RichEditor, selectedText } from "./RichEditor";
import { NoteActions } from "./NoteActions";

function Original({ asset, close }: { asset: AssetRef; close: () => void }) {
  const { port, showError, view } = usePaper();
  const [url, set] = useState<string>();
  useEffect(() => {
    if (!isPhoto(asset)) return;
    let closed = false,
      source: string | undefined;
    void fetchFile(port, asset)
      .then((blob) => {
        if (!closed) {
          source = URL.createObjectURL(blob);
          set(source);
        }
      })
      .catch(showError);
    return () => {
      closed = true;
      if (source) URL.revokeObjectURL(source);
    };
  }, [port, asset, showError, view.connected]);
  return (
    <Dialog title={asset.name} close={close} wide>
      {url && <img src={url} className="pp-original" alt={asset.name} />}
      <div className="pp-row">
        <small className="pp-grow">
          {asset.mime} · {Math.ceil(asset.size / 1024)} KB
        </small>
        <DownloadFile asset={asset} />
      </div>
    </Dialog>
  );
}

function NoteEditor({
  entry,
  exit,
  focus,
  jump,
}: {
  entry: PaperItem;
  exit: () => void;
  focus: boolean;
  jump?: Jump;
}) {
  const { port, words: w, showError, view, saveFile } = usePaper();
  const { value: note, current, update, failure, retry } = useDraft<Note>(entry);
  const [menu, setMenu] = useState<"options" | "action" | "history" | "trash">();
  const [previous, setPrevious] = useState<Revision | null>();
  const [asset, setAsset] = useState<AssetRef>();
  const [share, setShare] = useState("");
  const editor = useRef<Editor | undefined>(undefined);
  const title = note.title || plain(note.body).split("\n")[0] || w.untitled;
  const folders = view.items.filter((i) => i.doc.kind === "folder" && !i.doc.trashed);
  const [tag, setTag] = useState("");
  const [folder, setFolder] = useState("");
  function options() {
    setTag(note.tags?.join(", ") ?? "");
    setFolder(note.folder ?? "");
    setMenu("options");
  }
  const close = () => setMenu(undefined);
  async function history() {
    setPrevious(undefined);
    setMenu("history");
    try {
      setPrevious(
        await port.command<Revision | null>({
          type: "remote",
          query: { action: "previous", id: entry.id, rev: entry.rev },
        }),
      );
    } catch (error) {
      close();
      showError(error);
    }
  }
  async function download() {
    const { markdown } = await import("./markdown");
    const refs = assets(note);
    const names = new Map(refs.map((file, i) => [file.id, "files/" + (i + 1) + "-" + safeName(file.name)]));
    const name = safeName(title);
    const text = (note.title ? "# " + note.title + "\n\n" : "") + markdown(note.body, names);
    if (!refs.length) return saveFile(name + ".md", new Blob([text], { type: "text/markdown" }));
    const JSZip = (await import("jszip")).default;
    const zip = new JSZip();
    zip.file(name + ".md", text);
    for (const file of refs) zip.file(names.get(file.id)!, await fetchFile(port, file));
    await saveFile(name + ".zip", await zip.generateAsync({ type: "blob" }));
  }
  return (
    <section className="pp-editor">
      <div className="pp-row pp-nav">
        <Sync item={entry} />
        <div className="pp-grow" />
        {note.personal && <Lock size={14} aria-label={w.private} />}
        <Btn
          icon={note.pinned ? PinOff : Pin}
          label={note.pinned ? w.unpin : w.pin}
          active={!!note.pinned}
          quiet
          onClick={() => update({ ...note, pinned: !note.pinned })}
        />
        <Btn
          label={w.act}
          icon={Send}
          retainFocus
          onClick={() => {
            setShare(selectedText(editor.current) || plain(current.current.body));
            setMenu("action");
          }}
        >
          <span className="pp-desktop-label">{w.act}</span>
        </Btn>
        <Btn icon={Ellipsis} label={w.organize} onClick={options} quiet />
      </div>
      {failure && (
        <Btn label={w.retry} onClick={retry}>
          {w.unsaved}
        </Btn>
      )}
      <input
        className="pp-title"
        aria-label={w.title}
        placeholder={w.title}
        value={note.title}
        onChange={(e) => update({ ...current.current, title: e.target.value })}
      />
      <RichEditor
        instance={editor}
        body={note.body}
        write={(body) => update({ ...current.current, body })}
        open={setAsset}
        autoFocus={focus}
        jump={jump?.id === entry.id ? jump.item : undefined}
      />
      {asset && <Original asset={asset} close={() => setAsset(undefined)} />}
      {menu === "options" && (
        <Dialog title={w.organize} close={close}>
          <div className="pp-stack">
            <div className="pp-row">
              <span className="pp-grow">{w.folder}</span>
              <Picker
                label={w.folder}
                value={folder}
                items={[["", w.none], ...folders.map((f) => [f.id, f.doc.title] as [string, string])]}
                onPick={setFolder}
              />
            </div>
            <label>
              {w.tags}
              <input value={tag} placeholder={w.tagTip} onChange={(e) => setTag(e.target.value)} />
            </label>
            <Toggle
              label={w.private}
              checked={!!note.personal}
              change={(personal) => update({ ...current.current, personal })}
            />
            <div className="pp-row pp-wrap">
              <Btn
                icon={History}
                label={w.previous}
                disabled={!view.connected || entry.rev < 2}
                onClick={() => void history()}
              >
                {w.previous}
              </Btn>
              <Btn icon={Download} label={w.markdown} onClick={() => void download().catch(showError)}>
                {w.markdown}
              </Btn>
              <Btn icon={Trash2} label={w.delete} onClick={() => setMenu("trash")} />
            </div>
            <Btn
              label={w.done}
              primary
              onClick={() => {
                update({
                  ...current.current,
                  folder: folder || undefined,
                  tags: [
                    ...new Set(
                      tag
                        .split(/[,，]/)
                        .map((t) => t.trim())
                        .filter(Boolean),
                    ),
                  ],
                });
                close();
              }}
            />
          </div>
        </Dialog>
      )}
      {menu === "history" && (
        <Dialog title={w.previous} close={close}>
          {previous?.doc.kind === "note" ? (
            <>
              <strong>{previous.doc.title}</strong>
              <p className="pp-note-preview">{plain(previous.doc.body)}</p>
              <Btn
                label={w.recover}
                primary
                onClick={() => {
                  if (previous.doc.kind === "note")
                    update({ ...current.current, title: previous.doc.title, body: previous.doc.body });
                  close();
                }}
              />
            </>
          ) : (
            <span>{previous === null ? w.noOld : w.opening}</span>
          )}
        </Dialog>
      )}
      {menu === "trash" && (
        <Dialog title={w.delete} close={close}>
          <p>{title}</p>
          <p>{w.activePlans}</p>
          <div className="pp-row">
            <Btn label={w.cancel} onClick={close} />
            <Btn
              label={w.delete}
              primary
              onClick={() => {
                update({ ...current.current, trashed: true });
                close();
                exit();
              }}
            />
          </div>
        </Dialog>
      )}
      {menu === "action" && <NoteActions id={entry.id} initial={share} close={close} />}
    </section>
  );
}

export function Notes({ jump }: { jump?: Jump }) {
  const { port, view, words: w, showError } = usePaper();
  const [id, setId] = useState(jump?.id);
  const [newId, setNewId] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState(false);
  const [folder, setFolder] = useState("all");
  const [tag, setTag] = useState("");
  const [todo, setTodo] = useState(false);
  const [trash, setTrash] = useState(false);
  const [settings, setSettings] = useState(false);
  const [editFolder, setEditFolder] = useState<string>();
  const creating = useRef(false);
  const folders = view.items.filter((item) => item.doc.kind === "folder" && !item.doc.trashed);
  const validFolder = (value?: string) => (folders.some((i) => i.id === value) ? value : "");
  const current = view.items.find((i) => i.id === id && i.doc.kind === "note" && !i.doc.trashed);
  const tagList = useMemo(
    () =>
      Array.from(
        new Set(
          view.items.flatMap((item) => (item.doc.kind === "note" && !item.doc.trashed ? (item.doc.tags ?? []) : [])),
        ),
      ),
    [view.items],
  );
  const search = query.trim().toLowerCase();
  const notes = view.items
    .flatMap((item) => {
      const n = item.doc;
      if (n.kind !== "note" || !!n.trashed !== trash) return [];
      const content = plain(n.body);
      const open = tasks(n.body).filter((t) => !t.checked).length;
      if (
        (!trash &&
          ((folder !== "all" && validFolder(n.folder) !== folder) ||
            (tag && !n.tags?.includes(tag)) ||
            (todo && !open))) ||
        (search && ![n.title, content, ...(n.tags ?? [])].join(" ").toLowerCase().includes(search))
      )
        return [];
      return [{ item, open, content }];
    })
    .sort((a, b) => Number(!!b.item.doc.pinned) - Number(!!a.item.doc.pinned) || b.item.modified - a.item.modified);
  const exit = () => {
    setId(undefined);
    setNewId("");
  };
  useBack(() => {
    if (id) {
      exit();
      return true;
    }
    if (trash) {
      setTrash(false);
      return true;
    }
    return false;
  });
  const create = async () => {
    if (creating.current) return;
    creating.current = true;
    try {
      const key = uid();
      const body = newNoteBody();
      if (jump?.asset) body.content!.unshift(fileNode(jump.asset) as Note["body"]);
      const doc: Note = {
        kind: "note",
        title: "",
        folder: validFolder(folder) || undefined,
        tags: tag ? [tag] : [],
        body,
      };
      await port.command({ type: "edit", id: key, doc });
      setNewId(key);
      setId(key);
      setQuery("");
      setTodo(false);
      setTrash(false);
    } catch (e) {
      showError(e);
    } finally {
      creating.current = false;
    }
  };
  const folderItem = folders.find((i) => i.id === editFolder);
  return (
    <div className="pp-notes" data-open={!!current}>
      <aside className="pp-list">
        <header className="pp-row pp-nav">
          <strong className="pp-grow">{trash ? w.recycle : w.allNotes}</strong>
          {!trash && <Btn icon={Settings2} label={w.settings} quiet onClick={() => setSettings(true)} />}
          <Btn
            icon={trash ? ArrowLeft : Trash2}
            label={trash ? w.back : w.recycle}
            quiet
            onClick={() => {
              setTrash(!trash);
              setQuery("");
              exit();
            }}
          />
          {!trash && <Btn icon={SquarePen} label={w.newNote} primary onClick={() => void create()} />}
        </header>
        <div className="pp-row pp-search">
          <Search size={16} />
          <input
            aria-label={w.search}
            placeholder={w.searchTip}
            className="pp-grow"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && <Btn icon={X} label={w.clear} quiet small onClick={() => setQuery("")} />}
          {!trash && (
            <Btn
              label={w.filter}
              icon={ListFilter}
              active={filter || !!tag || todo || folder !== "all"}
              small
              onClick={() => setFilter(!filter)}
            />
          )}
        </div>
        {filter && !trash && (
          <div className="pp-stack pp-filter">
            <div className="pp-row">
              <Picker
                value={folder}
                items={[["all", w.all], ["", w.none], ...folders.map((f) => [f.id, f.doc.title] as [string, string])]}
                label={w.folder}
                onPick={setFolder}
              />
              <Btn icon={FolderPlus} label={w.newFolder} onClick={() => setEditFolder("")} />
              {validFolder(folder) && (
                <Btn icon={Folder} label={w.renameFolder} onClick={() => setEditFolder(folder)} />
              )}
            </div>
            <div className="pp-scroller">
              <Btn label={w.openItems} active={todo} small onClick={() => setTodo(!todo)}>
                {w.openItems}
              </Btn>
              {tagList.map((t) => (
                <Btn key={t} label={t} active={tag === t} small onClick={() => setTag(t === tag ? "" : t)} />
              ))}
              {(!!tag || todo || folder !== "all") && (
                <Btn
                  label={w.clear}
                  small
                  onClick={() => {
                    setFolder("all");
                    setTag("");
                    setTodo(false);
                  }}
                />
              )}
            </div>
          </div>
        )}
        <div className="pp-scroll">
          {notes.map(({ item, content, open }) => {
            const name = item.doc.title || content.split("\n")[0] || w.untitled;
            return (
              <button
                key={item.id}
                className="pp-list-row"
                aria-current={item.id === id}
                onClick={() => {
                  if (!trash) setId(item.id);
                  else {
                    void port
                      .command({ type: "edit", id: item.id, from: item.doc, doc: { ...item.doc, trashed: false } })
                      .catch(showError);
                  }
                }}
              >
                <span className="pp-row">
                  {item.doc.pinned && <Pin size={13} />}
                  <strong className="pp-grow">{name}</strong>
                  {trash ? <RotateCcw size={16} aria-label={w.restore} /> : <ChevronRight size={14} />}
                </span>
                <span className="pp-clamp">{item.doc.title ? content : content.split("\n").slice(1).join(" ")}</span>
                <small className="pp-row">
                  {new Date(item.modified).toLocaleDateString(document.documentElement.lang || undefined, {
                    month: "short",
                    day: "numeric",
                  })}
                  {item.pending && w.pending}
                  {item.by === "mibo" && w.byMiBo}
                  {open > 0 && (
                    <>
                      <CheckSquare size={13} />
                      {open}
                    </>
                  )}
                </small>
              </button>
            );
          })}
          {!notes.length && (
            <div className="pp-empty">
              <NotebookPen size={32} strokeWidth={1.4} />
              <p>{trash ? w.trashEmpty : search || tag || todo ? w.noMatch : w.noNote}</p>
              {!trash && (
                <Btn label={w.newNote} icon={Plus} onClick={() => void create()}>
                  {w.newNote}
                </Btn>
              )}
            </div>
          )}
        </div>
        {!current && (
          <div className="pp-row pp-foot">
            <Sync />
          </div>
        )}
      </aside>
      {current && (
        <NoteEditor key={current.id} entry={current} focus={current.id === newId} exit={exit} jump={jump} />
      )}
      {settings && (
        <Dialog title={w.settings} close={() => setSettings(false)}>
          <Toggle
            label={w.agent}
            checked={view.agent}
            disabled={!view.connected}
            change={(agent) => void port.command({ type: "preferences", agent }).catch(showError)}
          />
          <p>{w.scopeTip}</p>
        </Dialog>
      )}
      {editFolder !== undefined && (
        <EditField
          label={editFolder ? w.renameFolder : w.newFolder}
          value={folderItem?.doc.title ?? ""}
          close={() => setEditFolder(undefined)}
          onSave={(title) => {
            const key = editFolder || uid();
            void port
              .command({ type: "edit", id: key, from: folderItem?.doc, doc: { kind: "folder", title } })
              .then(() => setFolder(key))
              .catch(showError);
          }}
        />
      )}
    </div>
  );
}
