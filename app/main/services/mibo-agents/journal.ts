import { createHash } from "node:crypto";
import { z } from "zod";
import { journalTools, partInstructions, proposedPart } from "../../../extensions/journal/tools";
import type { Sheet } from "../../../shared/paper/model";
import type { PaperStore } from "../paper/store";
import { page, range, tool } from "./tools";

function active(store: PaperStore, id: string) {
  const row = store.read(id);
  if (!row || row.doc.kind !== "sheet" || row.doc.trashed) throw Error("手账页不存在或已移除。");
  const book = store.read(row.doc.book);
  if (!book || book.doc.kind !== "book" || book.doc.trashed) throw Error("手账册已移除。");
  return { doc: row.doc, revision: row.rev };
}
const id = z.uuid();
export function journalAccess(
  store: PaperStore,
  generation: string,
  requestId: string,
  guard: () => void,
  changed: () => void,
) {
  return [
    tool(
      "list_journals",
      "查找手账",
      "查询手账册和页面的 ID、标题及版本。可按 bookId、query 查询，不读取照片和纸面文字。",
      z.strictObject({ bookId: id.optional(), query: z.string().optional(), ...range }),
      guard,
      (a) => {
        const list = store.journals();
        const books = new Set(list.filter((r) => r.doc.kind === "book").map((r) => r.id));
        const items = list
          .map(({ id, doc, rev }) =>
            doc.kind === "book"
              ? { bookId: id, title: doc.title, revision: rev }
              : doc.kind === "sheet" && books.has(doc.book)
                ? { bookId: doc.book, pageId: id, title: doc.title, date: doc.date, revision: rev }
                : null,
          )
          .filter((row) => row && (!a.bookId || row.bookId === a.bookId) && (!a.query || row.title.includes(a.query)));
        return page(items, a);
      },
    ),
    tool(
      "read_journal",
      "读取手账布局",
      "读取指定页的尺寸、纸张、物件位置、配色和创作留言。照片与日记正文不会返回。",
      z.strictObject({ pageId: id }),
      guard,
      ({ pageId }) => {
        const { doc, revision } = active(store, pageId);
        return {
          pageId,
          revision,
          width: doc.width,
          height: doc.height,
          paper: doc.paper,
          color: doc.color,
          selections: doc.annotations.map(({ id, ...a }) => ({ selectionId: id, ...a })),
          objects: doc.layers.map(({ kind, x, y, w, h, angle, color, ink }) => ({
            kind,
            x,
            y,
            w,
            h,
            angle,
            color,
            ink,
          })),
        };
      },
    ),
    tool(
      "journal_propose",
      "提交手账试贴",
      "为已有手账页设计可编辑部件，用户贴上后才改变原稿。" +
        partInstructions,
      z.strictObject({
        pageId: id,
        revision: z.int().positive().describe("手账页当前版本"),
        selectionId: id.optional().describe("已存留言 ID，省略则为整页设计"),
        previousId: id.optional().describe("同页旧候选 ID"),
        parts: z.array(proposedPart).min(1),
      }),
      guard,
      async (a, call) => {
        const { doc, revision } = active(store, a.pageId);
        if (revision !== a.revision) throw Error("手账页已有变化，请核对新版。");
        const key = createHash("sha256")
          .update(JSON.stringify([generation, requestId, call]))
          .digest("hex");
        const jobId = [
          key.slice(0, 8),
          key.slice(8, 12),
          "4" + key.slice(13, 16),
          "a" + key.slice(17, 20),
          key.slice(20, 32),
        ].join("-");
        const old = a.previousId ? store.job(a.previousId)?.job : undefined;
        if (a.previousId && (!old || old.page !== a.pageId || old.status !== "ready"))
          throw Error("候选与当前手账页不匹配。");
        const prior = old?.proofs?.find(
          (p) => !p.mark.target && !p.mark.x && !p.mark.y && p.mark.w === doc.width && p.mark.h === doc.height,
        );
        const mark = a.selectionId
          ? doc.annotations.find((m) => m.id === a.selectionId)
          : {
              id: prior?.mark.id ?? jobId,
              message: doc.title.trim() || doc.date,
              x: 0,
              y: 0,
              w: doc.width,
              h: doc.height,
            };
        if (!mark) throw Error("原留言已移除。");
        const sheet: Sheet = a.selectionId ? doc : { ...doc, annotations: [...doc.annotations, mark] };
        const data = { kind: "draw" as const, marks: [mark], shareWords: false, previous: a.previousId };
        const draft = journalTools(sheet, data, old, guard);
        const reply = await draft.tool.execute(call, { index: 0, parts: a.parts }, undefined, undefined, {} as never);
        guard();
        if (active(store, a.pageId).revision !== revision) throw Error("手账页已有变化，请核对新版。");
        const { job, fresh } = store.reserve(
          { id: jobId, page: a.pageId, generation, data },
          "dialogue:" + key,
          a.parts,
        );
        const saved = fresh ? store.finish({ ...job, status: "ready", proofs: [...draft.proofs.values()] }) : job;
        if (saved.status !== "ready") throw Error("候选尚未保存。");
        changed();
        return {
          proposalId: jobId,
          pageId: a.pageId,
          revision,
          state: "ready",
          applied: false,
          feedback: reply.content,
        };
      },
    ),
    tool(
      "read_proposal",
      "查手账候选",
      "按候选 ID 读取试贴状态与可重用的部件。",
      z.strictObject({ proposalId: id }),
      guard,
      ({ proposalId }) => {
        const job = store.job(proposalId)?.job;
        if (!job || job.kind !== "draw") throw Error("未找到候选。");
        const { doc, revision } = active(store, job.page);
        return {
          proposalId,
          pageId: job.page,
          revision,
          status: job.status,
          proofs: job.proofs?.map((p) => ({
            selectionId: doc.annotations.some((item) => item.id === p.mark.id) ? p.mark.id : undefined,
            resolved: doc.applied.includes(job.id + "/" + p.mark.id),
            parts: p.layers.map(({ id: _id, seed: _seed, size, ...rest }) => ({
              ...rest,
              size: size === undefined ? undefined : (size * 1000) / rest.h,
            })),
          })),
        };
      },
    ),
  ];
}
