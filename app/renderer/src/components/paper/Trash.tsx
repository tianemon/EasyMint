import { useState } from "react";
import { Trash2 } from "lucide-react";
import { Btn, Dialog, usePaper } from "./common";
import type { TrashEntry } from "@shared/paper/model";

// Freeze the selection when opening confirmation. Never include files arriving later.
export function EmptyTrash({ section, ids, refresh }: {
  section: "notes" | "journal" | "library";
  ids?: string[];
  refresh?: () => void;
}) {
  const { words, view, port } = usePaper();
  const w = words.life;
  const [snapshot, setSnapshot] = useState<TrashEntry[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const books = new Set(view.items.filter(r=>r.doc.kind==="book" && r.doc.trashed).map(r=>r.id));
  const rows = view.items.filter(({ doc }) => section === "notes" ? doc.trashed && doc.kind === "note"
    : section === "journal" && ((doc.kind === "sheet" && books.has(doc.book)) ||
      (doc.trashed && ["book","sheet","sticker"].includes(doc.kind))));
  const waiting = rows.some(r => r.pending && !r.conflict && !r.draft);
  const pending = view.pending.filter(q => rows.some(r => r.id === q.page));
  const unsupported = view.connected && !view.emptyTrash;
  const blocked = unsupported || !view.connected || waiting || !!pending.length || rows.some(r=>r.draft || r.conflict);
  const entries = section === "library" ? (ids ?? []).map(id=>({id,rev:0})) : rows.map(({id,rev})=>({id,rev}));
  if (!entries.length && !snapshot) return null;
  async function withdraw(id: string) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await port.command({ type: "withdraw", id });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally { setBusy(false); }
  }
  async function clear() {
    if (!snapshot || busy || blocked) return;
    setBusy(true);
    try {
      if (section === "library") {
        await port.command({type:"remote",query:{action:"library", input:{method:"empty-trash",ids:snapshot.map(e=>e.id)}}});
        refresh?.();
      } else {
        await port.command({type:"remote",query:{action:"empty-trash",section,entries:snapshot}});
        await port.command({type:"sync"});
      }
      setSnapshot(undefined);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setError(/invalid_union|invalid discriminator/i.test(message) ? w.updateForErase : message);
      refresh?.();
    } finally { setBusy(false); }
  }
  return <>
    <Btn quiet label={w.emptyTrash} disabled={waiting && view.connected && !view.error} onClick={()=>{setError(""); setSnapshot(entries)}}>{w.emptyTrash}</Btn>
    {snapshot && <Dialog title={w.emptyTrash} close={()=>{if (!busy) setSnapshot(undefined)}}>
      <div className="pp-stack">
        {unsupported ? <p role="alert">{w.updateForErase}</p> : <>
        <p>{w.eraseHint.replace("{count}",String(snapshot.length))}</p>
        {section === "journal" && <small>{w.eraseBooks}</small>}
        {section === "library" && <small>{w.eraseFiles}</small>}
        {section === "notes" && <small>{words.activePlans}</small>}
        </>}
        {pending.map(({ id, page, data }) => (
          <div className="pp-row pp-message" key={id}>
            <div className="pp-grow" style={{overflowWrap:"anywhere"}}>
              <small>{words.queued} · {rows.find(r=>r.id===page)?.doc.title || words.untitled}</small>
              <div>{data.kind === "draw" ? data.marks.map(m=>m.message).join(" · ") : data.text}</div>
            </div>
            <Btn label={words.withdraw} small disabled={busy} onClick={()=>void withdraw(id)}/>
          </div>
        ))}
        {!unsupported && (error || (blocked && !pending.length)) && <p role="alert">{error || w.syncBeforeErase}</p>}
        <div className="pp-row">
          <Btn label={unsupported ? words.close : words.cancel} disabled={busy} onClick={()=>setSnapshot(undefined)}/>
          {!unsupported && <Btn icon={Trash2} primary disabled={blocked||busy||!!error} label={w.erase} onClick={()=>void clear()}>{w.erase}</Btn>}
        </div>
      </div>
    </Dialog>}
  </>;
}
