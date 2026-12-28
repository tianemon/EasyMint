import { ArrowDown, ArrowUp, BookHeart, Copy, Ellipsis, Pencil, Plus, RotateCcw, Trash2 } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { usePageMotion } from "../../../renderer/src/components/paper/motion";
import { LifeHeader } from "../../../renderer/src/components/paper/Life";
import { papers, type Book, type Paper, type PaperDoc, type Sheet } from "@shared/paper/model";
import type { PaperItem } from "@shared/paper/client";
import { Btn, Dialog, Sync, localDay, uid, useBack, usePaper } from "../../../renderer/src/components/paper/common";
import { Art } from "./Artwork";
import { copyLayer } from "./geometry";
import { SheetEditor } from "./SheetEditor";
import { Swatches } from "./JournalTools";
import "./journal.css";

type PageItem = PaperItem & { doc: Sheet };
export function Journals() {
  const { words: w, view, port, showError, appearance } = usePaper();
  const transition = usePageMotion();
  const shelf = useRef<HTMLDivElement>(null);
  const scroll = useRef(new Map<string, number>());
  const [bookId, setBook] = useState<string>();
  const [pageId, setPage] = useState<string>();
  const [editBook, setEditBook] = useState<PaperItem>();
  const [trash, setTrash] = useState(false);
  const [menu, setMenu] = useState<PaperItem>();
  const [creator, setCreator] = useState<"book" | "sheet">();
  const [busy, setBusy] = useState(false);
  const books = view.items.filter((i): i is PaperItem & { doc: Book } => i.doc.kind === "book" && !i.doc.trashed);
  const book = books.find((i) => i.id === bookId);
  const pages = view.items
    .filter((i): i is PageItem => i.doc.kind === "sheet" && !i.doc.trashed)
    .sort((a, b) => a.doc.order - b.doc.order || a.id.localeCompare(b.id));
  const sheets = pages.filter((i) => i.doc.book === bookId);
  const page = sheets.find((i) => i.id === pageId);
  useLayoutEffect(() => {
    if (shelf.current) shelf.current.scrollTop = scroll.current.get(bookId ?? "") ?? 0;
  }, [bookId, pageId, trash]);
  const returnToShelf = (all: boolean) => {
    const target = all ? bookId : pageId;
    transition(page ? ".pp-sheet" : ".pp-shelf", () => {
      setPage(undefined);
      if (all) setBook(undefined);
    }, `[data-journal-id="${CSS.escape(target ?? "")}"]`, true);
  };
  // Do not switch pages again when an edit lands on another device.
  const entered = useRef(false);
  useEffect(() => {
    if (entered.current || !view.ready) return;
    const latest = pages
      .filter((p) => books.some((b) => b.id === p.doc.book))
      .sort((a, b) => b.modified - a.modified)[0];
    if (!latest && view.busy) return;
    entered.current = true;
    if (latest) {
      setBook(latest.doc.book);
      setPage(latest.id);
    }
  }, [view.ready, view.busy, view.items]);
  const removed = view.items.filter((i) => i.doc.trashed && ["book", "sticker", "sheet"].includes(i.doc.kind));
  const [name, setName] = useState("");
  const [color, setColor] = useState("#f7e9cd");
  const [style, setStyle] = useState<Paper>("dots");
  const [orientation, setOrientation] = useState<"portrait" | "square" | "landscape">("portrait");
  function start(type: "book" | "sheet", item?: PaperItem) {
    setName(item?.doc.title ?? "");
    setEditBook(item);
    const palette = {
      classic: { book: "#527e65", sheet: "#fff9ed" },
      mono: { book: "#44464a", sheet: "#f7f7f5" },
      cream: { book: "#946846", sheet: "#fff8e9" },
      air: { book: "#4569bd", sheet: "#ecf5ff" },
    }[appearance.look];
    setStyle(appearance.look === "air" || appearance.look === "mono" ? "plain" : "dots");
    setOrientation("portrait");
    setColor(item?.doc.kind === "book" ? item.doc.color : palette[type]);
    setCreator(type);
  }
  const save = (doc: PaperDoc, old?: PaperItem, key = old?.id ?? uid()) =>
    port.command({ type: "edit", id: key, doc, from: old?.doc });
  const emptyOrder = (sheets.at(-1)?.doc.order ?? 0) + 1;
  async function create() {
    if (busy) return;
    setBusy(true);
    const key = editBook?.id ?? uid();
    try {
      if (creator === "book") {
        const old = editBook?.doc.kind === "book" ? editBook.doc : undefined;
        await save({ ...old, kind: "book", title: name.trim() || w.defaultBook, color }, editBook, key);
        setBook(key);
      } else if (book) {
        await save(
          {
            kind: "sheet",
            title: name.trim(),
            book: book.id,
            date: localDay(),
            order: emptyOrder,
            width: orientation === "portrait" ? 900 : 1200,
            height: orientation === "landscape" ? 900 : 1200,
            paper: style,
            color,
            layers: [],
            annotations: [],
            applied: [],
          },
          undefined,
          key,
        );
        setPage(key);
      }
      setCreator(undefined);
    } catch (e) {
      showError(e);
    } finally {
      setBusy(false);
    }
  }
  const goUp = () => {
    if (trash) setTrash(false);
    else if (pageId) setPage(undefined);
    else if (bookId) returnToShelf(true);
    else return false;
    return true;
  };
  useBack(() => (page ? false : goUp()));
  function restore(item: PaperItem) {
    void save({ ...item.doc, trashed: false }, item).catch(showError);
  }
  function move(item: PaperItem, direction: number) {
    if (item.doc.kind !== "sheet") return;
    const i = sheets.indexOf(item as PageItem);
    const next = sheets[i + direction];
    if (!next) return;
    const after = sheets[i + direction * 2];
    const order = after ? (next.doc.order + after.doc.order) / 2 : next.doc.order + direction;
    void save({ ...item.doc, order }, item).catch(showError);
    setMenu(undefined);
  }
  function copyPage(item: PaperItem) {
    if (item.doc.kind !== "sheet") return;
    const doc = item.doc;
    void save({ ...doc, layers: doc.layers.map(copyLayer), order: emptyOrder, annotations: [], applied: [] }).catch(
      showError,
    );
    setMenu(undefined);
  }
  if (page && book) {
    const position = sheets.indexOf(page);
    return (
      <SheetEditor
        key={page.id}
        item={page}
        bookName={book.doc.title}
        shelf={() => returnToShelf(true)}
        exit={() => returnToShelf(false)}
        position={position}
        count={sheets.length}
        move={(by) => setPage(sheets[position + by]?.id)}
        cover={() => void save({ ...book.doc, cover: page.id }, book).catch(showError)}
      />
    );
  }
  const rows = book ? sheets : books;
  return (
    <section className="pp-shelf">
      <LifeHeader title={trash ? w.recycle : w.journal}>
        {!trash && <Btn icon={Trash2} quiet label={w.recycle} onClick={() => setTrash(true)} />}
        {!trash && (
          <Btn icon={Plus} primary label={book ? w.newSheet : w.newBook} onClick={() => start(book ? "sheet" : "book")}>
            <span className="pp-desktop-label">{book ? w.newSheet : w.newBook}</span>
          </Btn>
        )}
      </LifeHeader>
      <div className="pp-row js-shelf-info">
        <strong className="pp-grow">{trash ? w.recycle : (book?.doc.title ?? w.allBooks)}</strong>
        <Sync />
      </div>
      {trash ? (
        <div className="pp-scroll pp-stack">
          {removed.length === 0 && <div className="pp-empty">{w.trashEmpty}</div>}
          {removed.map((i) => (
            <div key={i.id} className="pp-row pp-inset">
              <span className="pp-grow">{i.doc.title || (i.doc.kind === "sheet" ? i.doc.date : w.saved)}</span>
              <Btn label={w.restore} icon={RotateCcw} onClick={() => restore(i)}>
                {w.restore}
              </Btn>
            </div>
          ))}
        </div>
      ) : !rows.length ? (
        <div className="pp-empty">
          <BookHeart size={34} strokeWidth={1.5} />
          <p>{book ? w.noSheet : w.noBook}</p>
          <Btn icon={Plus} label={book ? w.newSheet : w.newBook} onClick={() => start(book ? "sheet" : "book")}>
            {book ? w.newSheet : w.newBook}
          </Btn>
        </div>
      ) : (
        <div className="pp-scroll pp-books" ref={shelf}>
          {rows.map((row) => {
            const doc = row.doc;
            const children = pages.filter((i) => i.doc.book === row.id);
            const sample = doc.kind === "sheet" ? doc : (children.find((i) => i.id === doc.cover) ?? children[0])?.doc;
            const title = doc.title || (doc.kind === "sheet" ? doc.date : w.defaultBook);
            return (
              <article key={row.id}>
                <button
                  type="button"
                  data-journal-id={row.id}
                  aria-label={title}
                  onClick={(event) => {
                    scroll.current.set(bookId ?? "", shelf.current?.scrollTop ?? 0);
                    if (doc.kind === "book") transition(event.currentTarget, () => setBook(row.id), ".pp-shelf");
                    else transition(event.currentTarget, () => setPage(row.id), ".pp-sheet");
                  }}
                >
                  <div className="pp-cover" data-book={doc.kind === "book"} style={{ backgroundColor: doc.color }}>
                    {sample ? (
                      <Art sheet={sample} />
                    ) : (
                      <div className="pp-cover-label">
                        <BookHeart size={21} />
                        <b>{title}</b>
                      </div>
                    )}
                  </div>
                  <strong>{title}</strong>
                </button>
                <div className="pp-row">
                  <small className="pp-grow">{doc.kind === "book" ? children.length + " " + w.page : doc.date}</small>
                  <Btn icon={Ellipsis} label={w.menu} quiet small onClick={() => setMenu(row)} />
                </div>
              </article>
            );
          })}
        </div>
      )}
      {menu && (
        <Dialog title={menu.doc.title || w.editPage} close={() => setMenu(undefined)}>
          <div className="pp-stack">
            {menu.doc.kind === "book" ? (
              <>
                <Btn
                  icon={Pencil}
                  label={w.rename}
                  onClick={() => {
                    start("book", menu);
                    setMenu(undefined);
                  }}
                >
                  {w.rename}
                </Btn>
                <small>{w.removeBook}</small>
              </>
            ) : (
              <>
                <Btn icon={Copy} label={w.copy} onClick={() => copyPage(menu)}>
                  {w.copy}
                </Btn>
                <Btn icon={ArrowUp} label={w.moveForward} disabled={sheets[0] === menu} onClick={() => move(menu, -1)}>
                  {w.moveForward}
                </Btn>
                <Btn
                  icon={ArrowDown}
                  label={w.moveBack}
                  disabled={sheets.at(-1) === menu}
                  onClick={() => move(menu, 1)}
                >
                  {w.moveBack}
                </Btn>
              </>
            )}
            <Btn
              icon={Trash2}
              label={w.delete}
              onClick={() => {
                void save({ ...menu.doc, trashed: true }, menu)
                  .then(() => setMenu(undefined))
                  .catch(showError);
              }}
            >
              {w.delete}
            </Btn>
          </div>
        </Dialog>
      )}
      {creator && (
        <Dialog
          title={creator === "sheet" ? w.newSheet : editBook ? w.rename : w.newBook}
          close={() => setCreator(undefined)}
        >
          <div className="pp-stack">
            <input
              aria-label={creator === "book" ? w.bookTitle : w.pageTitle}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={creator === "book" ? w.bookTitle : localDay()}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) void create();
              }}
            />
            {creator === "sheet" && (
              <>
                <div className="pp-row pp-wrap">
                  {(["portrait", "square", "landscape"] as const).map((key) => (
                    <Btn key={key} label={w[key]} active={orientation === key} onClick={() => setOrientation(key)} />
                  ))}
                </div>
                <div className="pp-row pp-wrap">
                  {papers.map((p) => (
                    <Btn key={p} small label={w[p]} active={style === p} onClick={() => setStyle(p)} />
                  ))}
                </div>
              </>
            )}
            <Swatches value={color} change={setColor} />
            <Btn label={editBook ? w.save : w.create} primary disabled={busy} onClick={() => void create()} />
          </div>
        </Dialog>
      )}
    </section>
  );
}
