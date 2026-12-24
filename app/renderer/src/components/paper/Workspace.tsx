import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import { CloudOff, RefreshCw, X } from "lucide-react";
import { plain, type PaperDoc, type Section } from "@shared/paper/model";
import type { PaperItem, PaperPort } from "@shared/paper/client";
import copy from "./copy.json";
import { Btn, Dialog, PaperContext, safeName, usePaper, type Jump, type SaveFile } from "./common";
import { Library } from "../../../../extensions/library/renderer/Library";
import { Ledger } from "../../../../extensions/ledger/renderer/Ledger";
import { Notes } from "../../../../extensions/notes/renderer/Notes";
import { Journals } from "../../../../extensions/journal/renderer/Journals";
import { Art } from "../../../../extensions/journal/renderer/Artwork";
import "./paper.css";

async function download(name: string, blob: Blob) {
  const a = document.createElement("a");
  a.download = safeName(name);
  a.href = URL.createObjectURL(blob);
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

interface Props {
  port: PaperPort;
  section: Section;
  locale: string;
  back: RefObject<(() => boolean) | null>;
  jump?: Jump;
  saveFile?: SaveFile;
  onChat: () => void;
  mobile?: boolean;
}

export function VersionPreview({ doc }: { doc: PaperDoc }) {
  return (
    <>
      <strong>{doc.title}</strong>
      {doc.kind === "note" && <p className="pp-note-preview">{plain(doc.body)}</p>}
      {doc.kind === "sheet" && <Art sheet={doc} />}
    </>
  );
}

function Conflicts({ items }: { items: PaperItem[] }) {
  const { words, port, showError } = usePaper();
  const [selected, set] = useState<string>();
  const current = items.find((i) => i.id === selected);
  const close = () => set(undefined);
  if (!items.length) return null;
  return (
    <>
      <div className="pp-scroller pp-message">
        {items.map((i) => (
          <Btn key={i.id} label={words.compare} small onClick={() => set(i.id)}>
            {i.doc.title || words.conflict} · {words.compare}
          </Btn>
        ))}
      </div>
      {current?.conflict && (
        <Dialog title={words.conflict} close={close} wide>
          <div className="pp-compare">
            <section>
              <h3>{words.mine}</h3>
              <VersionPreview doc={current.doc} />
            </section>
            <section>
              <h3>{words.theirs}</h3>
              <VersionPreview doc={current.conflict} />
            </section>
          </div>
          <div className="pp-row pp-wrap">
            {(["theirs", "mine", "both"] as const).map((choice) => (
              <Btn
                key={choice}
                label={choice === "theirs" ? words.keepTheirs : choice === "mine" ? words.keepMine : words.keepBoth}
                primary={choice === "both"}
                onClick={() =>
                  void port
                    .command({ type: "resolve", id: current.id, choice, expected: current.conflict! })
                    .then(close)
                    .catch(showError)
                }
              />
            ))}
          </div>
        </Dialog>
      )}
    </>
  );
}

const pages = { notes: Notes, journal: Journals, ledger: Ledger, library: Library } satisfies Record<Section, React.ComponentType<{ jump?: Jump }>>;

function Content({ section, jump }: { section: Section; jump?: Jump }) {
  const { port, view, words } = usePaper();
  const Page = pages[section];
  const [hiddenError, setHiddenError] = useState<string>();
  if (view.extensions?.[section] === false) return <div role="status" className="pp-empty">{words.disabledExtension}</div>;
  if (!view.ready)
    return (
      <div className="pp-empty" role="status">
        {view.connected ? <RefreshCw /> : <CloudOff />}
        <span>{view.error ?? (view.connected ? words.opening : words.notReady)}</span>
        {view.connected && (
          <Btn icon={RefreshCw} label={words.retry} onClick={() => void port.command({ type: "sync" })}>
            {words.retry}
          </Btn>
        )}
      </div>
    );
  return (
    <>
      {view.error && view.error !== hiddenError && (
        <div className="pp-row pp-message" role="alert">
          <span className="pp-grow">{view.error}</span>
          <Btn icon={RefreshCw} label={words.retry} onClick={() => void port.command({ type: "sync" })} />
          <Btn icon={X} label={words.close} onClick={() => setHiddenError(view.error)} />
        </div>
      )}
      <Conflicts
        items={view.items.filter(
          (i) => section !== "ledger" && section !== "library" && i.conflict && (i.doc.kind === "note" || i.doc.kind === "folder") === (section === "notes"),
        )}
      />
      <Page jump={jump} />
    </>
  );
}

export default function PaperWorkspace({
  port,
  section,
  locale,
  jump,
  back,
  saveFile = download,
  onChat,
  mobile = false,
}: Props) {
  const view = useSyncExternalStore(port.subscribe, port.view);
  const words = locale.startsWith("zh") ? copy.zh : copy.en;
  const stack = useRef(new Set<() => boolean>());
  const [error, setError] = useState("");
  const showError = useCallback((e: unknown) => setError(e instanceof Error ? e.message : String(e)), []);
  useLayoutEffect(() => {
    const pop = () => {
      if (error) {
        setError("");
        return true;
      }
      return Array.from(stack.current)
        .reverse()
        .some((fn) => fn());
    };
    back.current = pop;
    const escape = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !event.isComposing &&
        !document.querySelector("dialog[open]")
      ) {
        if (pop()) event.preventDefault();
        else onChat();
      }
    };
    window.addEventListener("keydown", escape);
    return () => {
      back.current = null;
      window.removeEventListener("keydown", escape);
    };
  }, [back, error, onChat]);
  useEffect(() => {
    void port.command({ type: "sync" }).catch(showError);
  }, [port, showError]);
  const value = useMemo(
    () => ({ port, view, words, saveFile, showError, onChat, backStack: stack.current, mobile }),
    [port, view, words, saveFile, showError, onChat, mobile],
  );
  return (
    <PaperContext.Provider value={value}>
      <div className="pp-root" data-mobile={mobile} data-section={section}>
        <Content section={section} jump={jump} />
        {error && (
          <div role="alert" className="pp-error pp-row">
            <span>{error}</span>
            <Btn icon={X} quiet label={words.close} onClick={() => setError("")} />
          </div>
        )}
      </div>
    </PaperContext.Provider>
  );
}
