import type { MarkedExtension, Tokens } from "marked";

export type MathValue = { raw: string; tex: string; display: boolean };

const MAX_TEX = 8192;

/** 在 Markdown 转义反斜杠、拆分下划线之前取出完整公式，代码围栏和代码跨度仍由 Marked 处理。 */
function readMath(src: string) {
  const open = /^(?:\$\$?|\\[\[(])/.exec(src)?.[0];
  if (!open) return;
  const close = open === "\\(" ? "\\)" : open === "\\[" ? "\\]" : open;
  const display = open === "$$" || open === "\\[";
  if (open === "$" && /^\s/.test(src.slice(1, 2))) return;
  for (let i = open.length; i < src.length && i <= open.length + MAX_TEX; i++) {
    if (src.startsWith(close, i)) {
      // $5 到 $10、$5-$10 等价格不配对；也不把下一个 $$ 的前半截当结束符。
      if (open === "$" && (/\s/.test(src[i - 1]!) || /[\d$]/.test(src[i + 1] ?? ""))) return;
      const tex = src.slice(open.length, i).trim();
      if (!tex) return;
      return { raw: src.slice(0, i + close.length), tex, display };
    }
    if (src[i] === "`" || (src[i] === "\n" && !display)) return;
    if (src[i] === "\\") i++;
  }
}

export function mathTokens(render?: (token: MathValue) => string): MarkedExtension { return {
  extensions: [
    {
      name: "displayMath",
      level: "block",
      start(src) {
        const at = src.search(/\n {0,3}(?:\$\$|\\\[)/);
        if (at !== -1) return at + 1;
      },
      tokenizer(src) {
        const indent = /^ {0,3}(?=\$\$|\\\[)/.exec(src)?.[0];
        if (indent === undefined) return;
        const math = readMath(src.slice(indent.length));
        if (!math) return;
        const end = /^[ \t]*(?:\n|$)/.exec(src.slice(indent.length + math.raw.length));
        if (end) return { type: "displayMath", ...math, raw: indent + math.raw + end[0] };
      },
      ...(render && {renderer(token: Tokens.Generic) { return "<div>" + render(token as Tokens.Generic & MathValue) + "</div>\n"; }}),
    },
    {
      name: "inlineMath",
      level: "inline",
      start(src) { return src.search(/\$|\\[\[(]/); },
      tokenizer(src) {
        if (this.lexer.state.inRawBlock) return;
        const math = readMath(src);
        if (math) return { type: "inlineMath", ...math };
        // 流式未闭合的 $$ 作为一整个标记保留，不能退成行内公式。
        if (src.startsWith("$$")) return { type: "text", text: "$$", raw: "$$" };
      },
      ...(render && {renderer: (token: Tokens.Generic) => render(token as Tokens.Generic & MathValue)}),
    },
  ],
}; }
