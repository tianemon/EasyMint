// @vitest-environment happy-dom
import { describe, it, expect } from "vitest";
import { messageFileCards, renderChatMarkdown } from "./chat-markdown";
import { getMsgCopyText } from "../components/chat-utils";
import { assetGlyph } from "./asset-glyph";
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
    expect(el.querySelector("a")?.getAttribute("title")).toBe(file);
    expect(el.querySelector("svg path")?.getAttribute("d")).toBe(assetGlyph(file));
    expect(assetGlyph(file)).not.toBe(assetGlyph("report.txt"));

    el.innerHTML = renderChatMarkdown(source, new Map([[file, target]]));
    expect(el.querySelector("a")?.getAttribute("data-em-asset")).toBe(target);
    expect(el.querySelector("a")?.getAttribute("title")).toBe(file);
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
