import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ChevronDown, Check, Download, LoaderCircle, RefreshCw, X, type LucideIcon } from "lucide-react";
import {
  partSize,
  same,
  type AssetRef,
  type Job,
  type PaperDoc,
  type RichNode,
  type Submission,
} from "@shared/paper/model";
import type { PaperItem, PaperPort, PaperView } from "@shared/paper/client";
import copy from "./copy.json";

export type Words = typeof copy.zh;
export type SaveFile = (name: string, blob: Blob) => Promise<void>;
export type Jump = { id: string; item?: string; asset?: AssetRef };
interface Environment {
  port: PaperPort;
  view: PaperView;
  words: Words;
  showError: (error: unknown) => void;
  saveFile: SaveFile;
  onChat: () => void;
  backStack: Set<() => boolean>;
  mobile: boolean;
}
export const PaperContext = createContext<Environment | undefined>(undefined);
export const usePaper = () => useContext(PaperContext)!;
export const uid = () => crypto.randomUUID();

export function useBack(handler: () => boolean) {
  const { backStack } = usePaper();
  const latest = useRef(handler);
  latest.current = handler;
  useLayoutEffect(() => {
    const call = () => latest.current();
    backStack.add(call);
    return () => {
      backStack.delete(call);
    };
  }, [backStack]);
}

export function Btn({
  icon: Icon,
  label,
  active,
  children,
  onClick,
  disabled,
  primary,
  quiet,
  small,
  retainFocus,
}: {
  icon?: LucideIcon;
  label: string;
  active?: boolean;
  children?: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  primary?: boolean;
  quiet?: boolean;
  small?: boolean;
  retainFocus?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      className={["pp-btn", primary ? "pp-primary" : "", quiet ? "pp-quiet" : "", small ? "pp-small" : ""].join(" ")}
      disabled={disabled}
      onPointerDown={(event) => {
        if (retainFocus) event.preventDefault();
      }}
      onClick={onClick}
    >
      {Icon && <Icon size={small ? 15 : 18} strokeWidth={1.8} aria-hidden="true" />}
      {children ?? (!Icon ? label : null)}
    </button>
  );
}

export function Toggle({
  label,
  checked,
  change,
  disabled,
}: {
  label: string;
  checked: boolean;
  change: (value: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className="pp-toggle"
      role="switch"
      aria-checked={checked}
      onClick={() => change(!checked)}
      disabled={disabled}
    >
      {label}
      <span>
        <i />
      </span>
    </button>
  );
}

export function Dialog({
  title,
  children,
  close,
  wide = false,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
  wide?: boolean;
}) {
  const { words } = usePaper();
  const ref = useRef<HTMLDialogElement>(null);
  useBack(() => {
    close();
    return true;
  });
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className={"pp-dialog" + (wide ? " pp-wide" : "")}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
    >
      <div>
        <header className="pp-row">
          <strong className="pp-grow">{title}</strong>
          <Btn icon={X} label={words.close} onClick={close} quiet />
        </header>
        {children}
      </div>
    </dialog>
  );
}

export function EditField({
  label,
  value,
  placeholder,
  onSave,
  close,
}: {
  label: string;
  value: string;
  placeholder?: string;
  onSave: (value: string) => void;
  close: () => void;
}) {
  const [text, set] = useState(value);
  const { words } = usePaper();
  return (
    <Dialog title={label} close={close}>
      <form
        className="pp-stack"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim()) {
            onSave(text.trim());
            close();
          }
        }}
      >
        <input
          aria-label={label}
          placeholder={placeholder ?? label}
          value={text}
          onChange={(e) => set(e.target.value)}
          autoFocus
        />
        <button type="submit" className="pp-btn pp-primary" disabled={!text.trim()}>
          {words.save}
        </button>
      </form>
    </Dialog>
  );
}

export function Picker({
  value,
  items,
  label,
  onPick,
}: {
  value: string;
  items: [string, string][];
  label: string;
  onPick: (s: string) => void;
}) {
  return (
    <label className="pp-picker">
      <select aria-label={label} value={value} onChange={(e) => onPick(e.target.value)}>
        {items.map(([id, name]) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
      </select>
      <ChevronDown size={14} />
    </label>
  );
}

export function Sync({ item }: { item?: PaperItem }) {
  const { view, words, port } = usePaper();
  const pending = item?.pending ?? view.items.some((i) => i.pending);
  const label = view.error
    ? words.retry
    : pending
      ? words.pending
      : view.busy
        ? words.syncing
        : view.connected
          ? words.synced
          : words.offline;
  return (
    <Btn
      small
      quiet
      icon={view.busy ? LoaderCircle : pending || view.error || !view.connected ? RefreshCw : Check}
      label={words.sync}
      onClick={() => void port.command({ type: "sync" })}
    >
      <span className="pp-sync">{label}</span>
    </Btn>
  );
}

export function useJobs(id: string) {
  const { port, view, showError } = usePaper();
  const [jobs, set] = useState<Job[]>([]);
  const counter = useRef(0);
  const refresh = useCallback(() => {
    const token = ++counter.current;
    if (!view.connected || !view.ready) return;
    void port
      .command<Job[]>({ type: "remote", query: { action: "jobs", page: id } })
      .then((value) => {
        if (counter.current === token) set(value);
      })
      .catch(showError);
  }, [view.connected, view.ready, port, id, showError]);
  useEffect(() => {
    refresh();
    return () => {
      counter.current++;
    };
  }, [refresh, view.refreshed]);
  useEffect(() => {
    if (!view.connected || !jobs.some((job) => job.status === "running")) return;
    const timer = setInterval(refresh, 3000);
    return () => clearInterval(timer);
  }, [jobs, refresh, view.connected]);
  const pending = view.pending.filter((r) => r.page === id);
  function submit(data: Submission["data"]) {
    const request = { id: uid(), generation: view.generation, page: id, data };
    return port.command({ type: "submit", request }).then(() => request.id);
  }
  return { jobs, pending, submit, refresh };
}

export function Pending({ requests }: { requests: Submission[] }) {
  const { port, words, showError } = usePaper();
  return requests.map((request) => (
    <div key={request.id} className="pp-row pp-message">
      <span className="pp-grow">{words.queued}</span>
      <Btn
        label={words.withdraw}
        small
        onClick={() => void port.command({ type: "withdraw", id: request.id }).catch(showError)}
      />
    </div>
  ));
}

/** The UI can get ahead of the last committed IDB / SQLite transaction. Only
 * reconcile external edits when the newest local edit has been acknowledged. */
export function useDraft<T extends PaperDoc>(item: PaperItem) {
  const { port, showError } = usePaper();
  const [value, setValue] = useState(item.doc as T);
  const current = useRef(value);
  const pending = useRef(0);
  const [failure, setFailure] = useState(false);
  const [written, setWritten] = useState(0);
  const last = useRef(item.doc as T);
  useLayoutEffect(() => {
    if (pending.current || failure) return;
    const data = port.view().items.find((row) => row.id === item.id)?.doc as T | undefined;
    if (data && !same(data, current.current)) {
      current.current = data;
      last.current = data;
      setValue(data);
    }
  }, [item.id, item.doc, port, written, failure]);
  const update = useCallback(
    (next: T, force = false) => {
      const from = force || failure ? last.current : current.current;
      if (!force && same(next, from)) return;
      pending.current++;
      current.current = next;
      setValue(next);
      void port
        .command({ type: "edit", id: item.id, doc: next, from })
        .then(() => {
          last.current = next;
          setFailure(false);
        })
        .catch((error) => {
          setFailure(true);
          showError(error);
        })
        .finally(() => {
          if (--pending.current === 0) setWritten((v) => v + 1);
        });
    },
    [item.id, port, showError, failure],
  );
  return { value, current, update, failure, retry: () => update(current.current, true) };
}

export function newNoteBody(): RichNode {
  return { type: "doc", content: [{ type: "paragraph", attrs: { id: uid() } }] };
}
export function localDay(date = new Date()) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}
export function safeName(value: string) {
  const clean = value.replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").trim();
  return !clean || clean === "." || clean === ".." ? "MiBo" : clean;
}

export async function storeFile(port: PaperPort, file: File): Promise<AssetRef> {
  const asset = {
    id: uid(),
    size: file.size,
    mime: file.type || "application/octet-stream",
    name: safeName(file.name),
  };
  for (let offset = 0; offset < file.size || offset === 0; offset += partSize) {
    const data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file.slice(offset, offset + partSize));
    });
    await port.command({ type: "asset-add", id: asset.id, offset, data });
  }
  return asset;
}

export async function fetchFile(port: PaperPort, asset: AssetRef) {
  const parts: BlobPart[] = [];
  for (let offset = 0; offset < asset.size || offset === 0; offset += partSize) {
    const data = await port.command<string>({ type: "asset-read", asset, offset });
    const raw = atob(data);
    if (raw.length !== Math.min(partSize, asset.size - offset)) throw new Error(copy.zh.broken);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    parts.push(bytes);
  }
  return new Blob(parts, { type: asset.mime });
}
export const isPhoto = (a: AssetRef) => /^image\/(png|jpeg|gif|webp|avif)$/i.test(a.mime);

export function DownloadFile({ asset }: { asset: AssetRef }) {
  const { port, saveFile, showError, words } = usePaper();
  return (
    <Btn
      icon={Download}
      label={words.download}
      onClick={() =>
        void fetchFile(port, asset)
          .then((file) => saveFile(asset.name, file))
          .catch(showError)
      }
    />
  );
}
