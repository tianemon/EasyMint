import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { skillTools } from "../../main/services/mibo-agents/skills";
import { DialogueStore } from "../../main/services/mibo-agents/store";
import { journalAccess } from "../../main/services/mibo-agents/journal";
import { PaperStore } from "../../main/services/paper/store";
import type { ToolDefinition } from "../../main/services/pi-sdk";
import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { Path2D } from "@napi-rs/canvas";
import type { Job, Sheet } from "../../shared/paper/model";
import { journalTools } from "./tools";

const mark = { id: randomUUID(), x: 0, y: 0, w: 900, h: 1200, message: "一杯热咖啡" };
const sheet: Sheet = {
  kind: "sheet",
  book: randomUUID(),
  title: "早餐",
  date: "2026-12-24",
  order: 0,
  width: 900,
  height: 1200,
  paper: "plain",
  color: "#fff6e2",
  layers: [],
  annotations: [mark],
  applied: [],
};
function draw(previous?: Job) {
  return journalTools(sheet, { kind: "draw", marks: [mark], shareWords: false }, previous, () => {});
}
const steam = {
  kind: "path",
  label: "蒸汽",
  x: 650,
  y: 200,
  w: 40,
  h: 84,
  ink: "#30475A",
  weight: 2,
  path: "M20 84C5 58 35 42 20 0",
};
async function submit(draft: ReturnType<typeof draw>, parts: unknown[]) {
  await draft.tool.execute(randomUUID(), { index: 0, parts }, undefined, undefined, {} as never);
  return draft.proofs.get(0)!.layers;
}

it("maps explicitly local art to native coordinates exactly once, preserving legacy paths and editability", async () => {
  const original = draw();
  const [legacy, local] = await submit(original, [steam, { ...steam, pathUnits: "local" }]);
  expect(legacy!.path).toBe(steam.path);
  expect(local).toMatchObject({ label: "蒸汽", w: 40, h: 84, x: 650, y: 200, weight: 2 });
  expect(local).not.toHaveProperty("pathUnits");
  const bounds = new Path2D(local!.path!).computeTightBounds();
  expect(bounds[1]).toBeCloseTo(0);
  expect(bounds[3]).toBeCloseTo(1000);
  expect(bounds[0]).toBeGreaterThan(300);
  expect(bounds[2]).toBeLessThan(700);
  const revise = draw({
    id: randomUUID(),
    page: randomUUID(),
    created: 1,
    status: "ready",
    kind: "draw",
    proofs: [...original.proofs.values()],
  });
  const prev = JSON.parse(revise.prompt).requests[0].previous;
  const [, next] = await submit(revise, prev);
  expect(next).toMatchObject({ path: local!.path, weight: 2, seed: local!.seed });
});

it("rejects invalid local geometry without replacing a valid proof", async () => {
  const draft = draw();
  const good = await submit(draft, [steam]);
  for (const path of ["M10 2L", "M4 4H8<script>"]) {
    await expect(submit(draft, [{ ...steam, pathUnits: "local", path }])).rejects.toThrow();
    expect(draft.proofs.get(0)?.layers).toEqual(good);
  }
});

it("loads each illustration study on demand and accepts it through both the selection and conversation tools", async () => {
  const base = mkdtempSync(path.join(tmpdir(), "mibo-illustration-"));
  try {
    const generation = randomUUID(),
      pageId = randomUUID();
    const papers = new PaperStore(base);
    papers.save({ id: sheet.book, base: 0, op: randomUUID(), doc: { kind: "book", title: "样稿", color: "#ffeecc" } });
    papers.save({ id: pageId, base: 0, op: randomUUID(), doc: sheet });
    const chat = journalAccess(
      papers,
      generation,
      randomUUID(),
      () => {},
      () => {},
    );
    const skills = skillTools(
      new DialogueStore(base, generation),
      () => ({
        builtin: path.resolve("resources/prompts/mibo-skills"),
        local: path.join(base, "skills"),
      }),
      () => {},
    );
    async function run(tools: ToolDefinition[], name: string, input: object) {
      const response = await tools
        .find((t) => t.name === name)!
        .execute(randomUUID(), input, undefined, undefined, {} as never);
      const item = response.content[0];
      if (item.type !== "text") throw Error("Expected a text receipt");
      return JSON.parse(item.text);
    }
    const read = async (file?: string) =>
      String((await run(skills, "read_skill", { skillId: "builtin/journal-layout", file })).text);
    const root = await read();
    for (const file of ["gouache", "night", "botanical", "print", "sticker"]) {
      const article = "references/" + file + ".md";
      const detail = "references/details/" + file + ".json";
      expect(root).toContain(article);
      expect(await read(article)).toContain(detail);
      const { parts } = JSON.parse(await read(detail));
      const pasted = await submit(draw(), parts);
      expect(pasted.length).toBeGreaterThan(1);
      for (const part of pasted) {
        if (part.kind !== "path") continue;
        const shape = new Path2D(part.path!);
        const [x, y, right, bottom] = shape.computeTightBounds();
        expect(shape.toSVGString()).not.toBe("");
        expect(right - x + bottom - y).toBeGreaterThan(0);
      }
      const reply = await run(chat, "journal_propose", { pageId, revision: 1, selectionId: mark.id, parts });
      expect(reply).toMatchObject({ state: "ready", applied: false });
      const saved = await run(chat, "read_proposal", { proposalId: reply.proposalId });
      expect(saved.proofs[0].parts).toEqual(parts);
    }
    const { proposalId } = await run(chat, "journal_propose", {
      pageId,
      revision: 1,
      parts: [{ ...steam, pathUnits: "local" }],
    });
    const saved = await run(chat, "read_proposal", { proposalId });
    expect(saved.proofs[0].parts[0]).not.toHaveProperty("pathUnits");
    expect(new Path2D(saved.proofs[0].parts[0].path).computeTightBounds()[3]).toBeCloseTo(1000);
    expect(papers.read(pageId)).toMatchObject({ rev: 1, doc: { layers: [] } });
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
