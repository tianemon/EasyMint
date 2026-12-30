import type { Layer, Sheet } from "@shared/paper/model";
import type { Words } from "../../../renderer/src/components/paper/common";
import type { Illustration } from "./layouts";

export const templates = [
  "essay",
  "rail",
  "flora",
  "cinema",
  "album",
  "garden",
  "wide",
  "postcard",
  "pair",
] as const;
type Key = (typeof templates)[number];
type Artwork = Key | Illustration;

// The existing layer label round-trips through older hosts' strict schemas.
// Store versioned role IDs, and translate them only at presentation boundaries.
const prefix = "mibo:journal:v1:";
export const dateId = (key: Key) => prefix + "date:" + key;
export const artId = (key: Artwork) => prefix + "art:" + key;
export const titleId = prefix + "title";
export const bodyId = prefix + "body";

// Frozen spellings from the original two editors. Keep these independent of
// future copy changes. Never rewrite a saved page just because it was opened.
const legacy: Record<Artwork, [string, string]> = {
  essay: ["图文随笔", "Photo essay"],
  rail: ["沿途车票", "Rail ticket"],
  flora: ["花草图鉴", "Field notes"],
  cinema: ["夜幕放映", "Night cinema"],
  album: ["晨间活页", "Morning pages"],
  garden: ["口袋花园", "Pocket garden"],
  wide: ["满幅横景", "Panorama"],
  postcard: ["留白相纸", "Postcard"],
  pair: ["双幅拼贴", "Diptych"],
  coast: ["海边", "Coast"],
  citrus: ["鲜橘", "Citrus"],
};
const textIds = new Map([
  ["页标题", titleId],
  ["Page title", titleId],
  ["正文", bodyId],
  ["Body", bodyId],
]);
const artIds = new Map<string, string>();
const names = new Map<string, (words: Words) => string>([
  [titleId, (w) => w.pageTitle],
  [bodyId, (w) => w.body],
]);
for (const key of templates) {
  const [zh, en] = legacy[key];
  textIds.set(zh + " · 日期", dateId(key));
  textIds.set(en + " · Date", dateId(key));
  names.set(dateId(key), (w) => w.life[key] + " · " + w.date);
}
for (const key of [...templates, "coast", "citrus"] as const) {
  for (const label of legacy[key]) artIds.set(label, artId(key));
  names.set(artId(key), (w) => w.life[key]);
}

export function templateLabel(layer: Pick<Layer, "kind" | "label">) {
  const { kind, label } = layer;
  if (!label) return label;
  if (kind === "text") return textIds.get(label) ?? label;
  if (kind === "group") return artIds.get(label) ?? label;
  return label;
}
export function layerName(layer: Layer, words: Words) {
  const label = templateLabel(layer);
  const localized =
    label && (layer.kind === "text" || layer.kind === "group") ? names.get(label)?.(words) : undefined;
  return localized || layer.label || layer.text || words[layer.kind];
}
export function templateKey(sheet: Sheet) {
  const date = sheet.layers.find((l) => l.kind === "text" && templateLabel(l)?.startsWith(prefix + "date:"));
  return date && templates.find((key) => dateId(key) === templateLabel(date));
}
