/** Data exchanged by MiBo, the desktop and the bundled phone editor. */
export type { PaperSection as Section } from "../mibo-features";
export interface AssetRef {
  id: string;
  name: string;
  mime: string;
  size: number;
}
export interface RichNode {
  type: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: { type: string; attrs?: Record<string, unknown> }[];
  content?: RichNode[];
}
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
export const motifs = [
  "text",
  "path",
  "rect",
  "ellipse",
  "star",
  "heart",
  "flower",
  "tape",
  "ticket",
  "memo",
  "frame",
  "stamp",
  "sun",
  "moon",
  "rain",
  "dots",
  "leaf",
  "mibo",
  "photo",
  "group",
] as const;
export type Motif = (typeof motifs)[number];
export interface Layer extends Box {
  id: string;
  kind: Motif;
  label?: string;
  angle?: number;
  alpha?: number;
  color?: string;
  ink?: string;
  accent?: string;
  size?: number;
  font?: "sans" | "serif" | "pen" | "mono";
  align?: "left" | "center" | "right";
  text?: string;
  path?: string;
  weight?: number;
  seed?: number;
  amount?: number;
  locked?: boolean;
  asset?: AssetRef;
  crop?: { x: number; y: number; zoom: number };
  children?: Layer[];
  clip?: boolean;
}
export const papers = ["plain", "grid", "dots", "ruled", "cloth"] as const;
export type Paper = (typeof papers)[number];
export interface Annotation extends Box {
  id: string;
  target?: string;
  message: string;
  trace?: string;
  clip?: boolean;
  /** Geometry snapshot for an object-relative annotation. */
  anchor?: Box & { angle?: number };
}
interface BaseDoc {
  title: string;
  trashed?: boolean;
  /** Host-written deletion marker. Never accepted as an edit. */
  purged?: true;
  pinned?: boolean;
}
export interface Note extends BaseDoc {
  kind: "note";
  stationery?: "dots" | "grid" | "ruled" | AssetRef;
  body: RichNode;
  folder?: string;
  tags?: string[];
}
export interface Book extends BaseDoc {
  kind: "book";
  color: string;
  cover?: string;
}
export interface Folder extends BaseDoc {
  kind: "folder";
}
export interface Sheet extends BaseDoc {
  kind: "sheet";
  book: string;
  order: number;
  date: string;
  width: number;
  height: number;
  paper: Paper;
  color: string;
  layers: Layer[];
  annotations: Annotation[];
  applied: string[];
}
export interface Sticker extends BaseDoc {
  kind: "sticker";
  layer: Layer;
}
export type PaperDoc = Note | Book | Folder | Sheet | Sticker;
export interface Revision {
  id: string;
  rev: number;
  seq: number;
  modified: number;
  created: number;
  by: "user" | "mibo";
  doc: PaperDoc;
}
export interface Edit {
  id: string;
  base: number;
  op: string;
  doc: PaperDoc;
}
export function paperSection(doc: PaperDoc) {
  return doc.kind === "note" || doc.kind === "folder" ? "notes" : "journal";
}
export interface Manifest {
  noteStationery?: boolean;
  emptyTrash?: boolean;
  extensions?: Record<import("../mibo-features").FeatureId, boolean>;
  library: string;
  cursor: number;
}
export interface Feed {
  extensions?: Manifest["extensions"];
  until: number;
  next: number;
  more: boolean;
  entries: Revision[];
}
export type Commit = { ok: true; entry: Revision } | { ok: false; current: Revision };
export interface Timing {
  timeZone: string;
  repeat: "daily" | "weekly" | "once";
  time: string;
  date?: string;
  weekday?: number;
}
export type NoteAction = { kind: "message" | "reminder" | "agent"; text: string; timing?: Timing };
export interface DrawAction {
  kind: "draw";
  marks: Annotation[];
  shareWords: boolean;
  previous?: string;
}
export interface Submission {
  id: string;
  page: string;
  generation: string;
  data: NoteAction | DrawAction;
}
export interface Proof {
  mark: Annotation;
  layers: Layer[];
  /** Only the object specifically requested may be replaced. */
  original?: Layer;
}
export interface Job {
  id: string;
  page: string;
  kind: Submission["data"]["kind"];
  created: number;
  status: "running" | "ready" | "sent" | "failed" | "cancelled";
  error?: string;
  proofs?: Proof[];
  plan?: {
    id: string;
    text: string;
    revision: number;
    state: "active" | "paused" | "ended";
    nextAt: number | null;
    timing: Timing;
  };
}
export type ScheduleSummary = {
  id: string;
  title: string;
  revision: number;
  state: "active" | "paused" | "ended";
  kind: "reminder" | "agent";
  nextAt: number | null;
  schedule: Omit<Timing, "repeat"> & { repeat: Timing["repeat"] | "interval"; intervalMinutes?: number };
};
export type TrashEntry = { id: string; rev: number };
export type PaperRequest =
  | { action: "schedule-list" }
  | { action: "schedule-reminder"; op: string; text: string; timing: Timing; generation: string }
  | { action: "schedule-state"; id: string; rev: number; change: "pause" | "resume" | "end"; generation: string }
  | { action: "empty-trash"; section: "notes" | "journal"; entries: TrashEntry[] }
  | {action:"library"; input:Record<string,unknown>}
  | {action:"ledger"; method:"query"|"add"|"update"|"void"|"restore"|"summary"; input:Record<string,unknown>; op:string}
  | { action: "hello" }
  | { action: "pull"; since: number; until?: number }
  | { action: "save"; edit: Edit }
  | { action: "previous"; id: string; rev: number }
  | { action: "asset-put"; asset: AssetRef; offset: number; data: string }
  | { action: "asset-get"; id: string; offset: number }
  | { action: "deliveries"; limit: number }
  | { action: "import"; id: string }
  | { action: "submit"; request: Submission }
  | { action: "jobs"; page: string }
  | { action: "cancel"; id: string }
  | { action: "plan"; id: string; rev: number; change: "pause" | "resume" | "end" | "reschedule"; timing?: Timing };
export type PaperRPC = (request: PaperRequest & { library?: string }) => Promise<unknown>;
export const partSize = 384 * 1024;

export function plain(node: RichNode): string {
  if (node.type === "text") return node.text ?? "";
  if (node.type === "hardBreak") return "\n";
  if (node.type === "image" || node.type === "attachment") return String(node.attrs?.name ?? "");
  const inline = ["paragraph", "heading", "codeBlock"].includes(node.type);
  return node.content?.map(plain).join(inline ? "" : "\n") ?? "";
}

// Folder, tags, stationery and empty editor scaffolding do not constitute a note.
export function hasNoteContent(note: Note) {
  const filled = (n: RichNode): boolean =>
    n.type === "image" || n.type === "attachment" || !!n.text?.trim() || !!n.content?.some(filled);
  return !!note.title.trim() || filled(note.body);
}

export function tasks(node: RichNode): { id: string; text: string; checked: boolean }[] {
  const result: { id: string; text: string; checked: boolean }[] = [];
  visitRich(node, (item) => {
    if (item.type !== "taskItem" || typeof item.attrs?.id !== "string") return;
    const text = item.content
      ?.filter((c) => c.type !== "taskList")
      .map(plain)
      .join(" ")
      .trim();
    if (text) result.push({ id: item.attrs.id, text, checked: item.attrs.checked === true });
  });
  return result;
}

export function visitRich(node: RichNode, fn: (node: RichNode) => void) {
  fn(node);
  node.content?.forEach((child) => visitRich(child, fn));
}
export function updateNode(root: RichNode, id: string, fn: (node: RichNode) => RichNode): RichNode {
  let found = false;
  function edit(n: RichNode): RichNode {
    if (n.attrs?.id === id) {
      found = true;
      return fn(n);
    }
    return n.content ? { ...n, content: n.content.map(edit) } : n;
  }
  const next = edit(root);
  if (!found) throw new Error("笔记内容已变动，请重新打开。");
  return next;
}
export function checkTask(note: Note, id: string, checked: boolean): Note {
  return {
    ...note,
    body: updateNode(note.body, id, (node) => {
      if (node.type !== "taskItem") throw new Error("该项已不在清单里。");
      return { ...node, attrs: { ...node.attrs, checked } };
    }),
  };
}
export function assets(doc: PaperDoc): AssetRef[] {
  const files = new Map<string, AssetRef>();
  function layer(item: Layer) {
    if (item.asset) files.set(item.asset.id, item.asset);
    item.children?.forEach(layer);
  }
  if (doc.kind === "note")
    visitRich(doc.body, (node) => {
      if (node.type === "image" || node.type === "attachment") {
        const a = node.attrs!;
        files.set(String(a.assetId), {
          id: String(a.assetId),
          name: String(a.name),
          size: Number(a.size),
          mime: String(a.mime),
        });
      }
    });
  if (doc.kind === "note" && typeof doc.stationery === "object") files.set(doc.stationery.id, doc.stationery);
  if (doc.kind === "sheet") doc.layers.forEach(layer);
  if (doc.kind === "sticker") layer(doc.layer);
  return [...files.values()];
}

export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b))
    return false;
  const x = a as Record<string, unknown>,
    y = b as Record<string, unknown>;
  return Object.keys(x).every((k) => same(x[k], y[k])) && Object.keys(y).every((k) => k in x || y[k] === undefined);
}

function mergeChecks(base: RichNode, changed: RichNode, other: RichNode): RichNode | undefined {
  const state = (node: RichNode) => new Map(tasks(node).map((item) => [item.id, item]));
  const original = state(base),
    current = state(changed),
    target = state(other);
  let applied = base,
    result = other;
  for (const [id, old] of original) {
    const next = current.get(id);
    if (!next || next.checked === old.checked) continue;
    if (target.get(id)?.text !== old.text) return;
    const toggle = (node: RichNode) => ({ ...node, attrs: { ...node.attrs, checked: next.checked } });
    applied = updateNode(applied, id, toggle);
    result = updateNode(result, id, toggle);
  }
  return same(applied, changed) ? result : undefined;
}

function mergeLayers(base: Layer[], mine: Layer[], theirs: Layer[]): Layer[] | undefined {
  const ids = (items: Layer[]) => items.map((i) => i.id);
  const mineOrder = same(ids(base), ids(mine));
  if (!mineOrder && !same(ids(base), ids(theirs)) && !same(ids(mine), ids(theirs))) return;
  const order = mineOrder ? theirs : mine;
  const lookup = (items: Layer[]) => new Map(items.map((i) => [i.id, i]));
  const a = lookup(mine),
    b = lookup(theirs);
  for (const old of base) {
    const x = a.get(old.id),
      y = b.get(old.id);
    if (!same(x, old) && !same(y, old) && !same(x, y)) return;
  }
  const before = lookup(base);
  for (const item of order) {
    if (!before.has(item.id) && a.has(item.id) && b.has(item.id) && !same(a.get(item.id), b.get(item.id))) return;
  }
  return order.map((item) => (same(a.get(item.id), before.get(item.id)) ? b.get(item.id)! : a.get(item.id)!));
}

/** Three-way merge. Any ambiguous edit stays on disk until the owner resolves it. */
export function reconcile(base: PaperDoc | undefined, mine: PaperDoc, theirs: PaperDoc): PaperDoc | undefined {
  if (same(mine, theirs)) return theirs;
  if (!base || base.kind !== mine.kind || base.kind !== theirs.kind) return;
  if (same(base, mine)) return theirs;
  if (same(base, theirs)) return mine;
  if (base.trashed !== mine.trashed || base.trashed !== theirs.trashed) return;
  const result = { ...theirs } as unknown as Record<string, unknown>;
  for (const key of new Set([...Object.keys(mine), ...Object.keys(base)])) {
    const read = (doc: PaperDoc) => (doc as unknown as Record<string, unknown>)[key];
    if (same(read(base), read(mine)) || same(read(mine), read(theirs))) continue;
    if (same(read(base), read(theirs))) result[key] = read(mine);
    else if (key === "body" && base.kind === "note" && mine.kind === "note" && theirs.kind === "note") {
      const body = mergeChecks(base.body, mine.body, theirs.body) ?? mergeChecks(base.body, theirs.body, mine.body);
      if (!body) return;
      result.body = body;
    } else if (key === "layers" && base.kind === "sheet" && mine.kind === "sheet" && theirs.kind === "sheet") {
      const layers = mergeLayers(base.layers, mine.layers, theirs.layers);
      if (!layers) return;
      result.layers = layers;
    } else return;
  }
  return result as unknown as PaperDoc;
}
