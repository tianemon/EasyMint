import { useMemo, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { papers, type Paper, type Sheet } from "@shared/paper/model";
import type { PaperItem } from "@shared/paper/client";
import { Btn, Dialog, localDay, storeFile, uid, usePaper } from "../../../renderer/src/components/paper/common";
import { Art } from "./Artwork";
import { Swatches, colors } from "./JournalTools";
import { Scenes, TemplateGallery } from "./TemplateGallery";
import { asPhoto, templateLayers, templatePaper, classic, type Template } from "./templates";
import { usePhotoChoice } from "./PhotoChoice";
import type { Illustration } from "./layouts";

export function JournalCreator({
  type,
  editBook,
  last,
  parent,
  initial,
  created,
  close,
}: {
  type: "book" | "sheet";
  initial?: Template;
  editBook?: PaperItem;
  last?: Sheet;
  parent?: string;
  created: (book: string, page?: string) => void;
  close: () => void;
}) {
  const { port, words: w } = usePaper();
  const book = type === "book";
  const previous = book ? undefined : last;
  const [title, setTitle] = useState(editBook?.doc.title ?? "");
  const [caption, write] = useState("");
  const [date] = useState(() => localDay());
  const [cover, setCover] = useState(editBook?.doc.kind === "book" ? editBook.doc.color : "#596f8f");
  const [color, setColor] = useState(initial ? templatePaper(initial) : (previous?.color ?? "#ffffff"));
  const [paper, setPaper] = useState<Paper>(previous?.paper ?? "plain");
  const [key, select] = useState<Template>(initial ?? (book ? "essay" : "blank"));
  const [subject, choose] = useState<Illustration>("coast");
  const [orientation, orient] = useState<"portrait" | "landscape" | "square">(
    !previous || previous.height > previous.width
      ? "portrait"
      : previous.height === previous.width
        ? "square"
        : "landscape",
  );
  const photo = usePhotoChoice();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const name = title.trim();
  const preview = useMemo(() => {
    const sheet: Sheet = {
      kind: "sheet",
      title: name,
      book: "",
      date,
      order: (previous?.order ?? 0) + 1,
      width: orientation === "portrait" ? 900 : 1200,
      height: orientation === "landscape" ? 900 : 1200,
      color,
      paper,
      layers: [],
      annotations: [],
      applied: [],
    };
    sheet.layers = templateLayers(sheet, key, subject, w, caption.trim());
    return sheet;
  }, [caption, name, key, orientation, paper, color, subject, date, previous?.order, w]);
  const target = preview.layers.find((l) => l.kind === "group");
  const smallCaption = caption.trim() && (preview.layers.at(-1)?.size ?? 100) < 18;
  const heading = editBook ? w.rename : book ? w.newBook : w.newSheet;
  function selectTemplate(choice: Template) {
    if (choice === key) return;
    select(choice);
    if (choice === "blank") photo.reset();
    setColor(choice === "blank" ? (previous?.color ?? "#ffffff") : templatePaper(choice));
    setPaper(choice === "blank" ? (previous?.paper ?? "plain") : "plain");
  }
  async function create() {
    if (busy.current || photo.busy) return;
    busy.current = true;
    setSaving(true);
    setError("");
    try {
      if (editBook?.doc.kind === "book") {
        await port.command({
          type: "edit",
          id: editBook.id,
          from: editBook.doc,
          doc: { ...editBook.doc, title: name || w.defaultBook, color: cover },
        });
        created(editBook.id);
      } else {
        const id = book ? uid() : parent;
        if (!id) throw Error(w.noBook);
        const pageId = uid();
        const sheet = { ...preview, book: id };
        if (target && photo.selection) {
          const asset = await storeFile(port, photo.selection.file);
          sheet.layers = sheet.layers.map((l) => (l === target ? asPhoto(l, asset) : l));
        }
        if (book)
          await port.command({
            type: "new-journal",
            book: { kind: "book", title: name || w.defaultBook, color: cover },
            pageId,
            sheet,
          });
        else await port.command({ type: "edit", id: pageId, doc: sheet });
        created(id, pageId);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }
  const nameField = (
    <input
      aria-label={book ? w.bookTitle : w.pageTitle}
      placeholder={book ? w.bookTitle : w.pageTitle}
      value={title}
      onChange={(e) => setTitle(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.nativeEvent.isComposing) void create();
      }}
    />
  );
  const coverField = (
    <>
      <strong>{w.coverColor}</strong>
      <Swatches palette={colors.filter((c) => c !== "#533a2e")} value={cover} change={setCover} />
    </>
  );
  return (
    <Dialog
      title={heading}
      wide={!editBook}
      close={() => {
        if (!busy.current) close();
      }}
    >
      <div className={editBook ? "pp-stack" : "journal-creator"}>
        {editBook ? (
          <>
            {nameField}
            {coverField}
          </>
        ) : (
          <div className="journal-compose" inert={saving}>
            <div className="journal-first-page">
              <div className="journal-live">
                <Art
                  sheet={preview}
                  localPhoto={target && photo.selection ? { id: target.id, url: photo.selection.url } : undefined}
                />
              </div>
              <div className="journal-writing">
                <div className="journal-choice-label">
                  <span>{book ? w.firstCanvas : w.life.layout}</span>
                  <strong>{w.life[key]}</strong>
                </div>
                {nameField}
                <textarea
                  aria-label={w.life.caption}
                  value={caption}
                  placeholder={w.life.captionTip}
                  rows={3}
                  onChange={(e) => write(e.target.value)}
                />
                {smallCaption && <small>{w.life.longCaption}</small>}
                {target && photo.control}
              </div>
            </div>
            <div className="journal-template-head">
              <strong>{w.life.templates}</strong>
              {classic(key) && !photo.selection && <Scenes subject={subject} choose={choose} />}
            </div>
            <TemplateGallery date={date} subject={subject} selected={key} allowBlank choose={selectTemplate} />
            <details className="journal-options">
              <summary>
                <span>{w.life.pageOptions}</span>
                <small>
                  {w[orientation]} · {w[paper]}
                </small>
                <ChevronDown size={16} />
              </summary>
              <div className="pp-stack">
                <div className="pp-row pp-wrap">
                  {(["portrait", "square", "landscape"] as const).map((o) => (
                    <Btn key={o} label={w[o]} active={o === orientation} onClick={() => orient(o)} />
                  ))}
                </div>
                <div className="pp-row pp-wrap">
                  {papers.map((p) => (
                    <Btn key={p} label={w[p]} small active={paper === p} onClick={() => setPaper(p)} />
                  ))}
                </div>
                <Swatches value={color} change={setColor} />
                {book && coverField}
              </div>
            </details>
          </div>
        )}
        {error && <p role="alert">{error}</p>}
        <Btn
          label={editBook ? w.save : w.create}
          primary
          disabled={saving || photo.busy}
          onClick={() => void create()}
        />
      </div>
    </Dialog>
  );
}
