import DOMPurify from "dompurify";
import { Marked, Renderer, type Tokens } from "marked";
import { chatMath } from "./chat-math";
import { assetGlyph } from "./asset-glyph";
import { assetRef, localAssetPath, type AssetTarget } from "@shared/chat-assets";

function escape(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}
function fileLink(href: string) {
  const card = href.startsWith("em-card:");
  const raw = card ? href.slice(8) : href;
  if (raw.startsWith("em-asset:")) {
    const ref = raw.slice(9);
    const target = assetRef(ref);
    if (target) return { card, target: target as AssetTarget, attr: "data-em-asset", value: ref };
  } else {
    const path = localAssetPath(raw);
    if (path) return { card, target: { path } as AssetTarget, attr: "data-em-file", value: path };
  }
  return null;
}
function createChatRenderer(delivered?: ReadonlyMap<string, string>) {
  const renderer = new Renderer();
  renderer.link = function ({ href, tokens, title }: Tokens.Link) {
    const label = this.parser.parseInline(tokens);
    const link = fileLink(href);
    if (link) {
      const version = link.attr === "data-em-file" ? delivered?.get(link.value) : undefined;
      const filename =
        link.attr === "data-em-file" ? link.value : this.parser.parseInline(tokens, this.parser.textRenderer);
      const tooltip = title || (link.attr === "data-em-file" ? link.value : "");
      const glyph = assetGlyph(filename);
      return (
        '<a href="#" ' +
        (version ? "data-em-asset" : link.attr) +
        '="' +
        escape(version ?? link.value) +
        '"' +
        (version ? ' data-em-filename="' + escape(filename) + '"' : "") +
        (tooltip ? ' data-em-tooltip="' + escape(tooltip) + '"' : "") +
        '><span aria-hidden="true" class="em-asset-glyph">' +
        glyph +
        "</span>" +
        label +
        "</a>"
      );
    }
    if (!/^(https?:|mailto:)/i.test(href) || /[\u0000-\u0020]/.test(href)) return label;
    return (
      '<a href="' +
      escape(href) +
      '" target="_blank" rel="noopener noreferrer"' +
      (title ? ' data-em-tooltip="' + escape(title) + '"' : "") +
      ">" +
      label +
      "</a>"
    );
  };
  return renderer;
}
const md = new Marked({ breaks: true, renderer: createChatRenderer() }, chatMath);
export function renderChatMarkdown(text: string, delivered?: ReadonlyMap<string, string>) {
  const parser = delivered?.size ? new Marked({ breaks: true, renderer: createChatRenderer(delivered) }, chatMath) : md;
  return DOMPurify.sanitize(parser.parse(text, { async: false }), { ADD_ATTR: ["target"] });
}
// User/platform input may contain Markdown, never app commands, tracking pixels or raw HTML.
const inputRenderer = new Renderer();
inputRenderer.html = ({text}) => escape(text);
inputRenderer.image = ({text}) => escape(text);
inputRenderer.link = function ({href,tokens}) {
  const label = this.parser.parseInline(tokens);
  return /^(https?:|mailto:)/i.test(href) && !/[\u0000-\u0020]/.test(href)
    ? '<a href="' + escape(href) + '" target="_blank" rel="noopener noreferrer">' + label + '</a>' : label;
};
const inputMarkdown = new Marked({ breaks: true, renderer: inputRenderer }, chatMath);
export function renderMessageBody(text: string) {
  return DOMPurify.sanitize(inputMarkdown.parse(text, {async:false}), {ADD_ATTR:["target"]});
}
export function messageFileCards(text: string) {
  const cards = new Map<string, { target: AssetTarget; name: string }>();
  if (!text.includes("em-card:")) return [];
  md.walkTokens(md.lexer(text), (token) => {
    if (token.type !== "link") return;
    const link = fileLink(token.href);
    if (link?.card) cards.set(link.value, { target: link.target, name: token.text });
  });
  return [...cards.values()];
}
