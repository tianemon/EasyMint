// Only the static HTML / CSS and Markdown paths need pre-rendered SVG.
// Keep react-dom/server and the full icon catalogue out of all renderer bundles.
import { readFileSync, writeFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppWindow, ChevronDown, FileBraces, FileHeadphone, FileImage, FilePlay, FileText, Workflow, X } from "lucide-react";

const check = process.argv.includes("--check");
function generate(path, render) {
  const url = new URL(path, import.meta.url);
  const before = readFileSync(url, "utf8");
  const after = render(before);
  if (before === after) return;
  if (check) throw new Error(path + " is stale. Run node app/renderer/generate-lucide.mjs");
  writeFileSync(url, after);
}
const svg = (component, size, color = "currentColor") =>
  renderToStaticMarkup(createElement(component, { size, color, "aria-hidden": true }));
const chatSendPath = "M1 1l14 7-14 7 4-7-4-7z";
const chatSendSvg = `<svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="${chatSendPath}"></path></svg>`;
const glyphs = { document: FileText, json: FileBraces, page: AppWindow, audio: FileHeadphone, video: FilePlay, image: FileImage, diagram: Workflow };
generate("./src/lib/chat-control-icons.ts", () => [
  "// Generated from lucide-react by node app/renderer/generate-lucide.mjs. Do not hand-edit.",
  `export const chatSendPath = "${chatSendPath}";`,
  "export const assetMarkup = {",
  ...Object.entries(glyphs).map(([key, component]) => "  " + key + ": '" + svg(component, 16) + "',"),
  "} as const;",
  "",
].join("\n"));

generate("./mibo-result.html", html => html
  .replace(/(id="dismiss">).*?(<\/button>)/, "$1" + svg(X, 12) + "$2")
  .replace(/(id="send" disabled>).*?(<\/button>)/, "$1" + chatSendSvg + "$2"));
generate("./src/index.css", css => css.replace(/(select\.input \{\s+appearance: none;\s+background-image: url\("data:image\/svg\+xml,)[^"]+/, "$1" + encodeURIComponent(svg(ChevronDown, 12, "#999"))));
