import { createElement } from "react";
import { AppWindow, FileBraces, FileHeadphone, FileImage, FilePlay, FileText, Workflow } from "lucide-react";
import { assetFormat, type AssetKind } from "@shared/chat-assets";
import { assetMarkup } from "./chat-control-icons";

// Keep the original Word file mark; it is not a generic document icon.
const wordPath = "M5.5 4.1V2.7c0-.8.6-1.4 1.4-1.4h6.2c.8 0 1.4.6 1.4 1.4v10.6c0 .8-.6 1.4-1.4 1.4H6.9c-.8 0-1.4-.6-1.4-1.4v-1.5M8.9 7.7h5.4M1 5.8l1.3 4.5 1.6-3.2 1.6 3.2 1.3-4.5";
const wordProps = {
  viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", strokeWidth: 1.3,
  strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true,
} as const;
const glyphs = {
  document: FileText, json: FileBraces, page: AppWindow, audio: FileHeadphone,
  video: FilePlay, image: FileImage, diagram: Workflow,
};
function glyphName(filename: string, kind?: AssetKind) {
  if (/\.docx?$/i.test(filename)) return "word";
  if (/\.json$/i.test(filename)) return "json";
  return kind ?? assetFormat(filename)?.[0] ?? "document";
}

export function AssetGlyph({ filename, kind }: { filename: string; kind?: AssetKind }) {
  const name = glyphName(filename, kind);
  return name === "word" ? createElement("svg", wordProps, createElement("path", { d: wordPath }))
    : createElement(glyphs[name], { size: 16, "aria-hidden": true });
}

// Only fixed, pre-rendered icons are returned; no Markdown content is interpolated.
export function assetGlyph(filename: string, kind?: AssetKind) {
  const name = glyphName(filename, kind);
  return name === "word"
    ? '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + wordPath + '"/></svg>'
    : assetMarkup[name];
}
