import { z } from "zod";
import {
  motifs,
  papers,
  partSize,
  type Layer,
  type RichNode,
  type PaperDoc,
  type PaperRequest,
} from "../../../shared/paper/model";

const id = z.uuid();
const natural = z.number().int().nonnegative();
const color = z.string().regex(/^#[0-9a-f]{6}$/i);
const point = z.number().finite();
const bounds = { x: point, y: point, w: point.positive(), h: point.positive() };
const box = z.object(bounds).strict();
const vectorPath = z.string().regex(/^[Mm][MmLlHhVvCcSsQqTtAaZzEe0-9+.,\s-]*$/);
const fileName = z
  .string()
  .min(1)
  .refine((name) => !/[\\/\0\r\n]/.test(name) && name !== "." && name !== "..");
const mime = z.string().regex(/^[\w.+-]+\/[\w.+-]+$/);
export const asset = z.object({ id, name: fileName, mime, size: natural }).strict();

const attributes = z
  .object({
    id: id.nullable().optional(),
    level: z.number().int().min(1).max(6).optional(),
    checked: z.boolean().optional(),
    language: z.string().nullable().optional(),
    start: natural.optional(),
    type: z.string().nullable().optional(),
    assetId: id.optional(),
    name: fileName.optional(),
    size: natural.optional(),
    mime: mime.optional(),
    width: z.number().positive().nullable().optional(),
    height: z.number().positive().nullable().optional(),
    src: z.literal("").nullable().optional(),
    title: z.string().nullable().optional(),
    alt: z.string().nullable().optional(),
  })
  .strict();

const mark = z
  .object({
    type: z.enum(["bold", "italic", "strike", "underline", "code", "link", "highlight"]),
    attrs: z
      .object({
        href: z
          .string()
          .regex(/^(https?:\/\/|mailto:)/i)
          .optional(),
        target: z.literal("_blank").nullable().optional(),
        rel: z.string().nullable().optional(),
        class: z.null().optional(),
        title: z.string().nullable().optional(),
        color: color.nullable().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

const node: z.ZodType<RichNode> = z.lazy(() =>
  z
    .object({
      type: z.enum([
        "doc",
        "paragraph",
        "text",
        "heading",
        "blockquote",
        "codeBlock",
        "hardBreak",
        "horizontalRule",
        "bulletList",
        "orderedList",
        "listItem",
        "taskList",
        "taskItem",
        "image",
        "attachment",
      ]),
      attrs: attributes.optional(),
      text: z.string().optional(),
      marks: z.array(mark).optional(),
      content: z.array(node).optional(),
    })
    .strict(),
);

function validDocument(body: RichNode) {
  const seen = new Set<string>();
  function valid(n: RichNode): boolean {
    const a = n.attrs;
    if (typeof a?.id === "string") {
      if (seen.has(a.id)) return false;
      seen.add(a.id);
    }
    if (n.type === "text") return !!n.text && !n.content;
    if (n.text !== undefined) return false;
    if (n.type === "taskItem" && (!a?.id || typeof a.checked !== "boolean")) return false;
    if (n.type === "image" || n.type === "attachment") {
      return (
        !!(a?.assetId && a.name && a.mime && a.size !== undefined) &&
        !n.content &&
        (n.type !== "image" || /^image\/(png|jpeg|gif|webp|avif)$/i.test(String(a.mime)))
      );
    }
    const children = n.content ?? [];
    switch (n.type) {
      case "paragraph":
      case "heading":
        return children.every((c) => ["text", "hardBreak"].includes(c.type) && valid(c));
      case "codeBlock":
        return children.every((c) => c.type === "text" && valid(c));
      case "hardBreak":
      case "horizontalRule":
        return !children.length;
      case "taskList":
        return !!children.length && children.every((c) => c.type === "taskItem" && valid(c));
      case "orderedList":
      case "bulletList":
        return !!children.length && children.every((c) => c.type === "listItem" && valid(c));
      case "listItem":
      case "taskItem":
        if (children[0]?.type !== "paragraph") return false;
    }
    return (
      !!children.length &&
      children.every((c) => !["doc", "text", "hardBreak", "listItem", "taskItem"].includes(c.type) && valid(c))
    );
  }
  return body.type === "doc" && valid(body);
}

export const layer: z.ZodType<Layer> = z.lazy(() =>
  z
    .object({
      ...bounds,
      id,
      kind: z.enum(motifs),
      label: z.string().optional(),
      angle: point.optional(),
      alpha: point.min(0).max(1).optional(),
      color: color.optional(),
      ink: color.optional(),
      accent: color.optional(),
      size: point.positive().optional(),
      text: z.string().optional(),
      font: z.enum(["sans", "pen", "serif", "mono"]).optional(),
      align: z.enum(["left", "center", "right"]).optional(),
      path: vectorPath.optional(),
      weight: point.nonnegative().optional(),
      seed: z.number().int().optional(),
      amount: point.min(0).max(1).optional(),
      locked: z.boolean().optional(),
      clip: z.boolean().optional(),
      asset: asset.optional(),
      crop: z
        .object({ x: point, y: point, zoom: point.min(1) })
        .strict()
        .optional(),
      children: z.array(layer).optional(),
    })
    .strict()
    .refine((item) => {
      if (item.kind === "photo")
        return !item.children && !!item.asset && /^image\/(png|jpeg|gif|webp|avif)$/i.test(item.asset.mime);
      if (item.asset) return false;
      if (item.kind === "group") return !!item.children?.length;
      if (item.children) return false;
      return item.kind !== "path" || !!item.path;
    }, "图层内容与类型不匹配。"),
);

const annotation = box
  .extend({
    id,
    message: z.string(),
    target: id.optional(),
    trace: vectorPath.optional(),
    clip: z.boolean().optional(),
    anchor: box.extend({ angle: point.optional() }).optional(),
  })
  .strict();
const common = { title: z.string(), trashed: z.boolean().optional(), pinned: z.boolean().optional() };
const documentSchema: z.ZodType<PaperDoc> = z
  .discriminatedUnion("kind", [
    z
      .object({
        ...common,
        kind: z.literal("note"),
        stationery: z.union([
          z.enum(["dots", "grid", "ruled"]),
          asset.refine(a => /^image\/(png|jpeg|gif|webp|avif)$/i.test(a.mime)),
        ]).optional(),
        folder: id.optional(),
        // Accepted only for round-tripping offline edits from older clients. No access semantics.
        personal: z.boolean().optional(),
        tags: z.array(z.string()).optional(),
        body: node.refine(validDocument, "无法保存不完整或含重复标识的笔记。"),
      })
      .strict(),
    z.object({ ...common, kind: z.literal("folder") }).strict(),
    z.object({ ...common, kind: z.literal("book"), color, cover: id.optional() }).strict(),
    z.object({ ...common, kind: z.literal("sticker"), layer }).strict(),
    z
      .object({
        ...common,
        kind: z.literal("sheet"),
        book: id,
        order: point,
        date: z.string(),
        width: point.positive(),
        height: point.positive(),
        paper: z.enum(papers),
        color,
        layers: z.array(layer),
        annotations: z.array(annotation),
        applied: z.array(z.string()),
      })
      .strict(),
  ])
  .refine((doc) => {
    if (doc.kind !== "sheet") return true;
    if (
      ![
        [900, 1200],
        [1200, 900],
        [1200, 1200],
      ].some(([width, height]) => width === doc.width && height === doc.height)
    )
      return false;
    const seen = new Set<string>();
    function distinct(item: Layer): boolean {
      if (seen.has(item.id)) return false;
      seen.add(item.id);
      return !item.children || item.children.every(distinct);
    }
    return doc.layers.every(distinct) && new Set(doc.annotations.map((n) => n.id)).size === doc.annotations.length;
  }, "请检查手账画幅和图层、留言标识。");

export const editSchema = z.object({ id, op: id, base: natural, doc: documentSchema }).strict();
const timing = z
  .object({
    timeZone: z.string().min(1),
    repeat: z.enum(["daily", "weekly", "once"]),
    time: z.string().regex(/^\d\d:\d\d$/),
    date: z
      .string()
      .regex(/^\d{4}-\d\d-\d\d$/)
      .optional(),
    weekday: z.number().int().min(0).max(6).optional(),
  })
  .strict()
  .refine((t) => t.repeat !== "once" || !!t.date);
export const submission = z
  .object({
    id,
    page: id,
    generation: id,
    data: z.union([
      z
        .object({
          kind: z.enum(["message", "reminder", "agent"]),
          text: z.string().trim().min(1),
          timing: timing.optional(),
        })
        .strict(),
      z
        .object({
          kind: z.literal("draw"),
          marks: z.array(annotation).min(1),
          shareWords: z.boolean(),
          previous: id.optional(),
        })
        .strict(),
    ]),
  })
  .strict();
const requestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("schedule-list") }),
  z.object({ action: z.literal("schedule-reminder"), op:id, text:z.string().trim().min(1), timing, generation:z.string().min(1) }),
  z.object({ action: z.literal("schedule-state"), id, rev:natural.positive(), change:z.enum(["pause","resume","end"]), generation:z.string().min(1) }),
  z.object({ action: z.literal("empty-trash"), section: z.enum(["notes","journal"]),
    entries: z.array(z.strictObject({id, rev: natural.positive()})).min(1) }),
  z.object({action:z.literal("library"),input:z.record(z.string(),z.unknown())}),
  z.object({action:z.literal("ledger"),method:z.enum(["query","add","update","void","restore","summary"]),input:z.record(z.string(),z.unknown()),op:z.uuid()}),
  z.object({ action: z.literal("hello") }),
  z.object({ action: z.literal("pull"), since: natural, until: natural.optional() }),
  z.object({ action: z.literal("save"), edit: editSchema }),
  z.object({ action: z.literal("previous"), id, rev: natural }),
  z.object({
    action: z.literal("asset-put"),
    asset,
    offset: natural,
    data: z
      .string()
      .max((partSize / 3) * 4)
      .base64(),
  }),
  z.object({ action: z.literal("asset-get"), id, offset: natural }),
  z.object({ action: z.literal("deliveries"), limit: natural.positive() }),
  z.object({ action: z.literal("import"), id }),
  z.object({ action: z.literal("submit"), request: submission }),
  z.object({ action: z.literal("jobs"), page: id }),
  z.object({ action: z.literal("cancel"), id }),
  z.object({
    action: z.literal("plan"),
    id,
    rev: natural,
    change: z.enum(["pause", "resume", "end", "reschedule"]),
    timing: timing.optional(),
  }),
]);
export function parsePaperRequest(raw: unknown): PaperRequest {
  return requestSchema.parse(raw);
}
