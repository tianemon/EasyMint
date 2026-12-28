import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { usePageMotion } from "../../../renderer/src/components/paper/motion";
import type { Editor } from "@tiptap/core";
import {
  ArrowLeft,
  CheckSquare,
  Share2,
  Download,
  Ellipsis,
  Folder,
  FolderPlus,
  History,
  ListFilter,
  NotebookPen,
  Pin,
  PinOff,
  RotateCcw,
  Search,
  Send,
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
import { LifeHeader, LifeDock, BackAction } from "../../../renderer/src/components/paper/Life";
import "./notes.css";

async function exportNote(
  note: Note,
  title: string,
  { saveFile, port }: Pick<ReturnType<typeof usePaper>, "saveFile" | "port">,
) {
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
function Cover({ asset }: { asset: AssetRef }) {
  const { port, view } = usePaper();
  const [source, setSource] = useState("");
  const target = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!target.current || typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "120px" },
    );
    observer.observe(target.current);
    return () => observer.disconnect();
  }, []);
  const { id, mime, size, name } = asset;
  useEffect(() => {
    if (!visible) return;
    let alive = true,
      url: string | undefined;
    void fetchFile(port, { id, mime, size, name })
      .then((blob) => {
        if (alive) {
          url = URL.createObjectURL(blob);
          setSource(url);
        }
      })
      .catch(() => {
        if (alive) setSource("");
      });
    return () => {
      alive = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [port, id, mime, size, name, view.connected, visible]);
  return (
    <span ref={target} className="life-cover">
      {source && <img src={source} alt="" />}
    </span>
  );
}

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

function NoteEditor({ entry, exit, focus, jump }: { entry: PaperItem; exit: () => void; focus: boolean; jump?: Jump }) {
  const { port, words: w, showError, view, saveFile } = usePaper();
  const { value: note, current, update } = useDraft<Note>(entry);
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
  const download = () => exportNote(note, title, { saveFile, port });
  return (
    <section className="pp-editor">
      <div className="pp-row pp-nav">
        <BackAction />
        <Sync item={entry} />
        <div className="pp-grow" />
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
  const { port, view, words: w, showError, saveFile } = usePaper();
  const transition = usePageMotion();
  const list = useRef<HTMLDivElement>(null);
  const overview = useRef<{ scroll: number; id: string } | null>(null);
  const [id, setId] = useState(jump?.id);
  const [newId, setNewId] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState(false);
  const [searching, setSearching] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [folder, setFolder] = useState("all");
  const [tag, setTag] = useState("");
  const [todo, setTodo] = useState(false);
  const [trash, setTrash] = useState(false);
  const [editFolder, setEditFolder] = useState<string>();
  const creating = useRef(false);
  const folders = view.items.filter((item) => item.doc.kind === "folder" && !item.doc.trashed);
  const validFolder = (value?: string) => (folders.some((i) => i.id === value) ? value : "");
  const current = view.items.find((i) => i.id === id && i.doc.kind === "note" && !i.doc.trashed);
  useLayoutEffect(() => {
    if (!list.current || !overview.current) return;
    const { id: opened, scroll } = overview.current;
    const card = list.current.querySelector<HTMLElement>(`[data-note-id="${CSS.escape(opened)}"]`);
    if (current) card?.scrollIntoView({ block: "nearest" });
    else {
      list.current.scrollTop = scroll;
      card?.focus({ preventScroll: true });
      overview.current = null;
    }
  }, [current?.id]);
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
      const draft = item.draft?.doc;
      const n = draft?.kind === "note" && !draft.trashed && !item.doc.trashed ? draft : item.doc;
      if (n.kind !== "note" || !!n.trashed !== trash) return [];
      const content = plain(n.body);
      const checklist = tasks(n.body);
      const open = checklist.filter((t) => !t.checked).length;
      if (
        (!trash &&
          ((folder !== "all" && validFolder(n.folder) !== folder) ||
            (tag && !n.tags?.includes(tag)) ||
            (todo && !open))) ||
        (search && ![n.title, content, ...(n.tags ?? [])].join(" ").toLowerCase().includes(search))
      )
        return [];
      return [{ item, note: n, open, total: checklist.length, content }];
    })
    .sort((a, b) => Number(!!b.item.doc.pinned) - Number(!!a.item.doc.pinned) || b.item.modified - a.item.modified);
  const exit = () => {
    setId(undefined);
    setNewId("");
  };
  useBack(() => {
    if (id) {
      transition(".pp-editor", exit, `[data-note-id="${CSS.escape(id)}"]`, true);
      return true;
    }
    if (searching) {
      setSearching(false);
      setQuery("");
      return true;
    }
    if (filter) {
      setFilter(false);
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
        <LifeHeader title={trash ? w.recycle : w.notes}>
          <Btn
            icon={Search}
            label={w.search}
            quiet
            active={searching}
            onClick={() => {
              setSearching(!searching);
              setQuery("");
            }}
          />
          {!trash && (
            <Btn icon={Share2} label={w.life.share} quiet disabled={!notes.length} onClick={() => setSharing(true)} />
          )}
          {!trash && (
            <Btn
              icon={ListFilter}
              label={w.filter}
              quiet
              active={filter || folder !== "all"}
              onClick={() => setFilter(!filter)}
            />
          )}
          {trash && (
            <Btn
              icon={ArrowLeft}
              label={w.allNotes}
              quiet
              onClick={() => {
                setTrash(false);
                setQuery("");
                setSearching(false);
              }}
            />
          )}
        </LifeHeader>
        {searching && (
          <div className="pp-row pp-search">
            <Search size={16} />
            <input
              aria-label={w.search}
              autoFocus
              placeholder={w.searchTip}
              className="pp-grow"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <Btn
              icon={X}
              quiet
              label={w.clear}
              small
              onClick={() => {
                setQuery("");
                setSearching(false);
              }}
            />
          </div>
        )}
        {!trash && (
          <div className="life-tabs note-tags">
            <button
              type="button"
              aria-pressed={!todo && !tag}
              onClick={() => {
                setTag("");
                setTodo(false);
                setFolder("all");
              }}
            >
              {w.all}
            </button>
            <button
              type="button"
              aria-pressed={todo}
              onClick={() => {
                setTodo(!todo);
                setTag("");
              }}
            >
              {w.life.unfinished}
            </button>
            {tagList.map((t) => (
              <button
                type="button"
                key={t}
                aria-pressed={tag === t}
                onClick={() => {
                  setTag(tag === t ? "" : t);
                  setTodo(false);
                }}
              >
                {t}
              </button>
            ))}
          </div>
        )}
        {filter && !trash && (
          <Dialog title={w.life.organize} close={() => setFilter(false)}>
            <div className="pp-stack">
              <div className="pp-row pp-wrap">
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
              <Btn
                icon={Trash2}
                label={w.recycle}
                onClick={() => {
                  setFilter(false);
                  setTrash(true);
                  setQuery("");
                  setSearching(false);
                  exit();
                }}
              >
                {w.recycle}
              </Btn>
              <Sync />
              <Btn label={w.done} primary onClick={() => setFilter(false)} />
            </div>
          </Dialog>
        )}
        {!trash && folder !== "all" && (
          <div className="pp-row">
            <Btn label={w.clear} small icon={X} onClick={() => setFolder("all")}>
              {folders.find((f) => f.id === folder)?.doc.title ?? w.none}
            </Btn>
          </div>
        )}
        <div className="pp-scroll note-items" ref={list}>
          {notes.map(({ item, note, content, open, total }, index) => {
            const name = note.title || content.split("\n")[0] || w.untitled;
            const pinned = !!note.pinned && !trash;
            const cover = !trash && assets(note).find(isPhoto);
            const subtitle = note.title ? content : content.split("\n").slice(1).join(" ");
            const folderName = folders.find((f) => f.id === note.folder)?.doc.title;
            return (
              <div className="note-strip" key={item.id} data-pinned={pinned}>
                {(!index || pinned !== !!notes[index - 1]?.note.pinned) && !trash && (
                  <h2>
                    {pinned ? (
                      <>
                        <Pin size={13} />
                        {w.pin}
                      </>
                    ) : (
                      w.life.recent
                    )}
                  </h2>
                )}
                <button
                  type="button"
                  className="pp-list-row"
                  data-note-id={item.id}
                  aria-current={item.id === id}
                  onClick={(event) => {
                    if (!trash && !current) {
                      overview.current = { scroll: list.current?.scrollTop ?? 0, id: item.id };
                      transition(event.currentTarget, () => setId(item.id), ".pp-editor");
                    } else if (!trash) {
                      if (overview.current) overview.current.id = item.id;
                      setId(item.id);
                    }
                    else
                      void port
                        .command({ type: "edit", id: item.id, from: item.doc, doc: { ...note, trashed: false } })
                        .catch(showError);
                  }}
                >
                  <span className="note-copy">
                    <strong>{name}</strong>
                    {subtitle.trim() && <span className="pp-clamp">{subtitle}</span>}
                    <small className="note-meta">
                      <time>
                        {new Date(item.modified).toLocaleDateString(document.documentElement.lang || undefined, {
                          month: "short",
                          day: "numeric",
                        })}
                      </time>
                      {(note.tags?.length || folderName) && <span>{note.tags?.join(" · ") || folderName}</span>}
                      {total > 0 && (
                        <span aria-label={w.life.progress}>
                          <CheckSquare size={13} />
                          {total - open}/{total}
                        </span>
                      )}
                      {!item.draft && item.pending && <span>{w.pending}</span>}
                      {item.by === "mibo" && <span>{w.byMiBo}</span>}
                    </small>
                  </span>
                  {cover && <Cover key={cover.id} asset={cover} />}
                  {trash && <RotateCcw size={16} aria-label={w.restore} />}
                </button>
              </div>
            );
          })}
          {!notes.length && (
            <div className="pp-empty">
              <NotebookPen size={32} strokeWidth={1.4} />
              <p>{trash ? w.trashEmpty : search || tag || todo || folder !== "all" ? w.noMatch : w.noNote}</p>
            </div>
          )}
        </div>
        {!view.connected && <Sync />}
        {!trash && (
          <LifeDock
            hint={w.life.askNotes}
            icon={SquarePen}
            label={w.newNote}
            text={w.life.new}
            action={() => void create()}
          />
        )}
        {sharing && (
          <Dialog title={w.life.chooseNote} close={() => setSharing(false)}>
            <div className="pp-stack">
              {notes.map(({ item, note, content }) => {
                const name = note.title || content.split("\n")[0] || w.untitled;
                return (
                  <Btn
                    key={item.id}
                    icon={Download}
                    label={name}
                    disabled={exporting}
                    onClick={() => {
                      setExporting(true);
                      void exportNote(note, name, { port, saveFile })
                        .then(() => setSharing(false))
                        .catch(showError)
                        .finally(() => setExporting(false));
                    }}
                  >
                    <span className="pp-grow">{name}</span>
                  </Btn>
                );
              })}
            </div>
          </Dialog>
        )}
      </aside>
      {current && <NoteEditor key={current.id} entry={current} focus={current.id === newId} exit={exit} jump={jump} />}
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
