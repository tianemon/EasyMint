import type { Annotation, Box, Layer, Motif, Proof, Sheet } from "@shared/paper/model";
import { same } from "@shared/paper/model";
import { localDay, uid, type Words } from "../../../renderer/src/components/paper/common";

export type Point = { x: number; y: number };
export function bounds(points: Point[]): Box {
  let left = Infinity,
    right = -Infinity,
    top = Infinity,
    bottom = -Infinity;
  for (const p of points) {
    left = Math.min(left, p.x);
    top = Math.min(top, p.y);
    right = Math.max(right, p.x);
    bottom = Math.max(bottom, p.y);
  }
  return { x: left, y: top, w: Math.max(1, right - left), h: Math.max(1, bottom - top) };
}
export function pathFor(points: Point[], box: Box) {
  return points
    .map(
      (p, i) =>
        (i ? "L" : "M") +
        Math.round(((p.x - box.x) * 1000) / box.w) +
        " " +
        Math.round(((p.y - box.y) * 1000) / box.h),
    )
    .join("");
}
export function rotate(point: Point, center: Point, degrees: number) {
  const angle = (degrees * Math.PI) / 180,
    dx = point.x - center.x,
    dy = point.y - center.y;
  return {
    x: center.x + dx * Math.cos(angle) - dy * Math.sin(angle),
    y: center.y + dx * Math.sin(angle) + dy * Math.cos(angle),
  };
}
export const middle = (item: Box) => ({ x: item.x + item.w / 2, y: item.y + item.h / 2 });
export function corners(item: Layer) {
  return [0, 1].flatMap((dx) =>
    [0, 1].map((dy) => rotate({ x: item.x + dx * item.w, y: item.y + dy * item.h }, middle(item), item.angle ?? 0)),
  );
}
export function overlaps(a: Box, b: Box) {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}
export function readyLayer(kind: Motif, sheet: Sheet, words: Words): Layer {
  const sizes: Partial<Record<Motif, [number, number]>> = {
    text: [500, 125],
    tape: [315, 76],
    ticket: [360, 158],
    memo: [335, 235],
    stamp: [335, 145],
    frame: [380, 420],
    rect: [290, 150],
    ellipse: [225, 180],
    rain: [545, 450],
    dots: [320, 310],
  };
  const [w, h] = sizes[kind] ?? [200, 200];
  const color: Partial<Record<Motif, string>> = {
    sun: "#ffd47a",
    memo: "#fff3c8",
    tape: "#ecb2a7",
    flower: "#f3ad9e",
    leaf: "#9fb990",
    ticket: "#e6ce9e",
    frame: "#fffdf7",
    heart: "#f4958c",
    star: "#ffd580",
    moon: "#f2c578",
    mibo: "#fff8e9",
  };
  const text: Partial<Record<Motif, string>> = {
    stamp: localDay(),
    ticket: "19:43",
    text: words.typeHere,
    memo: words.typeHere,
    frame: localDay(),
    mibo: "maid",
  };
  const offset = ((sheet.layers.length % 5) - 2) * 18;
  return {
    id: uid(),
    kind,
    x: (sheet.width - w) / 2 + offset,
    y: (sheet.height - h) / 2 + offset,
    w,
    h,
    color: color[kind] ?? "#afcbd2",
    ink: "#4f423b",
    accent: kind === "flower" ? "#ffd36b" : "#bd6046",
    text: text[kind],
    angle: kind === "tape" ? -9 : kind === "ticket" ? 7 : 0,
    seed: Math.floor(Math.random() * 999999),
    alpha: kind === "tape" ? 0.8 : kind === "rain" ? 0.4 : 1,
    size: kind === "frame" ? 26 : kind === "text" ? 48 : 35,
  };
}
export const copyLayer = (layer: Layer): Layer => ({ ...layer, id: uid(), children: layer.children?.map(copyLayer) });
export function groupOf(layers: Layer[]): Layer {
  const frame = bounds(layers.flatMap(corners));
  const children = layers.map((item) => ({
    ...item,
    x: ((item.x - frame.x) * 1000) / frame.w,
    y: ((item.y - frame.y) * 1000) / frame.h,
    w: (item.w * 1000) / frame.w,
    h: (item.h * 1000) / frame.h,
    size: item.size ? (item.size * 1000) / frame.h : undefined,
  }));
  return { ...frame, id: uid(), kind: "group", children };
}

export function splitGroup(group: Layer): Layer[] {
  const center = middle(group);
  return (group.children ?? []).map((child) => {
    const x = group.x + (child.x * group.w) / 1000,
      y = group.y + (child.y * group.h) / 1000;
    const w = (child.w * group.w) / 1000,
      h = (child.h * group.h) / 1000;
    const point = rotate(middle({ x, y, w, h }), center, group.angle ?? 0);
    return {
      ...child,
      x: point.x - w / 2,
      y: point.y - h / 2,
      w,
      h,
      size: child.size ? (child.size * group.h) / 1000 : undefined,
      angle: (group.angle ?? 0) + (child.angle ?? 0),
      alpha: (group.alpha ?? 1) * (child.alpha ?? 1),
    };
  });
}

export function markAt(sheet: Sheet, mark: Annotation) {
  const layer = sheet.layers.find((l) => l.id === mark.target);
  return layer
    ? { x: layer.x, y: layer.y, w: layer.w, h: layer.h, angle: layer.angle }
    : { x: mark.x, y: mark.y, w: mark.w, h: mark.h, angle: 0 };
}
export function targetChanged(sheet: Sheet, proof: Proof) {
  if (!proof.mark.target) return false;
  const current = sheet.layers.find((l) => l.id === proof.mark.target);
  if (!current || current.locked || !proof.original) return true;
  return !same({ ...proof.original, ...markAt(sheet, proof.mark) }, current);
}
export function proofLayer(sheet: Sheet, proof: Proof): Layer {
  return {
    ...markAt(sheet, proof.mark),
    id: uid(),
    kind: "group",
    label: proof.mark.message,
    children: proof.layers.map(copyLayer),
    clip: true,
    path: proof.mark.clip ? proof.mark.trace : undefined,
  };
}
export function inside(item: Box, width: number, height: number): Box {
  const w = Math.min(item.w, width),
    h = Math.min(item.h, height);
  return { x: Math.max(0, Math.min(item.x, width - w)), y: Math.max(0, Math.min(item.y, height - h)), w, h };
}
