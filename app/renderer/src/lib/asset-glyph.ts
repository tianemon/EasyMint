import { assetFormat, type AssetKind } from "@shared/chat-assets";

// One 16-unit drawing per file type, shared by Markdown references and delivery cards.
const paths: Record<AssetKind | "word" | "json", string> = {
  word: "M5.5 4.1V2.7c0-.8.6-1.4 1.4-1.4h6.2c.8 0 1.4.6 1.4 1.4v10.6c0 .8-.6 1.4-1.4 1.4H6.9c-.8 0-1.4-.6-1.4-1.4v-1.5M8.9 7.7h5.4M1 5.8l1.3 4.5 1.6-3.2 1.6 3.2 1.3-4.5",
  document: "M3 2h7l3 3v9H3z M9.5 2v4H13 M5.6 8.7h4.8 M5.6 11.1h3.3",
  json: "M6 2H5a1 1 0 0 0-1 1v2.5A2.5 2.5 0 0 1 1.5 8 2.5 2.5 0 0 1 4 10.5V13a1 1 0 0 0 1 1h1 M10 2h1a1 1 0 0 1 1 1v2.5A2.5 2.5 0 0 0 14.5 8a2.5 2.5 0 0 0-2.5 2.5V13a1 1 0 0 1-1 1h-1",
  page: "M3 2.5h10a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5H3A1.5 1.5 0 0 1 1.5 12V4A1.5 1.5 0 0 1 3 2.5z M1.6 5.6h12.8",
  video:
    "M3 3h10a1.5 1.5 0 0 1 1.5 1.5v7A1.5 1.5 0 0 1 13 13H3a1.5 1.5 0 0 1-1.5-1.5v-7A1.5 1.5 0 0 1 3 3z M6.7 5.7l3.6 2.3-3.6 2.3z",
  audio: "M6 11V4l7-1v7 M6 11a2 2 0 1 1-2-2 2 2 0 0 1 2 2z M13 10a2 2 0 1 1-2-2 2 2 0 0 1 2 2z",
  image:
    "M3.5 2h9A1.5 1.5 0 0 1 14 3.5v9a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 12.5v-9A1.5 1.5 0 0 1 3.5 2z M2.5 11.7l3.8-4 2.9 3 1.6-1.8 3.1 3.1 M10.8 5a.7.7 0 1 0 0 1.4.7.7 0 0 0 0-1.4z",
  diagram: "M6 1.5h4v3H6z M8 4.5V8 M3.4 10V8h9.2v2 M1.5 10.5h4v3.5h-4z M10.5 10.5h4v3.5h-4z",
};
export function assetGlyph(filename: string, kind?: AssetKind) {
  if (/\.docx?$/i.test(filename)) return paths.word;
  if (/\.json$/i.test(filename)) return paths.json;
  return paths[kind ?? assetFormat(filename)?.[0] ?? "document"];
}
