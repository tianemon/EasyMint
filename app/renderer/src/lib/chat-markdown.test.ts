// @vitest-environment happy-dom
import { describe, it, expect } from "vitest";
import { messageFileCards, renderChatMarkdown } from "./chat-markdown";
import { getMsgCopyText } from "../components/chat-utils";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AssetGlyph, assetGlyph } from "./asset-glyph";
describe("chat asset markup", () => {
  it("preserves precise URLs and handles local filenames, spaces and drive letters", () => {
    const el = document.createElement("div");
    el.innerHTML = renderChatMarkdown(
      "[文档](<docs/用户 设计.docx>) · [影片](<C:\\Media\\demo.mp4>) · [规范](https://example.org/docs?q=one#part)",
    );
    expect([...el.querySelectorAll("[data-em-file]")].map((a) => a.getAttribute("data-em-file"))).toEqual([
      "docs/用户 设计.docx",
      "C:\\Media\\demo.mp4",
    ]);
    expect(el.querySelector("a[href^=https]")?.getAttribute("href")).toBe(
      "https://example.org/docs?q=one#part",
    );
  });
  it("adds one card only for explicitly marked links outside code", () => {
    const tick = String.fromCharCode(96);
    const text = [
      "[正文](a.docx)",
      "[本轮文件](em-card:a.docx)",
      "[再看](em-card:a.docx)",
      tick + "[示例](em-card:b.mp4)" + tick,
      tick.repeat(3) + "html",
      "[示例](em-card:c.docx)",
      tick.repeat(3),
    ].join("\n\n");
    expect(messageFileCards(text)).toEqual([{ name: "再看", target: { path: "a.docx" } }]);
  });
  it("renders JSON file references with their path and preserves it for a versioned delivery", () => {
    const file = "/tmp/easymint/report.json";
    const source = "[验收记录](" + file + ")";
    const target = "12345678-1234-4123-a123-123456789012/1";
    const el = document.createElement("div");
    el.innerHTML = renderChatMarkdown(source);
    expect(el.querySelector("a")?.getAttribute("data-em-file")).toBe(file);
    expect(el.querySelector("a")?.getAttribute("data-em-tooltip")).toBe(file);
    expect(el.querySelector("svg.lucide-file-braces path")).not.toBeNull();
    expect(assetGlyph(file)).not.toBe(assetGlyph("report.txt"));

    el.innerHTML = renderChatMarkdown(source, new Map([[file, target]]));
    expect(el.querySelector("a")?.getAttribute("data-em-asset")).toBe(target);
    expect(el.querySelector("a")?.getAttribute("data-em-tooltip")).toBe(file);
  });
  it("keeps Markdown and React file icons aligned without interpolating the filename into SVG", () => {
    for (const file of ["先看这里.md", "report.json", "app.html", "music.wav", "demo.mp4", "photo.png", "flow.mmd"]) {
      const markup = assetGlyph(file);
      expect(markup).toBe(renderToStaticMarkup(createElement(AssetGlyph, { filename: file })));
      expect(markup).toContain("lucide-");
      expect(markup).not.toContain(file);
    }
    const el = document.createElement("div");
    el.innerHTML = renderChatMarkdown("[先看这里](先看这里.md) [特殊文件](<a%22%3E%3Csvg%20onload%3D%22bad%22%3E.md>)");
    expect(el.querySelector('a[data-em-file="先看这里.md"] .em-asset-glyph svg.lucide-file-text')).not.toBeNull();
    expect(el.querySelectorAll("a[data-em-file]")).toHaveLength(2);
    expect(el.querySelectorAll("svg")).toHaveLength(2);
    expect(el.querySelector("[onload]")).toBeNull();
    expect(assetGlyph("letter.docx")).toContain('viewBox="0 0 16 16"');
  });
  it("copies the graph meaning at the original location in a reply", () => {
    const fence = String.fromCharCode(96).repeat(3);
    const text = [
      "说明",
      fence + "em-preview",
      "12345678-1234-4123-a123-123456789012/1",
      "架构图",
      "资产 → 项目",
      fence,
      "结论",
    ].join("\n");
    expect(
      getMsgCopyText({ id: 1, role: "ai", timestamp: 0, entries: [{ kind: "text", text, timestamp: 0 }] }),
    ).toBe("说明\n架构图\n资产 → 项目\n结论");
  });
});

it("copies principal file links as portable links while leaving code examples intact", async () => {
  const { copyChatAssets } = await import("@shared/chat-assets");
  const ticks = String.fromCharCode(96).repeat(3);
  const example = ticks + "markdown\n[示例](em-card:path.txt)\n" + ticks;
  expect(copyChatAssets("[设计稿](<em-card:a b.docx>)\n" + example)).toBe("[设计稿](<a b.docx>)\n" + example);
});

describe("chat math", () => {
  function render(source: string, delivered?: Map<string, string>) {
    const el = document.createElement("div");
    el.innerHTML = renderChatMarkdown(source, delivered);
    return el;
  }

  it("typesets the reported physics calculation as accessible display and inline math", () => {
    const block = String.raw`$$h=\frac{\lambda L \cdot \mathbf{n}}{2l}=\frac{589.3\times10^{-9}\times70.28\times10^{-3}\times\mathbf{10}}{2\times5.069\times10^{-3}}=40.85\ \mu m$$`;
    const inline = String.raw`所以 $h=N\cdot\frac{\lambda}{2}$，长度为 $L$。`;
    const el = render("### 计算\n\n" + block + "\n\n" + inline);
    expect(el.querySelectorAll(".katex-display")).toHaveLength(1);
    expect(el.querySelectorAll(".katex-html[aria-hidden=true]")).toHaveLength(3);
    expect(el.querySelectorAll("math mfrac")).toHaveLength(3);
    expect(el.querySelectorAll(".katex-display .mfrac")).toHaveLength(2);
    expect(el.textContent).not.toContain("$$");
  });

  it("keeps multiline formulas, CJK text and backslash delimiters with versioned asset links", () => {
    const src = "计算\n$$\n\\frac{L}{l}=13.86\\ \\text{条}\n$$\n再看 \\(a_i+b_i\\)\n\\[x^2\\]\n[表格](data.xlsx)";
    const el = render(src, new Map([["data.xlsx", "file/2"]]));
    expect(el.querySelectorAll(".katex-display")).toHaveLength(2);
    expect(el.querySelectorAll("math")).toHaveLength(3);
    expect(el.querySelector(".katex-display .katex-html")?.textContent).toContain("条");
    expect(el.querySelector("a")?.getAttribute("data-em-asset")).toBe("file/2");
  });

  it("leaves prices, escaped dollars, inline and fenced code intact", () => {
    const src = "价格 $9.99 到 $12，$5-$10；\\$x\\$。" + "\x60$x$\x60\n\n~~~tex\n$$x$$\n~~~";
    const el = render(src);
    expect(el.querySelector(".katex")).toBeNull();
    expect(el.textContent).toContain("价格 $9.99 到 $12，$5-$10；$x$。");
    expect(el.querySelector("pre code")?.textContent).toContain("$$x$$");
  });

  it("leaves unfinished or invalid source readable and renders when closed", () => {
    const partial = "$$\\frac{x_1}{2}";
    expect(render(partial).textContent).toContain(partial);
    expect(render(partial + "$").querySelector(".katex")).toBeNull();
    expect(render(partial + "$$").querySelector(".katex-display")).not.toBeNull();
    expect(render("$\\frac{a}$，$x$").textContent).toContain("$\\frac{a}$");
    expect(render("$\\frac{a}$，$x$").querySelectorAll("math")).toHaveLength(1);
  });

  it("does not enable external resources, trusted TeX, HTML injection or unbounded expansion", () => {
    const src = "$\\includegraphics{https://example.org/x}$ $\\href{https://example.org}{x}$ " +
      "$\\htmlId{injected}{x}$ $\\bad{<img src=x onerror=alert(1)>}$ $\\def\\a{\\a}\\a$";
    const el = render(src);
    expect(el.querySelector("img, a, #injected, [onerror], script")).toBeNull();
    expect(el.textContent).toContain(src);
  });
});

it("parses inline code without removing literal, fenced, or unfinished backticks in either chat renderer", async () => {
  const { renderMessageBody } = await import("./chat-markdown");
  const tick = String.fromCharCode(96);
  const source = [
    "Use " + tick + "read" + tick + " now.",
    "Literal: " + String.fromCharCode(92) + tick,
    tick.repeat(3) + "txt",
    tick + "fenced" + tick,
    tick.repeat(3),
    "Unfinished " + tick + "partial",
  ].join("\n\n");
  for (const render of [renderChatMarkdown, renderMessageBody]) {
    const el = document.createElement("div");
    el.innerHTML = render(source);
    expect(el.querySelector("code")?.textContent, el.innerHTML).toBe("read");
    expect(el.querySelector("pre code")?.textContent).toContain(tick + "fenced" + tick);
    expect(el.textContent).toContain("Literal: " + tick);
    expect(el.textContent).toContain("Unfinished " + tick + "partial");
  }
});

it("renders incoming text without importing private file actions, raw HTML or remote images", async () => {
  const {renderMessageBody} = await import("./chat-markdown");
  const el = document.createElement("div");
  el.innerHTML=renderMessageBody(String.raw`[报告](em-card:report.md) ![说明](https://example.org/pixel.png)
  <b data-em-file="private">标签</b> $\includegraphics{https://example.org/x}$ 与 $\frac{1}{2}$`);
  expect(el.querySelector("a, img, [data-em-file], b")).toBeNull();
  expect(el.querySelector("math mfrac")).not.toBeNull();
  expect(el.textContent).toContain("说明");
});
