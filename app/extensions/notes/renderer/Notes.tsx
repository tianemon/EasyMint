import { useRowMenu } from "../../../renderer/src/components/paper/RowMenu";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { usePageMotion } from "../../../renderer/src/components/paper/motion";
import type { Editor } from "@tiptap/core";
import {
  ChevronLeft,
  CheckSquare,
  Share2,
  Download,
  Ellipsis,
  Folder,
  FolderInput,
  History,
  ImagePlus,
  NotebookPen,
  Pin,
  PinOff,
  RotateCcw,
  Search,
  Send,
  Trash2,
  X,
} from "lucide-react";
import { assets, hasNoteContent, plain, tasks, type AssetRef, type Note, type Revision } from "@shared/paper/model";
import type { PaperItem } from "@shared/paper/client";
import {
  Btn,
  Dialog,
  DownloadFile,
  Picker,
  Sync,
  fetchFile,
  isPhoto,
  newNoteBody,
  safeName,
  storeFile,
  uid,
  useBack,
  useDraft,
  usePaper,
  type Jump,
} from "../../../renderer/src/components/paper/common";
import { fileNode, RichEditor, selectedText } from "./RichEditor";
import { NoteActions } from "./NoteActions";
import { EmptyTrash } from "../../../renderer/src/components/paper/Trash";
import { NoteFolders, folderIndex, type FolderMode } from "./NoteFolders";
import { LifeHeader, MoreMenu, LifeDock } from "../../../renderer/src/components/paper/Life";
import "./notes.css";

async function exportNote(
  note: Note,
  title: string,
  { saveFile, port }: Pick<ReturnType<typeof usePaper>, "saveFile" | "port">,
) {
  const { markdown } = await import("./markdown");
  const refs = assets({ ...note, stationery: undefined });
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

// Keep the image local to this editor instance. Only the asset reference is synced.
function useStationeryImage(value: Note["stationery"]) {
  const { port, view } = usePaper();
  const [photo, setPhoto] = useState<{ id: string; url: string }>();
  const { id, name, mime, size } = typeof value === "object" ? value : {};
  useEffect(() => {
    if (!id || !name || !mime || !size) return;
    let active = true;
    let url: string | undefined;
    void fetchFile(port, { id, name, mime, size }).then(blob => {
      if (active) {
        url = URL.createObjectURL(blob);
        setPhoto({ id, url });
      }
    }).catch(() => { if (active) setPhoto(undefined); });
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [port, id, name, mime, size, view.connected]);
  return photo && photo.id === id ? photo.url : undefined;
}

function NoteEditor({ entry, exit, fresh, jump, folders }: { entry: PaperItem; folders: ReturnType<typeof folderIndex>["groups"]; exit: () => void; fresh: boolean; jump?: Jump }) {
  const { port, words: w, showError, view, saveFile, goBack } = usePaper();
  const { value: note, current, update } = useDraft<Note>(entry, fresh);
  const blank = fresh && !hasNoteContent(note);
  useLayoutEffect(() => {
    if (!fresh) return;
    const finish = () => { void port.command({type:"finish-note",id:entry.id}).catch(showError); };
    const background = () => {
      if (document.hidden) void port.command({type:"checkpoint-note",id:entry.id}).catch(showError);
    };
    document.addEventListener("visibilitychange",background);
    return () => { document.removeEventListener("visibilitychange",background); finish(); };
  }, [fresh, entry.id, port, showError]);
  const [menu, setMenu] = useState<"options" | "action" | "history" | "trash">();
  const [previous, setPrevious] = useState<Revision | null>();
  const [asset, setAsset] = useState<AssetRef>();
  const [share, setShare] = useState("");
  const editor = useRef<Editor | undefined>(undefined);
  const title = note.title || plain(note.body).split("\n")[0] || w.untitled;
  const [paper, setPaper] = useState<Note["stationery"]>();
  const [uploading, uploadingPhoto] = useState(false);
  const [photoError, setPhotoError] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const pendingPhoto = useRef(0);
  const visiblePaper = menu === "options" ? paper : note.stationery;
  const image = useStationeryImage(visiblePaper);
  const paperType = typeof visiblePaper === "object" ? "photo" : visiblePaper ?? "plain";
  async function selectPhoto(file: File) {
    const ticket = ++pendingPhoto.current;
    uploadingPhoto(true);
    setPhotoError(false);
    const url = URL.createObjectURL(file);
    try {
      if (!/^image\/(png|jpeg|gif|webp|avif)$/i.test(file.type)) throw Error(w.life.invalidPhoto);
      const probe = new Image();
      probe.src = url;
      await probe.decode();
      if (ticket !== pendingPhoto.current) return;
      const asset = await storeFile(port, file);
      if (ticket === pendingPhoto.current) setPaper(asset);
    } catch {
      if (ticket === pendingPhoto.current) setPhotoError(true);
    } finally {
      URL.revokeObjectURL(url);
      if (ticket === pendingPhoto.current) uploadingPhoto(false);
    }
  }
  const [tag, setTag] = useState("");
  const [folder, setFolder] = useState("");
  function options() {
    ++pendingPhoto.current;
    uploadingPhoto(false);
    setPhotoError(false);
    setPaper(note.stationery);
    setTag(note.tags?.join(", ") ?? "");
    setFolder(folders.find(item=>item.id===note.folder)?.id ?? "");
    setMenu("options");
  }
  const close = () => { ++pendingPhoto.current; setMenu(undefined); };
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
    <section className="pp-editor" data-stationery={paperType}
      style={image ? { "--note-photo": 'url("' + image + '")' } as React.CSSProperties : undefined}>
      <div className="pp-row pp-nav">
        <Btn icon={ChevronLeft} label={w.back} quiet onClick={goBack} />
        {!blank && <Sync item={entry} />}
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
          disabled={blank}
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
        autoFocus={fresh}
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
            {view.noteStationery && <div className="note-paper-options" role="group" aria-label={w.life.stationery}>
              <strong>{w.life.stationery}</strong>
              <div className="note-paper-choices">
                {(["plain", "ruled", "grid", "dots"] as const).map(key => (
                  <button key={key} type="button" aria-pressed={paperType === key} disabled={uploading}
                    onClick={() => { setPaper(key === "plain" ? undefined : key); setPhotoError(false); }}>
                    <span data-pattern={key} />{key === "ruled" ? w.life.ruled : w[key]}
                  </button>
                ))}
              </div>
              <input hidden type="file" ref={fileInput} accept="image/png,image/jpeg,image/webp,image/avif,image/gif"
                onChange={event => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = "";
                  if (file) void selectPhoto(file);
                }} />
              <Btn icon={ImagePlus} label={w.life.customImage} active={paperType === "photo"} disabled={uploading}
                onClick={() => fileInput.current?.click()}>
                {image && <img src={image} alt="" />}
                {uploading ? w.loadingAsset : w.life.customImage}
              </Btn>
              <small>{photoError ? w.life.invalidPhoto : w.life.paperHint}</small>
            </div>}
            <div className="pp-row pp-wrap">
              <Btn
                icon={History}
                label={w.previous}
                disabled={!view.connected || entry.rev < 2}
                onClick={() => void history()}
              >
                {w.previous}
              </Btn>
              <Btn icon={Download} label={w.markdown} disabled={blank} onClick={() => void download().catch(showError)}>
                {w.markdown}
              </Btn>
              <Btn icon={Trash2} label={w.delete} disabled={blank} onClick={() => setMenu("trash")} />
            </div>
            <Btn
              label={w.done}
              primary
              disabled={uploading}
              onClick={() => {
                update({
                  ...current.current,
                  ...(view.noteStationery ? { stationery: paper } : {}),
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
  const rowMenu = useRowMenu();
  const { port, view, words: w, showError, saveFile, mobile } = usePaper();
  const transition = usePageMotion();
  const list = useRef<HTMLDivElement>(null);
  const overview = useRef<{ scroll: number; id: string } | null>(null);
  const [id, setId] = useState(jump?.id);
  const [fresh, setFresh] = useState<PaperItem>();
  const [query, setQuery] = useState("");
  const [drawer, setDrawer] = useState<FolderMode>();
  const moving = useRef<string | undefined>(undefined);
  const [sharing, setSharing] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [filter, setFilter] = useState("all");
  const [tag, setTag] = useState("");
  const [todo, setTodo] = useState(false);
  const [trash, setTrash] = useState(false);
  const creating = useRef(false);
  const index = useMemo(()=>folderIndex(view.items),[view.items]);
  const folder = filter && filter !== "all" && !index.byId.has(filter) ? "all" : filter;
  const folderName = folder === "all" ? w.notes : index.byId.get(folder)?.doc.title ?? w.none;
  function openDropZone(event:DragEvent<HTMLElement>) {
    const id = moving.current;
    if (!id || drawer || event.clientX > event.currentTarget.getBoundingClientRect().left + 76) return;
    event.preventDefault();
    setDrawer({kind:"drag",id});
  }
  const saved = view.items.find(i=>i.id===id);
  const current = saved ? (saved.doc.kind === "note" && !saved.doc.trashed ? saved : undefined)
    : fresh?.id === id ? fresh : undefined;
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
          view.items.flatMap(({doc}) => doc.kind==="note" && !doc.trashed &&
            (folder==="all" || index.valid(doc.folder)===folder) ? (doc.tags??[]) : []),
        ),
      ),
    [view.items, folder, index],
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
          ((folder !== "all" && index.valid(n.folder) !== folder) ||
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
    setFresh(undefined);
  };
  useBack(() => {
    if (id) {
      if (fresh && !saved) { exit(); return true; }
      transition(".pp-editor", exit, `[data-note-id="${CSS.escape(id)}"]`, true);
      return true;
    }
    if (query) {
      setQuery("");
      return true;
    }
    if (trash) {
      setTrash(false);
      return true;
    }
    if (folder !== "all" || tag || todo) {
      filterBy("all");
      return true;
    }
    return false;
  });
  function filterBy(key: string) {
    if (key !== folder) { overview.current=null; exit(); }
    setFilter(key);
    setQuery("");
    setTag("");
    setTodo(false);
    if (list.current) list.current.scrollTop = 0;
  }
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
        folder: index.valid(folder) || undefined,
        tags: tag ? [tag] : [],
        body,
      };
      // Keep a blank editor outside the replica. A pre-filled attachment is
      // already content, so it must survive even when the user returns at once.
      if (jump?.asset) await port.command({ type: "edit", id: key, doc });
      setFresh({ id:key, doc, rev:0, modified:Date.now(), pending:false });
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
  return (
    <div className="pp-notes" data-open={!!current}>
      {rowMenu.popup}
      <aside className="pp-list" onDragEnter={openDropZone} onDragOver={openDropZone}
        onDropCapture={event=>{
          if ((event.target as Element).closest(".note-folders [data-drop]")) moving.current=undefined;
        }}>
        <LifeHeader title={trash ? w.recycle : folderName}
          leading={!trash && <button type="button" className="pp-btn pp-quiet note-folder-trigger" aria-label={w.life.groups}
            aria-haspopup="dialog" title={w.life.groups} aria-expanded={!!drawer}
            onClick={()=>setDrawer({kind:"filter"})}><Folder size={20} strokeWidth={1.8}/></button>}>
          {trash ? <EmptyTrash section="notes" /> : <>
            <MoreMenu>
              <Btn icon={Share2} label={w.life.share} disabled={!notes.length}
                onClick={() => { setSharing(true)}}>{w.life.share}</Btn>
              <Btn icon={Trash2} label={w.recycle} onClick={() => {
                 setTrash(true); setQuery(""); exit();
              }}>{w.recycle}</Btn>
            </MoreMenu>
          </>}
        </LifeHeader>
        <div className="pp-row pp-search">
          <Search size={16} />
          <input aria-label={w.search} placeholder={w.searchTip} className="pp-grow"
            value={query} onChange={(event) => setQuery(event.target.value)} />
          {query && <Btn icon={X} quiet label={w.clear} small onClick={() => setQuery("")} />}
        </div>
        {!trash && (
          <div className="life-tabs note-tags">
            <button
              type="button"
              aria-pressed={!todo && !tag}
              onClick={() => {
                setTag("");
                setTodo(false);
                if (list.current) list.current.scrollTop = 0;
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
        {drawer && !trash && <NoteFolders index={index} mode={drawer} current={folder}
          select={filterBy} close={()=>setDrawer(undefined)}/>}
        <div className="pp-scroll note-items" ref={list}>
          {notes.map(({ item, note, content, open, total }, position) => {
            const name = note.title || content.split("\n")[0] || w.untitled;
            const pinned = !!note.pinned && !trash;
            const cover = !trash && assets({ ...note, stationery: undefined }).find(isPhoto);
            const subtitle = note.title ? content : content.split("\n").slice(1).join(" ");
            const folderName = note.folder && index.byId.get(note.folder)?.doc.title;
            return (
              <div className="note-strip" key={item.id} data-pinned={pinned}>
                {(!position || pinned !== !!notes[position - 1]?.note.pinned) && !trash && (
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
                  draggable={!trash&&!mobile&&!item.draft&&!item.conflict}
                  onDragStart={event=>{
                    moving.current=item.id;
                    event.dataTransfer.effectAllowed="move";
                    event.dataTransfer.setData("application/x-easymint-note","move");
                  }}
                  onDragEnd={event=>{
                    if (!moving.current) return;
                    moving.current=undefined;
                    // Chromium can acknowledge a move on a dynamically opened
                    // dialog with dragend only. Never act on Escape or outside it.
                    const target = document.elementFromPoint(event.clientX,event.clientY)
                      ?.closest<HTMLButtonElement>('.note-folders [data-drop="true"]');
                    if (event.dataTransfer.dropEffect==="move" && target) target.click();
                    else setDrawer(d=>d?.kind==="drag"?undefined:d);
                  }}
                  {...rowMenu.bind(!trash && [{
                    label: w.life.moveGroup, icon: FolderInput,
                    run: () => setDrawer({kind:"move",id:item.id}),
                  }, {
                    label: w.delete, confirm: name, hint: w.activePlans,
                    run: async () => {
                      await port.command({ type: "edit", id: item.id, from: note, doc: { ...note, trashed: true } });
                      if (id === item.id) exit();
                    },
                  }])}
                  aria-current={item.id === id}
                  onClick={(event) => {
                    if (!trash && !current) {
                      overview.current = { scroll: list.current?.scrollTop ?? 0, id: item.id };
                      transition(event.currentTarget, () => setId(item.id), ".pp-editor");
                    } else if (!trash) {
                      if (overview.current) overview.current.id = item.id;
                      if (id!==item.id) setFresh(undefined);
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
              {trash ? <Trash2 size={32} strokeWidth={1.5}/> : <NotebookPen size={40} strokeWidth={1.6} />}
              <p>{trash ? w.trashEmpty : search || tag || todo ? w.noMatch : w.noNote}</p>
            </div>
          )}
        </div>
        {!view.connected && <Sync />}
        {!trash && (
          <LifeDock
            hint={w.life.askNotes}
            icon={NotebookPen}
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
      {current && <NoteEditor key={current.id} entry={current} folders={index.groups} fresh={current.id === fresh?.id} exit={exit} jump={jump} />}
    </div>
  );
}
