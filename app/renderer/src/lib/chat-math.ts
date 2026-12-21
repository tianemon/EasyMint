import { renderToString } from "katex";
import { mathTokens, type MathValue } from "../../../shared/chat-math-tokens";

/** Only KaTeX output or escaped literal text is returned, never raw message HTML. */
export function mathHtml({raw, tex, display}: MathValue, output: "htmlAndMathml" | "mathml" = "htmlAndMathml"): string {
  try {
    const html = renderToString(tex, {
      displayMode: display,
      output,
      // 不授予任何可信指令权限；遇到外链、原始 HTML 等时保留原文，而非红色残缺指令。
      trust: () => { throw new Error("Untrusted TeX command"); },
      throwOnError: true,
      strict: "ignore",
      maxExpand: 500,
      maxSize: 20,
    });
    return '<span class="em-math not-prose">' + html + "</span>";
  } catch {
    // 不将异常信息（含原始 TeX）插入 HTML。整段结果仍走聊天原有的 DOMPurify。
    return raw.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  }
}

export const chatMath = mathTokens(mathHtml);
