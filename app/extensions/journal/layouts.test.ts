import { expect, it } from "vitest";
import { layer } from "../../main/services/paper/schema";
import type { Sheet, Layer } from "../../shared/paper/model";
import copy from "../../renderer/src/components/paper/copy.json";
import {
  applyTemplate,
  classic,
  asPhoto,
  openWritingSpace,
  reusableTemplate,
  templateLayers,
  templatePaper,
  templates,
} from "./renderer/templates";
import { layerName } from "./renderer/template-labels";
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
    for (const kind of layouts)
      for (const subject of ["coast", "citrus"] as const) {
        const additions = makeLayout(sheet, kind, subject, copy.zh);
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

it("creates portable journal templates for each paper shape and keeps personal text and photo frames", () => {
  for (const key of templates) {
    for (const [width, height] of [
      [900, 1200],
      [1200, 900],
      [1200, 1200],
    ] as const) {
      const sheet: Sheet = {
        kind: "sheet",
        date: "2026-12-29",
        width,
        height,
        color: templatePaper(key),
        paper: "plain",
        layers: [],
        annotations: [],
        applied: [],
        order: 1,
        title: "一起去山的另一边看春天",
        book: crypto.randomUUID(),
      };
      const body = "雨停了，窗台上的花开了。\n下一站，山间的小镇。";
      const initial = structuredClone(sheet);
      const additions = templateLayers(sheet, key, "coast", copy.zh, body);
      const ids = new Set<string>();
      function visit(piece: Layer) {
        expect(ids.has(piece.id)).toBe(false);
        ids.add(piece.id);
        for (const child of piece.children ?? []) visit(child);
      }
      for (const l of additions) {
        expect(layer.parse(l)).toEqual(l);
        visit(l);
        expect(l.x).toBeGreaterThanOrEqual(0);
        expect(l.y).toBeGreaterThanOrEqual(0);
        expect(l.x + l.w).toBeLessThanOrEqual(width + 0.01);
        expect(l.y + l.h).toBeLessThanOrEqual(height + 0.01);
      }
      for (const text of [sheet.date, sheet.title, body])
        expect(additions.filter((l) => l.kind === "text" && l.text === text)).toHaveLength(1);
      const picture = additions.find((l) => l.kind === "group")!;
      const asset = { id: crypto.randomUUID(), name: "花.webp", mime: "image/webp", size: 234 };
      const photo = asPhoto(picture, asset);
      expect(layer.parse(photo)).toMatchObject({
        kind: "photo",
        id: picture.id,
        asset,
        x: picture.x,
        y: picture.y,
        w: picture.w,
        h: picture.h,
        angle: picture.angle,
      });
      expect(photo.children).toBeUndefined();
      const ready = { ...sheet, layers: additions };
      const checkpoint = structuredClone(ready);
      expect(openWritingSpace(ready, copy.zh)).toBeUndefined();
      const fresh = { ...sheet, layers: templateLayers(sheet, key, "coast", copy.zh) };
      expect(openWritingSpace(fresh, copy.zh), key + " " + width + "x" + height).toMatchObject({ kind: "text" });
      const source = reusableTemplate(ready, copy.zh);
      expect(source?.key).toBe(key);
      const replaced = { ...ready, layers: additions.map((l) => (l === picture ? photo : l)) };
      const reflow = applyTemplate(replaced, "cinema", "coast", copy.zh, reusableTemplate(replaced, copy.zh));
      expect(reflow.layers.filter((l) => l.asset?.id === asset.id)).toHaveLength(1);
      expect(reflow.layers.filter((l) => l.text === body)).toHaveLength(1);
      expect(reflow.layers.filter((l) => l.text === sheet.title)).toHaveLength(1);
      expect(reflow.layers.filter((l) => l.kind === "group")).toHaveLength(0);
      const modified = structuredClone(ready);
      modified.layers[0]!.x += 1;
      expect(reusableTemplate(modified, copy.zh)).toBeUndefined();
      const behind = applyTemplate(modified, "garden", "coast", copy.zh, undefined);
      expect(behind.layers.slice(-modified.layers.length)).toEqual(modified.layers);
      expect(ready).toEqual(checkpoint);
      expect(sheet).toEqual(initial);
      expect(templateLayers(sheet, "blank", "coast", copy.zh)).toEqual([]);
    }
  }
});

it("recognizes intact current and pre-ID templates in either language without rewriting their layers", () => {
  for (const [source, target] of [
    [copy.zh, copy.en],
    [copy.en, copy.zh],
  ] as const) {
    for (const key of templates) {
      for (const subject of classic(key) ? (["citrus", "coast"] as const) : (["coast"] as const)) {
        const sheet: Sheet = {
          kind: "sheet",
          date: "2026-12-29",
          width: 900,
          height: 1200,
          color: templatePaper(key),
          paper: "plain",
          layers: [],
          annotations: [],
          applied: [],
          order: 1,
          title: "一起坐火车",
          book: crypto.randomUUID(),
        };
        const body = "沿着海岸线。";
        const layers = templateLayers(sheet, key, subject, source, body);
        const stable = templateLayers(sheet, key, subject, target, body);
        expect(layers.map((l) => l.label)).toEqual(stable.map((l) => l.label));

        // Reproduce the persisted pre-ID labels independently of the new decoder.
        let picture = 0;
        const legacy = layers.map((l) => {
          if (l.kind === "group") {
            const art = picture++ ? (subject === "coast" ? "citrus" : "coast") : subject;
            return { ...l, label: source.life[classic(key) ? art : key] };
          }
          if (l.kind !== "text") return l;
          if (l.text === sheet.date) return { ...l, label: source.life[key] + " · " + source.date };
          if (l.text === sheet.title) return { ...l, label: source.pageTitle };
          if (l.text === body) return { ...l, label: source.body };
          return l;
        });
        for (const original of [layers, legacy]) {
          const from = { ...sheet, layers: structuredClone(original) };
          const before = structuredClone(from);
          const match = reusableTemplate(from, target);
          expect(match, key).toMatchObject({ key, subject, body });
          expect(from).toEqual(before);
          const title = from.layers.find((l) => l.text === sheet.title)!;
          expect(layerName(title, target)).toBe(target.pageTitle);
          expect(layerName(from.layers.find((l) => l.text === sheet.date)!, target)).toBe(
            target.life[key] + " · " + target.date,
          );
          const next = applyTemplate(from, key === "cinema" ? "rail" : "cinema", "coast", target, match);
          expect(next.layers.filter((l) => l.text === sheet.title)).toHaveLength(1);
          expect(next.layers.filter((l) => l.text === body)).toHaveLength(1);
          expect(next.layers.filter((l) => l.kind === "group")).toHaveLength(1);
          expect(reusableTemplate(next, source)?.body).toBe(body);
          const stripped = { ...from, layers: from.layers.filter((l) => l.text !== body) };
          expect(openWritingSpace(stripped, target)).toBeDefined();
          const edited = structuredClone(from);
          edited.layers.find((l) => l.kind === "group")!.children![0]!.x += 1;
          expect(reusableTemplate(edited, target)).toBeUndefined();
          const overlaid = applyTemplate(edited, "garden", "coast", target, undefined);
          expect(overlaid.layers.slice(-edited.layers.length)).toEqual(edited.layers);
          const photo = asPhoto(from.layers.find((l) => l.kind === "group")!, {
            name: "Body",
            id: crypto.randomUUID(),
            mime: "image/png",
            size: 3,
          });
          photo.crop = { zoom: 1.6, x: 0.45, y: 0.7 };
          const withPhoto = { ...from, layers: from.layers.map((l) => (l.id === photo.id ? photo : l)) };
          const changed = applyTemplate(withPhoto, "flora", "coast", target, reusableTemplate(withPhoto, target));
          expect(changed.layers.filter((l) => l.kind === "photo")).toMatchObject([
            { asset: photo.asset, crop: photo.crop },
          ]);
          expect(changed.layers.some((l) => l.kind === "group")).toBe(false);
          expect(layerName(photo, target)).toBe("Body");
          expect(from).toEqual(before);
        }
      }
    }
  }
});

it("only upgrades unmarked four-layout pages when every old drawing component matches", () => {
  for (const key of layouts) {
    const sheet: Sheet = {
      kind: "sheet",
      book: crypto.randomUUID(),
      date: "2026-12-29",
      order: 1,
      width: 900,
      height: 1200,
      paper: "plain",
      color: "#ffffff",
      title: "旧日记",
      layers: [],
      annotations: [],
      applied: [],
    };
    sheet.layers = makeLayout(sheet, key, "coast", copy.zh);
    let i = 0;
    for (const l of sheet.layers) {
      if (l.kind === "group") l.label = i++ ? "鲜橘" : "海边";
      for (const part of l.children ?? []) {
        if (part.alpha === 1) delete part.alpha;
        if (part.angle === 0) delete part.angle;
      }
    }
    expect(reusableTemplate(sheet, copy.en)?.key).toBe(key);
    const untouched = structuredClone(sheet);
    const next = applyTemplate(sheet, "flora", "coast", copy.en, reusableTemplate(sheet, copy.en));
    expect(next.layers.filter((l) => l.kind === "group")).toHaveLength(1);
    expect(next.layers.filter((l) => l.text === sheet.title)).toHaveLength(1);
    expect(sheet).toEqual(untouched);
    sheet.layers[0]!.children![0]!.color = "#000001";
    expect(reusableTemplate(sheet, copy.en)).toBeUndefined();
  }
});
