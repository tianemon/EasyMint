import { expect, it } from "vitest";
import { layer } from "../../main/services/paper/schema";
import type { Sheet } from "../../shared/paper/model";
import { paperLooks, readPaperAppearance } from "../../shared/paper/appearance";
import copy from "../../renderer/src/components/paper/copy.json";
import { layouts, makeLayout } from "./renderer/layouts";
it("generates editable native layers without modifying the original journal", () => {
  for (const [width, height] of [
    [900, 1200],
    [1200, 900],
    [1200, 1200],
  ] as const) {
    const sheet: Sheet = {
      kind: "sheet",
      date: "2026-12-26",
      width,
      height,
      color: "#F7EAC0",
      paper: "dots",
      layers: [],
      annotations: [],
      applied: [],
      order: 0,
      title: "海边来信",
      book: crypto.randomUUID(),
    };
    const before = structuredClone(sheet);
    for (const theme of paperLooks)
      for (const kind of layouts)
        for (const subject of ["coast", "citrus"] as const) {
          const additions = makeLayout(sheet, kind, subject, theme, copy.zh);
          const ids = new Set<string>();
          for (const item of additions) {
            expect(layer.parse(item)).toEqual(item);
            for (const piece of [item, ...(item.children ?? [])]) {
              expect(ids.has(piece.id)).toBe(false);
              ids.add(piece.id);
            }
          }
          expect(additions.filter((l) => l.kind === "group").length).toBe(kind === "pair" ? 2 : 1);
          expect(additions.find((l) => l.text === sheet.title)).toBeDefined();
          expect(sheet).toEqual(before);
        }
  }
});
it("round trips only supported local appearance preferences", () => {
  expect(readPaperAppearance('{"look":"cream","mode":"dark","text":"do not persist"}')).toEqual({
    look: "cream",
    mode: "dark",
  });
  expect(readPaperAppearance({ look: "unknown", mode: "light" })).toEqual({ look: "classic", mode: "auto" });
  expect(readPaperAppearance("{")).toEqual({ look: "classic", mode: "auto" });
});
