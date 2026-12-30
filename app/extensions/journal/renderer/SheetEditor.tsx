import { useEffect, useRef, useState } from "react";
import {
  BookOpen,
  ChevronDown,
  LayoutTemplate,
  Share2,
  Sticker,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Eye,
  Group,
  Heart,
  Layers as LayersIcon,
  Lock,
  LockOpen,
  Lasso,
  MessageCirclePlus,
  MessageSquare,
  MousePointer2,
  Palette,
  PenLine,
  Pencil,
  Plus,
  Redo2,
  Scan,
  SquareDashed,
  SquareMousePointer,
  Trash2,
  Type,
  Undo2,
  Ungroup,
  X,
} from "lucide-react";
import { reconcile, same, type Annotation, type Job, type Layer, type Proof, type Sheet } from "@shared/paper/model";
import type { PaperItem } from "@shared/paper/client";
import {
  Btn,
  Dialog,
  EditField,
  Pending,
  Sync,
  Toggle,
  safeName,
  uid,
  useBack,
  useDraft,
  useJobs,
  usePaper,
} from "../../../renderer/src/components/paper/common";
import { BackAction, LifeHeader, MoreMenu, LifeDock } from "../../../renderer/src/components/paper/Life";
import { PageLayouts, Studio } from "./Studio";
import { exportArt } from "./Artwork";
import { Canvas, type Mode } from "./Canvas";
import { layerName, templateLabel, titleId } from "./template-labels";
import { darkPaper, fitText, openWritingSpace } from "./templates";
import { Background, DrawBar, Layers, MarkEditor, Materials, Properties } from "./JournalTools";
import { copyLayer, groupOf, overlaps, proofLayer, readyLayer, splitGroup, targetChanged } from "./geometry";

type Review = { job: Job; proof: Proof; key: string; layer: Layer };
type Panel =
  | "studio"
  | "layouts"
  | "style"
  | "paper"
  | "materials"
  | "layers"
  | "comments"
  | "name"
  | "collect"
  | "delete";
export function SheetEditor({
  item,
  bookName,
  recycle,
  shelf,
  exit,
  move,
  position,
  count,
  addPage,
  cover,
}: {
  item: PaperItem;
  bookName: string;
  recycle: () => void;
  shelf: () => void;
  exit: () => void;
  move: (by: number) => void;
  position: number;
  count: number;
  addPage: () => void;
  cover: () => void;
}) {
  const { words: w, port, view, saveFile, showError } = usePaper();
  const { current, value: sheet, update } = useDraft<Sheet>(item);
  const { jobs, pending, submit, refresh } = useJobs(item.id);
  const [panel, setPanel] = useState<Panel>();
  const [mode, setMode] = useState<Mode>("pick");
  const [ink, setInk] = useState("#533a2e");
  const [thickness, setThickness] = useState(5);
  const [selection, select] = useState<string[]>([]);
  const [multi, setMulti] = useState(false);
  const [property, setProperty] = useState<Layer>();
  const [mark, annotate] = useState<Annotation>();
  const [review, setReview] = useState<Review>();
  const [replaceOriginal, setReplaceOriginal] = useState(false);
  const [before, setBefore] = useState(false);
  const [clean, setClean] = useState(false);
  const [checked, setChecked] = useState<string[]>([]);
  const [share, setShare] = useState(false);
  const [previous, setPrevious] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [overflow, setOverflow] = useState(false);
  const art = useRef<SVGSVGElement | null>(null);
  const [zoomTarget, setZoomTarget] = useState<HTMLDivElement | null>(null);
  const past = useRef<Sheet[]>([]),
    future = useRef<Sheet[]>([]);
  const known = useRef(sheet);
  const chosen = sheet.layers.filter((l) => selection.includes(l.id));
  const selected = chosen[0];
  const locked = chosen.some((l) => l.locked);
  const close = () => setPanel(undefined);
  const pick = () => {
    setMode("pick");
    select([]);
    setMulti(false);
  };
  const marking = mode === "box" || mode === "circle";
  const drawing = mode !== "pick" && !marking;
  const preview = review && !before ? review.layer : undefined;
  const proofs = jobs
    .flatMap((job) => (job.proofs ?? []).map((proof) => ({ key: job.id + "/" + proof.mark.id, job, proof })))
    .filter((p) => !sheet.applied.includes(p.key));
  const running = jobs.filter((j) => j.status === "running");
  useEffect(() => {
    if (!same(known.current, sheet)) {
      past.current = [];
      future.current = [];
      known.current = sheet;
    }
    setOverflow(!!art.current?.querySelector("[data-overflow]"));
  }, [sheet, preview]);
  function commit(next: Sheet) {
    if (same(next, current.current)) return;
    past.current.push(current.current);
    future.current = [];
    known.current = next;
    update(next);
  }
  function change(layers: Layer[], from = sheet) {
    const next = { ...from, layers };
    // A remote revision can arrive while a finger is still on the page.
    const merged = from === current.current ? next : reconcile(from, next, current.current);
    if (merged?.kind === "sheet") commit(merged);
    else showError(w.stale);
  }
  function history(redo = false) {
    const original = redo ? future : past,
      other = redo ? past : future;
    const next = original.current.pop();
    if (!next) return;
    other.current.push(current.current);
    known.current = next;
    update(next);
    pick();
  }
  function add(layer: Layer) {
    change([...current.current.layers, layer]);
    setMode("pick");
    select([layer.id]);
  }
  function saveProperty(value: Layer) {
    const source = current.current.layers.find((l) => l.id === value.id);
    if (!same(source, property)) {
      showError(w.stale);
      return;
    }
    const syncTitle=source?.kind==="text" && templateLabel(source)===titleId && source.text===current.current.title;
    commit({...current.current, title:syncTitle?value.text??"":current.current.title,
      layers:current.current.layers.map(l=>l.id===value.id?value:l)});
  }
  function addText() {
    const slot=openWritingSpace(sheet,w);
    const layer=slot??readyLayer("text",sheet,w);
    if(!slot&&darkPaper(sheet.color))layer.ink="#FFF4DA";
    setProperty(layer);
  }
  function remove() {
    if (locked) return;
    change(sheet.layers.filter((l) => !selection.includes(l.id)));
    pick();
  }
  function group() {
    if (locked || !selected) return;
    const pieces = chosen.length === 1 ? splitGroup(selected) : [groupOf(chosen)];
    const next = sheet.layers.flatMap((l) => (l === selected ? pieces : selection.includes(l.id) ? [] : [l]));
    change(next);
    select(pieces.map((p) => p.id));
    setMulti(false);
  }
  function showComments(ids = sheet.annotations.map((a) => a.id), prior?: string) {
    setChecked(ids);
    setPanel("comments");
    setPrevious(prior);
    setShare(false);
  }
  function editMark(value: Annotation, prior?: string) {
    annotate(value);
    setPrevious(prior);
    close();
  }
  function saveMark(value: Annotation) {
    const marks = sheet.annotations.some((m) => m.id === value.id)
      ? sheet.annotations.map((m) => (m.id === value.id ? value : m))
      : [...sheet.annotations, value];
    commit({ ...sheet, annotations: marks });
    annotate(undefined);
    pick();
    showComments(previous ? [value.id] : marks.map((m) => m.id), previous);
  }
  function reviewResult(result: Omit<Review, "layer">) {
    if (targetChanged(sheet, result.proof)) {
      showError(w.stale);
      return;
    }
    pick();
    close();
    setBefore(false);
    setReplaceOriginal(false);
    setReview({ ...result, layer: proofLayer(sheet, result.proof) });
  }
  function apply() {
    if (!review || targetChanged(sheet, review.proof)) {
      showError(w.stale);
      return;
    }
    const target = replaceOriginal ? review.proof.mark.target : undefined;
    const layers = target
      ? sheet.layers.map((l) => (l.id === target ? review.layer : l))
      : [...sheet.layers, review.layer];
    const related = proofs.filter((p) => p.proof.mark.id === review.proof.mark.id).map((p) => p.key);
    commit({
      ...sheet,
      layers,
      applied: [...sheet.applied, ...related],
      annotations: sheet.annotations.filter((a) => a.id !== review.proof.mark.id),
    });
    select([review.layer.id]);
    setReview(undefined);
  }
  async function draw() {
    setBusy(true);
    try {
      const marks = sheet.annotations.filter((a) => checked.includes(a.id));
      await submit({ kind: "draw", marks, shareWords: share, previous });
      close();
      pick();
    } catch (error) {
      showError(error);
    } finally {
      setBusy(false);
    }
  }
  async function savePNG() {
    if (!art.current || review) return;
    setBusy(true);
    try {
      const png = await exportArt(art.current, w.missing);
      await saveFile(safeName(sheet.title || sheet.date) + ".png", png);
    } catch (error) {
      showError(error);
    } finally {
      setBusy(false);
    }
  }

  useBack(() => {
    if (clean) {
      setClean(false);
      return true;
    }
    if (review) {
      setReview(undefined);
      return true;
    }
    if (mode !== "pick" || selection.length) {
      pick();
      return true;
    }
    exit();
    return true;
  });
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        document.querySelector("dialog[open]") ||
        e.isComposing ||
        clean ||
        review ||
        (e.target as HTMLElement)?.closest("input,textarea,button")
      )
        return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        history(e.shiftKey);
        return;
      }
      if (!selected || locked) return;
      if (["Backspace", "Delete"].includes(e.key)) {
        e.preventDefault();
        remove();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "d") {
        e.preventDefault();
        add({ ...copyLayer(selected), x: selected.x + 20, y: selected.y + 20 });
        return;
      }
      const d = e.shiftKey ? 10 : 1;
      if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
      e.preventDefault();
      change(
        sheet.layers.map((l) =>
          selection.includes(l.id)
            ? {
                ...l,
                x: l.x + (e.key === "ArrowLeft" ? -d : e.key === "ArrowRight" ? d : 0),
                y: l.y + (e.key === "ArrowUp" ? -d : e.key === "ArrowDown" ? d : 0),
              }
            : l,
        ),
      );
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  const revising = sheet.annotations.find((a) => a.id === mark?.id);
  const done = () => {
    pick();
    setClean(false);
  };
  return (
    <section className="pp-sheet">
      {!clean && !review ? (
        <>
          <LifeHeader title={w.journal}>
            <Btn icon={BookOpen} label={w.life.browse} quiet onClick={shelf} />
            <Btn icon={Share2} label={w.png} quiet disabled={busy} onClick={() => void savePNG()} />
            <MoreMenu>
              <Btn
                icon={Eye}
                label={w.preview}
                onClick={() => {
                  pick();
                  close();
                  setClean(true);
                }}
              >
                {w.preview}
              </Btn>
              <Btn icon={LayersIcon} label={w.layers} onClick={() => setPanel("layers")}>
                {w.layers}
              </Btn>
              <Btn
                icon={PenLine}
                label={w.sketch}
                onClick={() => {
                  close();
                  select([]);
                  setMode("pen");
                }}
              >
                {w.sketch}
              </Btn>
              {!!sheet.annotations.length && (
                <Btn icon={MessageSquare} label={w.draw} onClick={() => showComments()}>
                  {w.draw}
                </Btn>
              )}
              <Btn icon={Pencil} label={w.pageTitle} onClick={() => setPanel("name")}>
                {w.pageTitle}
              </Btn>
              <Btn icon={Palette} label={w.paper} onClick={() => setPanel("paper")}>
                {w.paper}
              </Btn>
              <Btn
                icon={Eye}
                label={w.cover}
                onClick={() => {
                  cover();
                  close();
                }}
              >
                {w.cover}
              </Btn>
              <Btn icon={Trash2} label={w.recycle} onClick={recycle}>{w.recycle}</Btn>
              <Btn icon={Trash2} label={w.delete} onClick={() => setPanel("delete")}>
                {w.delete}
              </Btn>
            </MoreMenu>
          </LifeHeader>
          <div className="pp-row journal-detail">
            <button type="button" aria-label={w.life.notebook} onClick={exit}>
              <span>{bookName || w.defaultBook}</span>
              <ChevronDown size={14} />
            </button>
            <div className="pp-grow" />
            {item.pending || !view.connected ? <Sync item={item} /> : null}
            <div ref={setZoomTarget} />
            <small>
              {String(position + 1).padStart(2, "0")} / {String(count).padStart(2, "0")}
            </small>
          </div>
        </>
      ) : (
        <div className="pp-row pp-nav">
          <BackAction />
          <strong className="pp-grow">{sheet.title || sheet.date}</strong>
          {clean && (
            <>
              <Btn label={w.png} icon={Download} primary disabled={busy} onClick={() => void savePNG()} />
              <Btn label={w.done} onClick={done} />
            </>
          )}
          {review && <div ref={setZoomTarget} />}
          {review && <Btn label={w.close} icon={X} onClick={() => setReview(undefined)} />}
        </div>
      )}
      {!clean && !review && (
        <>
          <Pending requests={pending} />
          {running.map((job) => (
            <div className="pp-row pp-message" key={job.id}>
              <span className="pp-grow">{w.busy}</span>
              <Btn
                label={w.stop}
                small
                onClick={() =>
                  void port
                    .command({ type: "remote", query: { action: "cancel", id: job.id } })
                    .then(refresh)
                    .catch(showError)
                }
              />
            </div>
          ))}
          {jobs[0]?.status === "failed" && (
            <div className="pp-message" role="alert">
              {jobs[0].error}
            </div>
          )}
          {proofs.length > 0 && (
            <div className="pp-scroller pp-message">
              {proofs.map((r) => (
                <Btn label={w.candidate} key={r.key} small icon={Eye} onClick={() => reviewResult(r)}>
                  {w.candidate} · {r.proof.mark.message.slice(0, 18)}
                </Btn>
              ))}
            </div>
          )}
        </>
      )}
      {!clean && !before && overflow && <small className="pp-message">{w.overflow}</small>}
      <Canvas
        zoomTarget={zoomTarget}
        turnPage={(step) => {
          if (position + step >= 0 && position + step < count) move(step);
        }}
        sheet={sheet}
        mode={mode}
        ink={ink}
        thickness={thickness}
        change={change}
        selection={selection}
        select={select}
        multi={multi}
        edit={setProperty}
        annotate={editMark}
        preview={preview}
        replace={preview && replaceOriginal ? review?.proof.mark.target : undefined}
        moveProof={(layer) => {
          if (review) setReview({ ...review, layer });
        }}
        art={art}
        clean={clean || (before && !!review)}
      />
      {review && (
        <>
          {sheet.layers.some((l) => l.id !== review.proof.mark.target && overlaps(l, review.layer)) && (
            <small className="pp-message">{w.overlap}</small>
          )}
          <div className="pp-scroller pp-toolbar">
            <Btn icon={Eye} label={w.original} active={before} onClick={() => setBefore(!before)}>
              {before ? w.after : w.before}
            </Btn>
            {review.proof.mark.target && (
              <Btn
                label={w.replace}
                active={replaceOriginal}
                onClick={() => {
                  setBefore(false);
                  setReplaceOriginal(!replaceOriginal);
                }}
              />
            )}
            <Btn
              icon={Pencil}
              label={w.change}
              onClick={() => {
                editMark(review.proof.mark, review.job.id);
                setReview(undefined);
              }}
            >
              {w.change}
            </Btn>
            <Btn
              icon={Trash2}
              label={w.discard}
              onClick={() => {
                commit({ ...sheet, applied: [...sheet.applied, review.key] });
                setReview(undefined);
              }}
            />
            <Btn icon={Check} primary label={w.choose} onClick={apply}>
              {w.choose}
            </Btn>
          </div>
        </>
      )}
      {!review && !clean && (
        <>
          {selected && mode === "pick" && (
            <div className="pp-scroller pp-toolbar">
              <Btn
                icon={locked ? Lock : LockOpen}
                label={locked ? w.unlock : w.lock}
                onClick={() =>
                  change(sheet.layers.map((l) => (selection.includes(l.id) ? { ...l, locked: !locked } : l)))
                }
              />
              {chosen.length === 1 && (
                <>
                  <Btn icon={Pencil} disabled={locked} label={w.edit} onClick={() => setProperty(selected)}>
                    {w.edit}
                  </Btn>
                  <Btn
                    icon={MessageCirclePlus}
                    label={w.target}
                    disabled={locked}
                    onClick={() => {
                      const { x, y, w, h, angle } = selected;
                      editMark({
                        id: uid(),
                        target: selected.id,
                        x,
                        y,
                        w,
                        h,
                        anchor: { x, y, w, h, angle },
                        message: "",
                      });
                    }}
                  />
                  <Btn
                    icon={Copy}
                    label={w.copy}
                    onClick={() =>
                      add({ ...copyLayer(selected), locked: false, x: selected.x + 22, y: selected.y + 22 })
                    }
                  />
                  <Btn icon={Heart} label={w.collect} onClick={() => setPanel("collect")} />
                </>
              )}
              {(chosen.length > 1 || selected.kind === "group") && (
                <Btn
                  icon={chosen.length > 1 ? Group : Ungroup}
                  label={chosen.length > 1 ? w.group : w.ungroup}
                  disabled={locked}
                  onClick={group}
                >
                  {chosen.length > 1 ? w.group : w.ungroup}
                </Btn>
              )}
              <Btn icon={SquareMousePointer} label={w.multi} active={multi} onClick={() => setMulti(!multi)} />
              <Btn icon={Trash2} label={w.remove} disabled={locked} onClick={remove} />
              <Btn icon={X} label={w.close} quiet onClick={pick} />
            </div>
          )}
          {drawing && (
            <DrawBar mode={mode} ink={ink} size={thickness} onInk={setInk} onSize={setThickness} setMode={setMode} />
          )}
          {marking && (
            <div className="pp-scroller pp-toolbar">
              <Btn icon={SquareDashed} active={mode === "box"} label={w.box} onClick={() => setMode("box")} />
              <Btn icon={Lasso} active={mode === "circle"} label={w.circle} onClick={() => setMode("circle")} />
              <Btn
                icon={Scan}
                label={w.whole}
                onClick={() => editMark({ id: uid(), message: "", x: 0, y: 0, w: sheet.width, h: sheet.height })}
              >
                {w.whole}
              </Btn>
              <small>{w.markHint}</small>
            </div>
          )}
          {(drawing || marking) && (
            <div className="pp-row pp-toolbar">
              <Btn icon={MousePointer2} label={w.pick} onClick={pick}>
                {w.pick}
              </Btn>
              <div className="pp-grow" />
              <Btn icon={Undo2} quiet label={w.undo} disabled={!past.current.length} onClick={() => history()} />
              <Btn icon={Redo2} quiet label={w.redo} disabled={!future.current.length} onClick={() => history(true)} />
            </div>
          )}
          {!drawing && !marking && (
            <>
              <div className="journal-pager">
                <Btn icon={ChevronLeft} quiet label={w.moveForward} disabled={!position} onClick={() => move(-1)} />
                <div>
                  {Array.from(
                    { length: Math.min(count, 7) },
                    (_, i) => Math.min(Math.max(0, position - 3), Math.max(0, count - 7)) + i,
                  ).map((n) => (
                    <button
                      key={n}
                      type="button"
                      aria-label={w.life.goPage.replace("{{n}}", String(n + 1))}
                      aria-current={n === position ? "page" : undefined}
                      onClick={() => move(n - position)}
                    >
                      <i />
                    </button>
                  ))}
                </div>
                {position === count - 1 ?
                  <Btn icon={Plus} label={w.newSheet} quiet onClick={addPage}/> :
                  <Btn icon={ChevronRight} quiet label={w.next} onClick={() => move(1)}/>}
              </div>
              <div className="journal-actions">
                <div className="pp-toolbar pp-bottom-tools journal-rack">
                  <Btn icon={Type} label={w.text} onClick={addText}>
                    {w.text}
                  </Btn>
                  <Btn icon={Sticker} label={w.materials} onClick={() => setPanel("materials")}>
                    {w.materials}
                  </Btn>
                  <Btn icon={LayoutTemplate} label={w.life.layout} onClick={() => setPanel("layouts")}>
                    {w.life.layout}
                  </Btn>
                  <Btn icon={Palette} label={w.life.style} onClick={() => setPanel("style")}>
                    {w.life.style}
                  </Btn>
                  <Btn icon={Undo2} label={w.undo} disabled={!past.current.length} onClick={() => history()}>
                    {w.undo}
                  </Btn>
                  {!!future.current.length && (
                    <Btn icon={Redo2} label={w.redo} onClick={() => history(true)}>
                      {w.redo}
                    </Btn>
                  )}
                </div>
                <LifeDock
                  hint={w.life.studio}
                  studio={() => setPanel("studio")}
                  icon={Scan}
                  text={w.life.mark}
                  label={w.comment}
                  action={() => {
                    select([]);
                    setMode("box");
                  }}
                />
              </div>
            </>
          )}
        </>
      )}
      {panel === "layouts" && (
        <PageLayouts
          sheet={sheet}
          close={close}
          add={(page) => {
            if (!same(sheet, current.current)) return showError(w.stale);
            commit(page);
            pick();
            close();
          }}
        />
      )}
      {(panel === "studio" || panel === "style") && (
        <Studio
          style={panel === "style"}
          open={setPanel}
          close={close}
          hasNotes={!!sheet.annotations.length}
          draw={() => {
            close();
            select([]);
            setMode("pen");
          }}
          comments={() => showComments()}
          inspire={(message) => editMark({ id: uid(), message, x: 0, y: 0, w: sheet.width, h: sheet.height })}
        />
      )}

      {panel === "name" && (
        <EditField
          label={w.pageTitle}
          value={sheet.title}
          close={close}
          onSave={(title) => commit({ ...sheet, title, layers:sheet.layers.map(l=>
            l.kind==="text" && !l.locked && templateLabel(l)===titleId && l.text===sheet.title
              ? {...l,text:title,size:fitText(title,l,l.size??48)} : l) })}
        />
      )}
      {panel === "delete" && (
        <Dialog title={w.delete} close={close}>
          <p>{sheet.title || sheet.date}</p>
          <Btn
            label={w.delete}
            primary
            onClick={() => {
              commit({ ...sheet, trashed: true });
              exit();
            }}
          />
        </Dialog>
      )}
      {panel === "collect" && selected && (
        <EditField
          label={w.collect}
          value={layerName(selected,w)}
          close={close}
          onSave={(title) =>
            void port
              .command({ type: "edit", id: uid(), doc: { title, kind: "sticker", layer: copyLayer(selected) } })
              .catch(showError)
          }
        />
      )}
      {panel === "layers" && (
        <Layers
          sheet={sheet}
          change={change}
          select={(ids) => {
            select(ids);
            setMode("pick");
          }}
          close={close}
        />
      )}
      {panel === "materials" && <Materials sheet={sheet} add={add} close={close} />}
      {panel === "paper" && <Background sheet={sheet} save={commit} close={close} />}
      {property && (
        <Properties
          item={property}
          close={() => setProperty(undefined)}
          save={(layer) => (sheet.layers.some((l) => l.id === layer.id) ? saveProperty(layer) : add(layer))}
        />
      )}
      {mark && (
        <MarkEditor
          mark={mark}
          close={() => annotate(undefined)}
          save={saveMark}
          remove={
            revising
              ? () => {
                  commit({ ...sheet, annotations: sheet.annotations.filter((m) => m.id !== mark.id) });
                  annotate(undefined);
                }
              : undefined
          }
        />
      )}
      {panel === "comments" && (
        <Dialog title={w.currentTasks} close={close}>
          <div className="pp-stack">
            {sheet.annotations.map((m, i) => (
              <div className="pp-row" key={m.id}>
                <Btn
                  icon={Check}
                  label={w.selectMark}
                  active={checked.includes(m.id)}
                  onClick={() =>
                    setChecked((ids) => (ids.includes(m.id) ? ids.filter((v) => v !== m.id) : [...ids, m.id]))
                  }
                />
                <span className="pp-grow">
                  {i + 1}. {m.message}
                </span>
                <Btn icon={Pencil} label={w.edit} onClick={() => editMark(m, previous)} />
              </div>
            ))}
            <Toggle label={w.words} checked={share} change={setShare} />
            <small>{w.drawTip}</small>
            <div className="pp-row pp-wrap">
              <Btn
                icon={Plus}
                label={w.newMark}
                onClick={() => {
                  close();
                  setMode("box");
                  select([]);
                }}
              >
                {w.newMark}
              </Btn>
              <Btn
                primary
                label={w.draw}
                disabled={busy || !view.generation || !checked.length}
                onClick={() => void draw()}
              />
            </div>
          </div>
        </Dialog>
      )}
    </section>
  );
}
