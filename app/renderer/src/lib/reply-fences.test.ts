import { describe, expect, it } from "vitest";
import { replyParts, openingFence, closesFence, visualMarker } from "../../../shared/reply-parts";
const ticks = String.fromCharCode(96).repeat(3);
describe("reply presentation fences", () => {
  it("recognizes one completed architecture block between two prose paragraphs", () => {
    const diagram = "flowchart TD\n A[用户] --> B[项目]";
    expect(replyParts(["说明", "", ticks + "mermaid", diagram, ticks, "", "结论"].join("\n"))).toEqual([
      { type: "html", content: "说明\n\n" },
      { type: "code", lang: "mermaid", content: diagram, closed: true },
      { type: "html", content: "\n\n结论" },
    ]);
    expect(replyParts("~~~mermaid\r\n" + diagram + "\r\n~~~")[0]).toMatchObject({
      closed: true,
      lang: "mermaid",
    });
  });
  it("hides a partially streamed page reference but preserves literal examples", () => {
    for (const partial of [visualMarker.slice(0, 2), visualMarker + '{"path":"draft']) {
      expect(replyParts("说明\n" + partial, undefined, true).at(-1)?.type).toBe("pending");
      expect(replyParts(ticks + "text\n" + partial, undefined, true)[0]?.type).toBe("code");
      expect(replyParts("> " + partial, undefined, true)[0]?.type).toBe("html");
    }
  });
  it("keeps unfinished blocks, quoted examples, nested fences and HTML source inert", () => {
    const src = "flowchart TD\n A-->B";
    expect(replyParts(ticks + "mermaid\n" + src)[0]).toMatchObject({ closed: false });
    expect(replyParts([ticks + "html", "<button>打开</button>", ticks].join("\n"))[0]).toMatchObject({
      lang: "html",
      closed: true,
    });
    expect(
      replyParts([ticks + "`markdown", ticks + "mermaid", src, ticks, ticks + "`"].join("\n")),
    ).toHaveLength(1);
    expect(
      replyParts(["> " + ticks + "mermaid", "> " + src, "> " + ticks].join("\n")).every(
        (p) => p.type === "html",
      ),
    ).toBe(true);
    expect(openingFence(ticks + "js`")).toBeUndefined();
    expect(closesFence(ticks, ticks + "`")).toBe(false);
    expect(closesFence("~~~", ticks)).toBe(false);
  });
});
