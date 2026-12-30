import { useRowMenu } from "../../../renderer/src/components/paper/RowMenu";
import { useState, useRef, useEffect } from "react";
import {
  ArrowLeft,
  Folder,
  File,
  FolderPlus,
  Upload,
  RefreshCw,
  Trash2,
  Download,
  MoreHorizontal,
  Undo2,
  Search,
  ArrowUpDown,
  SlidersHorizontal,
} from "lucide-react";
import { EmptyTrash } from "../../../renderer/src/components/paper/Trash";
import { LifeHeader, MoreMenu } from "../../../renderer/src/components/paper/Life";
import { Btn, Dialog, usePaper, useBack, uid } from "../../../renderer/src/components/paper/common";
import { partSize } from "@shared/paper/model";
import { categories, type Item, type Kind } from "../model";
import "./library.css";
type Listing = { rows: Item[]; total: number };
type Mode = "upload" | "new" | "move" | "delete" | "details" | "restore" | "filter" | "sort";
function join(p: string, name: string) {
  return p ? p + "/" + name : name;
}
function size(n: number) {
  return n < 1024 ? n + " B" : n < 1048576 ? (n / 1024).toFixed(1) + " KB" : (n / 1048576).toFixed(1) + " MB";
}
export function Library() {
  const rowMenu = useRowMenu();
  const { port, view, words, saveFile, pickFiles } = usePaper();
  const w = words.library;
  const [dir, setDir] = useState(""),
    [trash, setTrash] = useState(false),
    [search, find] = useState(""),
    [kind, filter] = useState<Kind>(),
    [sort, order] = useState("name");
  const [items, setItems] = useState<Item[]>([]),
    [error, fail] = useState(""),
    [progress, busy] = useState(""),
    [reload, refresh] = useState(0);
  const [mode, dialog] = useState<Mode>(),
    [item, choose] = useState<Item>(),
    [name, setName] = useState(""),
    [preview, show] = useState<{ url?: string; text?: string }>();
  const picker = useRef<HTMLInputElement>(null);
  const call = <T,>(input: Record<string, unknown>) =>
    port.command<T>({ type: "remote", query: { action: "library", input } });
  const up = () => {
    if (search || kind) {
      find("");
      filter(undefined);
    } else if (trash) setTrash(false);
    else setDir(dir.split("/").slice(0, -1).join("/"));
  };
  useBack(() => {
    if (mode || !(dir || trash || search || kind)) return false;
    up();
    return true;
  });
  useEffect(() => setItems([]), [dir, trash, kind, search]);
  useEffect(() => {
    let current = true;
    if (!view.connected) {
      setItems([]);
      return;
    }
    const timer = setTimeout(
      () => {
        void call<Listing>({
          method: "list",
          path: dir,
          recursive: !!search.trim() || !!kind,
          query: search.trim(),
          kind,
          sort,
          trash,
        }).then(
          (data) => {
            if (current) {
              setItems(data.rows);
              fail("");
            }
          },
          (e) => {
            if (current) {
              setItems([]);
              fail(String(e));
            }
          },
        );
      },
      search ? 180 : 0,
    );
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [port, dir, trash, search, kind, sort, view.connected, view.refreshed, reload]);
  useEffect(
    () => () => {
      if (preview?.url) URL.revokeObjectURL(preview.url);
    },
    [preview],
  );
  const close = () => {
    if (!progress) {
      show(undefined);
      dialog(undefined);
      fail("");
    }
  };
  function open(row: Item) {
    if (!trash && row.kind === "folder") {
      setDir(row.path);
      find("");
      filter(undefined);
      return;
    }
    choose(row);
    setName(row.path);
    dialog(trash ? "restore" : "details");
  }
  async function act(label: string, task: () => Promise<void>, keep = false) {
    if (progress) return;
    fail("");
    busy(label);
    try {
      await task();
      if (!keep) {
        dialog(undefined);
        show(undefined);
        refresh((n) => n + 1);
      }
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
    } finally {
      busy("");
    }
  }
  const upload = async (files: File[]) => {
    for (const f of files) {
      const id = uid();
      for (let offset = 0; offset < f.size || offset === 0; offset += partSize) {
        busy(f.name + " · " + Math.floor((offset * 100) / (f.size || 1)) + "%");
        const data = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(f.slice(offset, offset + partSize));
        });
        await call({ method: "upload", path: join(dir, f.name), id, offset, size: f.size, data });
      }
    }
  };
  const load = async (row: Item, download: boolean) => {
    const parts: BlobPart[] = [];
    for (let offset = 0; offset < row.size || offset === 0; offset += partSize) {
      busy(row.name + " · " + Math.floor((offset * 100) / (row.size || 1)) + "%");
      const { data } = await call<{ data: string }>({ method: "read", path: row.path, offset, version: row.version });
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      if (bytes.length !== Math.min(partSize, row.size - offset)) throw Error(words.broken);
      parts.push(bytes);
    }
    const blob = new Blob(parts);
    if (download) await saveFile(row.name, blob);
    else if (image(row)) show({ url: URL.createObjectURL(blob) });
    else show({ text: await blob.text() });
  };
  const image = (r: Item) => /\.(png|jpg|jpeg|gif|webp|avif)$/i.test(r.name);
  const canPreview = (r: Item) => image(r) || r.kind === "code" || /\.(txt|md|svg|html?|csv|log|tsv)$/i.test(r.name);
  const mutate = () =>
    act(w.save, async () => {
      if (mode === "new") await call({ method: "mkdir", path: join(dir, name) });
      else if (mode === "restore") await call({ method: "restore", trashId: item!.trashId, to: name });
      else
        await call({
          method: mode,
          path: item!.path,
          version: item!.version,
          ...(mode === "move" ? { to: name } : {}),
        });
    });
  const sorts = ["name", "modified", "size"] as const;
  const locked = !!progress || !view.connected;
  const message = !view.connected ? w.offline : progress || error;
  return (
    <div className="lib-page">
      {rowMenu.popup}
      <LifeHeader title={trash ? w.trash : words.life.libraryTitle}>
        {trash && !search && !kind && <EmptyTrash section="library" ids={items.flatMap(row=>row.trashId?[row.trashId]:[])} refresh={()=>refresh(n=>n+1)}/>}
        {!trash && <Btn primary label={w.upload} icon={Upload} disabled={locked}
          onClick={() => pickFiles ? dialog("upload") : picker.current?.click()}>{w.upload}</Btn>}
        <MoreMenu disabled={locked}>
          {!trash && <Btn icon={FolderPlus} label={w.new} onClick={()=>{ setName("");dialog("new"); }}>{w.new}</Btn>}
          <Btn icon={ArrowUpDown} label={w.sort} onClick={()=>dialog("sort")}>{w.sort}</Btn>
          <Btn icon={RefreshCw} label={w.refresh} onClick={()=>{close();refresh(n=>n+1)}}>{w.refresh}</Btn>
          {!trash && <Btn icon={Trash2} label={w.trash} onClick={()=>{close();find("");filter(undefined);setTrash(true)}}>{w.trash}</Btn>}
        </MoreMenu>
      </LifeHeader>
      <input hidden ref={picker} type="file" multiple accept={pickFiles ? "image/*,video/*" : undefined}
        onChange={e => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          if (files.length) void act(w.upload, () => upload(files));
        }}/>
      {!!dir && !trash && <div className="pp-row"><Btn icon={ArrowLeft} label={words.back} onClick={up} disabled={!!progress}/><strong>{dir}</strong></div>}
      <div className="pp-row lib-tools">
        <label className="lib-search pp-grow">
          <Search size={16} />
          <input placeholder={w.search} value={search} onChange={(e) => find(e.target.value)} />
        </label>
        <Btn icon={SlidersHorizontal} label={w.filter} active={!!kind} onClick={() => dialog("filter")}>
          {kind ? w[kind] : null}
        </Btn>

      </div>
      {message && !mode && <p role="status">{message}</p>}
      {!items.length && !message && <p className="pp-empty">{search || kind ? w.none : w.empty}</p>}
      {items.map((row) => (
        <div key={row.trashId ?? row.path} className="lib-entry" {...rowMenu.bind(!trash && !locked && {
          label: w.delete,
          run: () => { choose(row); setName(row.path); dialog("delete"); },
        })}>
          <button disabled={locked} onClick={() => open(row)}>
            {row.kind === "folder" ? <Folder size={21} /> : <File size={20} />}
            <span>
              {row.name}
              <small>
                {trash || search || kind ? row.path + " · " : ""}
                {row.kind === "folder" ? w.folder : size(row.size)} · {new Date(row.modified).toLocaleDateString()}
              </small>
            </span>
          </button>
          <Btn
            label={trash ? w.restore : w.details}
            icon={trash ? Undo2 : MoreHorizontal}
            disabled={locked}
            onClick={() => {
              choose(row);
              setName(row.path);
              dialog(trash ? "restore" : "details");
            }}
          />
        </div>
      ))}
      {mode && (
        <Dialog title={mode === "details" ? item!.name : w[mode]} close={close}>
          <div className="lib-form">
            {mode === "upload" && pickFiles && <>
              <Btn icon={File} label={words.life.chooseFiles} disabled={locked} onClick={()=>void act(w.upload,()=>pickFiles(dir))}>{words.life.chooseFiles}</Btn>
              <Btn icon={Upload} label={words.life.media} disabled={locked} onClick={()=>{close();picker.current?.click()}}>{words.life.media}</Btn>
            </>}
            {mode === "filter" &&
              [undefined, ...categories].map((k) => (
                <Btn
                  key={k ?? "all"}
                  label={k ? w[k] : w.all}
                  active={kind === k}
                  onClick={() => {
                    filter(k);
                    close();
                  }}
                />
              ))}
            {mode === "sort" &&
              sorts.map((s) => (
                <Btn
                  key={s}
                  label={w[s]}
                  active={sort === s}
                  onClick={() => {
                    order(s);
                    close();
                  }}
                />
              ))}
            {mode === "details" && item && (
              <>
                <small>{item.path}</small>
                {preview?.url && <img alt={item.name} src={preview.url} />}
                {preview?.text !== undefined && <pre>{preview.text}</pre>}
                {item.kind !== "folder" && (
                  <>
                    {canPreview(item) && !preview && (
                      <Btn
                        label={w.preview}
                        disabled={locked}
                        onClick={() => void act(w.preview, () => load(item, false), true)}
                      />
                    )}
                    <Btn
                      icon={Download}
                      label={w.download}
                      disabled={locked}
                      onClick={() => void act(w.download, () => load(item, true), true)}
                    >
                      {w.download}
                    </Btn>
                  </>
                )}
                <Btn label={w.move} disabled={locked} onClick={() => dialog("move")} />
                <Btn label={w.delete} disabled={locked} onClick={() => dialog("delete")} />
              </>
            )}
            {mode === "delete" && (
              <p>
                {w.confirm} {item?.path}
              </p>
            )}
            {["move", "new", "restore"].includes(mode) && (
              <label>
                {mode === "new" ? w.folderName : w.path}
                <input autoFocus value={name} onChange={(e) => setName(e.target.value)} />
              </label>
            )}
            {["move", "new", "restore", "delete"].includes(mode) && (
              <Btn
                primary
                label={mode === "delete" ? w.delete : w.save}
                disabled={locked || !name.trim()}
                onClick={() => void mutate()}
              />
            )}
            {message && <p role="status">{message}</p>}
          </div>
        </Dialog>
      )}
    </div>
  );
}
