import { Editor, Node, type JSONContent } from "@tiptap/core";
import { StarterKit } from "@tiptap/starter-kit";
import { Highlight } from "@tiptap/extension-highlight";
import { TaskList, TaskItem } from "@tiptap/extension-list";
import { UniqueID } from "@tiptap/extension-unique-id";
import { TextSelection } from "@tiptap/pm/state";
import {
  Bold,
  CalendarDays,
  CheckCheck,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  CodeXml,
  Heading1,
  Heading2,
  Highlighter,
  ImagePlus,
  Inbox,
  IndentDecrease,
  IndentIncrease,
  Italic,
  Link,
  List,
  ListChecks,
  ListOrdered,
  Minus,
  Paperclip,
  Pilcrow,
  Quote,
  Redo2,
  Search,
  Strikethrough,
  Underline,
  Undo2,
  X,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { same, type AssetRef, type RichNode } from "@shared/paper/model";
import type { PaperPort } from "@shared/paper/client";
import { Btn, Dialog, EditField, fetchFile, isPhoto, storeFile, uid, usePaper, type Words } from "../../../renderer/src/components/paper/common";

function attachmentNode(
  name: "attachment" | "image",
  port: PaperPort,
  words: Words,
  open: (asset: AssetRef) => void,
) {
  return Node.create({
    name,
    group: "block",
    atom: true,
    draggable: true,
    selectable: true,
    addAttributes() {
      return {
        assetId: { default: null },
        name: { default: "" },
        size: { default: 0 },
        mime: { default: "application/octet-stream" },
      };
    },
    renderHTML({ node }) {
      return ["p", {}, String(node.attrs.name)];
    },
    addNodeView() {
      return ({ node }) => {
        const a = node.attrs;
        const asset = { id: a.assetId, name: a.name, size: a.size, mime: a.mime } as AssetRef;
        const dom = document.createElement("button");
        dom.type = "button";
        dom.className = "pp-asset";
        dom.contentEditable = "false";
        dom.title = asset.name;
        dom.setAttribute("aria-label", asset.name);
        dom.onclick = () => open(asset);
        let url: string | undefined,
          closed = false;
        const caption = document.createElement("span");
        caption.textContent = asset.name + " · " + Math.ceil(asset.size / 1024) + " KB";
        dom.append(caption);
        if (name === "image" && isPhoto(asset)) {
          const img = new Image();
          img.alt = asset.name;
          dom.prepend(img);
          void fetchFile(port, asset)
            .then((blob) => {
              if (!closed) {
                url = URL.createObjectURL(blob);
                img.src = url;
              }
            })
            .catch(() => {
              img.alt = words.missing;
            });
        }
        return {
          dom,
          destroy: () => {
            closed = true;
            if (url) URL.revokeObjectURL(url);
          },
        };
      };
    },
  });
}

export function fileNode(a: AssetRef): JSONContent {
  return {
    type: isPhoto(a) ? "image" : "attachment",
    attrs: { assetId: a.id, name: a.name, size: a.size, mime: a.mime },
  };
}

function ChatFiles({ insert, close }: { insert: (asset: AssetRef) => void; close: () => void }) {
  const { port, words: w } = usePaper();
  const [limit, setLimit] = useState(80);
  const [state, setState] = useState<{ files: { name: string; id: string }[]; hasOlder: boolean }>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    void port
      .command<{ files: { name: string; id: string }[]; hasOlder: boolean }>({
        type: "remote",
        query: { action: "deliveries", limit },
      })
      .then((result) => {
        if (active) setState(result);
      })
      .catch((e) => {
        if (active) setError(String(e));
      });
    return () => {
      active = false;
    };
  }, [port, limit]);
  async function copy(id: string) {
    setBusy(true);
    setError("");
    try {
      insert(await port.command<AssetRef>({ type: "remote", query: { action: "import", id } }));
      close();
    } catch (error) {
      setError(String(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title={w.chatFiles} close={close}>
      <div className="pp-stack">
        {error && <span role="alert">{error}</span>}
        {!state && !error && <span>{w.opening}</span>}
        {state && !state.files.length && <span>{w.noFiles}</span>}
        {state?.files.map((f) => (
          <Btn key={f.id} label={f.name} disabled={busy} onClick={() => void copy(f.id)} />
        ))}
        {state?.hasOlder && <Btn label={w.earlier} onClick={() => setLimit((v) => v + 80)} />}
      </div>
    </Dialog>
  );
}

export function selectedText(editor: Editor | undefined) {
  if (!editor) return "";
  const { from, to, $from } = editor.state.selection;
  if (from !== to) return editor.state.doc.textBetween(from, to, "\n");
  for (let i = $from.depth; i > 0; i--) if ($from.node(i).type.name === "taskItem") return $from.node(i).textContent;
  return "";
}

function moveItem(editor: Editor, direction: number) {
  const { state, view } = editor;
  const { $from } = state.selection;
  for (let depth = $from.depth; depth > 0; depth--) {
    if (!["taskItem", "listItem"].includes($from.node(depth).type.name)) continue;
    const parent = $from.node(depth - 1),
      from = $from.index(depth - 1),
      to = from + direction;
    if (to < 0 || to >= parent.childCount) return;
    const content = [...parent.content.content];
    const old = content[from]!;
    content.splice(from, 1);
    content.splice(to, 0, old);
    const start = $from.start(depth - 1);
    const tr = state.tr.replaceWith(start, $from.end(depth - 1), content);
    const pos = start + content.slice(0, to).reduce((sum, item) => sum + item.nodeSize, 0) + 2;
    view.dispatch(tr.setSelection(TextSelection.near(tr.doc.resolve(pos))).scrollIntoView());
    editor.commands.focus();
    return;
  }
}

function FormatBar({ children }: { children: ReactNode }) {
  const { words, mobile } = usePaper();
  const bar = useRef<HTMLDivElement>(null);
  const [left, showLeft] = useState(false);
  const [right, showRight] = useState(false);
  useLayoutEffect(() => {
    const node = bar.current;
    if (!node || mobile) return;
    const measure = () => {
      showLeft(node.scrollLeft > 1);
      showRight(node.scrollLeft + node.clientWidth < node.scrollWidth - 1);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    observer.observe(node.firstElementChild!);
    node.addEventListener("scroll", measure);
    measure();
    return () => {
      observer.disconnect();
      node.removeEventListener("scroll", measure);
    };
  }, [mobile]);
  const move = (direction: number) => {
    const node = bar.current;
    if (node) node.scrollBy({ left: direction * Math.max(1, node.clientWidth - 33) });
  };
  if (mobile) return <div className="pp-toolbar pp-scroller" role="toolbar" aria-label={words.format}>{children}</div>;
  return (
    <div className="note-format">
      <Btn quiet retainFocus icon={ChevronLeft} label={words.previousTools} disabled={!left} onClick={() => move(-1)} />
      <div className="pp-toolbar pp-scroller" role="toolbar" aria-label={words.format} ref={bar}>
        <div className="note-format-track">{children}</div>
      </div>
      <Btn quiet retainFocus icon={ChevronRight} label={words.moreTools} disabled={!right} onClick={() => move(1)} />
    </div>
  );
}

export function RichEditor({
  body,
  write,
  instance,
  open,
  jump,
  autoFocus,
}: {
  body: RichNode;
  write: (body: RichNode) => void;
  instance: RefObject<Editor | undefined>;
  open: (a: AssetRef) => void;
  jump?: string;
  autoFocus: boolean;
}) {
  const { words: w, port, showError, view } = usePaper();
  const [choosingFiles, setChoosingFiles] = useState(false);
  const element = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null),
    imageInput = useRef<HTMLInputElement>(null);
  const [asking, setAsking] = useState(false),
    [search, setSearch] = useState<string>();
  const [, tick] = useState(0);
  const [loading, setLoading] = useState(false);
  const current = useRef({ write, body, open });
  current.current = { write, body, open };
  const [composing, setComposing] = useState(false);
  const attach = async (files: File[]) => {
    const editor = instance.current;
    if (!editor || !files.length) return;
    setLoading(true);
    try {
      const nodes = [];
      for (const file of files) nodes.push(fileNode(await storeFile(port, file)));
      if (!editor.isDestroyed)
        editor
          .chain()
          .focus()
          .insertContent([...nodes, { type: "paragraph" }])
          .run();
    } catch (error) {
      showError(error);
    } finally {
      setLoading(false);
    }
  };
  useLayoutEffect(() => {
    const mount = element.current!;
    const editor = new Editor({
      element: mount,
      content: current.current.body,
      extensions: [
        StarterKit.configure({
          link: { openOnClick: false, autolink: false, linkOnPaste: false },
          trailingNode: false,
        }),
        TaskList,
        TaskItem.configure({ nested: true }),
        Highlight,
        UniqueID.configure({ types: ["paragraph", "heading", "taskItem", "codeBlock"], generateID: uid }),
        attachmentNode("image", port, w, (a) => current.current.open(a)),
        attachmentNode("attachment", port, w, (a) => current.current.open(a)),
      ],
      editorProps: {
        attributes: { role: "textbox", "aria-label": w.body, "data-placeholder": w.startNote, "aria-multiline": "true", spellcheck: "true" },
        handlePaste: (_view, event) => {
          const files = Array.from(event.clipboardData?.files ?? []);
          if (!files.length) return false;
          void attach(files);
          return true;
        },
        handleDrop: (_view, event) => {
          const files = Array.from(event.dataTransfer?.files ?? []);
          if (!files.length) return false;
          void attach(files);
          return true;
        },
        handleClick: (_view, _pos, event) => {
          const a = (event.target as Element)?.closest?.("a");
          if (a) {
            event.preventDefault();
            if (event.ctrlKey || event.metaKey) window.open(a.href, "_blank", "noopener,noreferrer");
          }
          return false;
        },
      },
      onUpdate: ({ editor: ed }) => {
        current.current.write(ed.getJSON() as RichNode);
      },
      onTransaction: () => tick((value) => value + 1),
      autofocus: false,
      injectCSS: false,
    });
    instance.current = editor;
    if (autoFocus) editor.view.focus();
    tick((value) => value + 1);
    if (jump) {
      editor.state.doc.descendants((node, pos) => {
        if (node.attrs.id === jump) {
          editor.commands.setTextSelection(pos + 2);
          setTimeout(() => {
            if (!editor.isDestroyed) {
              const target = editor.view.nodeDOM(pos);
              if (target instanceof HTMLElement) target.scrollIntoView({ block: "center" });
            }
          }, 0);
        }
      });
    }
    return () => {
      instance.current = undefined;
      editor.destroy();
    };
  }, [port, instance]);
  useEffect(() => {
    const editor = instance.current;
    if (!editor || composing || editor.view.composing || same(editor.getJSON(), body)) return;
    const pos = editor.state.selection.from;
    editor.commands.setContent(body, { emitUpdate: false, errorOnInvalidContent: true });
    editor.commands.setTextSelection(Math.min(pos, editor.state.doc.content.size));
  }, [body, instance, composing]);
  const ed = instance.current;
  function find() {
    if (!ed || !search) return;
    const matches: { from: number; to: number }[] = [];
    ed.state.doc.descendants((node, pos) => {
      if (!node.text) return;
      let offset = 0;
      while ((offset = node.text.toLowerCase().indexOf(search.toLowerCase(), offset)) !== -1) {
        matches.push({ from: pos + offset, to: pos + offset + search.length });
        offset += search.length;
      }
    });
    const match = matches.find((m) => m.from >= ed.state.selection.to) ?? matches[0];
    if (match) ed.chain().focus().setTextSelection(match).scrollIntoView().run();
    else showError(w.noMatch);
  }
  const list = ed?.isActive("taskItem") ? "taskItem" : "listItem";
  return (
    <>
      <FormatBar>
        {ed && (
          <>
            <Btn
              label={w.undo}
              icon={Undo2}
              retainFocus
              disabled={!ed.can().undo()}
              onClick={() => ed.chain().focus().undo().run()}
            />
            <Btn
              label={w.redo}
              icon={Redo2}
              retainFocus
              disabled={!ed.can().redo()}
              onClick={() => ed.chain().focus().redo().run()}
            />
            <Btn
              label={w.checklist}
              icon={ListChecks}
              active={ed.isActive("taskList")}
              retainFocus
              onClick={() => ed.chain().focus().toggleTaskList().run()}
            />
            {ed.isActive(list) && (
              <>
                <Btn label={w.up} icon={ChevronUp} retainFocus onClick={() => moveItem(ed, -1)} />
                <Btn label={w.down} icon={ChevronDown} retainFocus onClick={() => moveItem(ed, 1)} />
                <Btn
                  label={w.indent}
                  icon={IndentIncrease}
                  retainFocus
                  onClick={() => ed.chain().focus().sinkListItem(list).run()}
                />
                <Btn
                  label={w.outdent}
                  icon={IndentDecrease}
                  retainFocus
                  onClick={() => ed.chain().focus().liftListItem(list).run()}
                />
              </>
            )}
            <Btn label={w.picture} icon={ImagePlus} retainFocus onClick={() => imageInput.current?.click()} />
            <Btn label={w.attachment} icon={Paperclip} retainFocus onClick={() => fileInput.current?.click()} />
            <Btn
              label={w.chatFiles}
              icon={Inbox}
              retainFocus
              disabled={!view.connected}
              onClick={() => setChoosingFiles(true)}
            />
            <Btn
              label={w.bold}
              icon={Bold}
              active={ed.isActive("bold")}
              retainFocus
              onClick={() => ed.chain().focus().toggleBold().run()}
            />
            <Btn
              label={w.highlight}
              icon={Highlighter}
              active={ed.isActive("highlight")}
              retainFocus
              onClick={() => ed.chain().focus().toggleHighlight().run()}
            />
            <Btn
              label={w.heading}
              icon={Heading1}
              active={ed.isActive("heading", { level: 1 })}
              retainFocus
              onClick={() => ed.chain().focus().toggleHeading({ level: 1 }).run()}
            />
            <Btn
              label={w.subheading}
              icon={Heading2}
              active={ed.isActive("heading", { level: 2 })}
              retainFocus
              onClick={() => ed.chain().focus().toggleHeading({ level: 2 }).run()}
            />
            <Btn label={w.body} icon={Pilcrow} retainFocus onClick={() => ed.chain().focus().setParagraph().run()} />
            <Btn
              label={w.bullet}
              icon={List}
              active={ed.isActive("bulletList")}
              retainFocus
              onClick={() => ed.chain().focus().toggleBulletList().run()}
            />
            <Btn
              label={w.numbered}
              icon={ListOrdered}
              active={ed.isActive("orderedList")}
              retainFocus
              onClick={() => ed.chain().focus().toggleOrderedList().run()}
            />
            <Btn
              label={w.italic}
              icon={Italic}
              active={ed.isActive("italic")}
              retainFocus
              onClick={() => ed.chain().focus().toggleItalic().run()}
            />
            <Btn
              label={w.underline}
              icon={Underline}
              active={ed.isActive("underline")}
              retainFocus
              onClick={() => ed.chain().focus().toggleUnderline().run()}
            />
            <Btn
              label={w.strike}
              icon={Strikethrough}
              active={ed.isActive("strike")}
              retainFocus
              onClick={() => ed.chain().focus().toggleStrike().run()}
            />
            <Btn
              label={w.link}
              icon={Link}
              active={ed.isActive("link")}
              retainFocus
              onClick={() => (ed.isActive("link") ? ed.chain().focus().unsetLink().run() : setAsking(true))}
            />
            <Btn
              label={w.quote}
              icon={Quote}
              active={ed.isActive("blockquote")}
              retainFocus
              onClick={() => ed.chain().focus().toggleBlockquote().run()}
            />
            <Btn
              label={w.code}
              icon={CodeXml}
              active={ed.isActive("codeBlock")}
              retainFocus
              onClick={() => ed.chain().focus().toggleCodeBlock().run()}
            />
            <Btn
              label={w.rule}
              icon={Minus}
              retainFocus
              onClick={() => ed.chain().focus().setHorizontalRule().run()}
            />
            <Btn
              label={w.date}
              icon={CalendarDays}
              retainFocus
              onClick={() => ed.chain().focus().insertContent(new Date().toLocaleString()).run()}
            />
            <Btn
              label={w.find}
              icon={Search}
              active={search !== undefined}
              onClick={() => setSearch((s) => (s === undefined ? "" : undefined))}
            />
          </>
        )}
      </FormatBar>
      {choosingFiles && ed && (
        <ChatFiles
          close={() => setChoosingFiles(false)}
          insert={(a) => {
            if (!ed.isDestroyed)
              ed.chain()
                .focus()
                .insertContent([fileNode(a), { type: "paragraph" }])
                .run();
          }}
        />
      )}
      {asking && ed && (
        <EditField
          label={w.link}
          placeholder={w.linkPrompt}
          value=""
          close={() => setAsking(false)}
          onSave={(value) => {
            const href = /^(https?:\/\/|mailto:)/i.test(value) ? value : "https://" + value;
            if (ed.state.selection.empty)
              ed.chain()
                .focus()
                .insertContent({ type: "text", text: value, marks: [{ type: "link", attrs: { href } }] })
                .run();
            else ed.chain().focus().setLink({ href }).run();
          }}
        />
      )}
      {search !== undefined && (
        <div className="pp-row">
          <input
            className="pp-grow"
            aria-label={w.find}
            placeholder={w.find}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") find();
            }}
            autoFocus
          />
          <Btn icon={CheckCheck} label={w.next} onClick={find} />
          <Btn icon={X} label={w.close} onClick={() => setSearch(undefined)} />
        </div>
      )}
      <input
        type="file"
        hidden
        ref={imageInput}
        multiple
        accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
        onChange={(e) => {
          void attach(Array.from(e.target.files ?? []));
          e.target.value = "";
        }}
      />
      <input
        type="file"
        hidden
        ref={fileInput}
        multiple
        onChange={(e) => {
          void attach(Array.from(e.target.files ?? []));
          e.target.value = "";
        }}
      />
      {loading && <span className="pp-secondary">{w.loadingAsset}</span>}
      <div
        ref={element}
        className="pp-body"
        data-empty={!composing && body.content?.length === 1 && body.content[0]?.type === "paragraph" && !body.content[0].content?.length}
        onCompositionStart={() => setComposing(true)}
        onCompositionEnd={() => setComposing(false)}
      />
    </>
  );
}
