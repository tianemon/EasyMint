import { expect, it } from "vitest";
import { renderArchitecture } from "./chat-diagram-renderer";
it("renders the Chinese architecture with a readable text equivalent and offline SVG", () => {
  const graph = renderArchitecture(
    "flowchart TD\n A[一份资产] -->|按会话查| B[会话产出]\n A -->|按项目查| C[项目产出]",
  );
  expect(graph.svg).toContain("<svg");
  expect(graph.svg).toContain("项目产出");
  expect(graph.svg).not.toContain("@import");
  expect(graph.summary).toBe("一份资产 — 按会话查 → 会话产出\n一份资产 — 按项目查 → 项目产出");
});
it("rejects dangling connections and incomplete groups before a revision can commit", () => {
  expect(() => renderArchitecture("flowchart TD\nA[新版本] -->")).toThrow("Incomplete");
  expect(() => renderArchitecture("flowchart TD\nsubgraph modules\nA-->B")).toThrow("subgraph");
  expect(() => renderArchitecture("flowchart TD\nA[未完成 --> B")).toThrow();
});
it("renders rounded blue flowchart nodes with curved connectors and open arrows", () => {
  const { svg } = renderArchitecture(
    "flowchart TD\n A[对话] -->|继续| B[处理]\n A -.-> C{判断}\n B --> D((完成))",
  );
  expect(svg).toContain("--surface:#eef5fb");
  expect(svg).toContain("--surface:#00284d!important");
  expect(svg).toContain("--fg:#99cfff!important");
  expect(svg).toContain("--line:#8d8988!important");
  expect(svg).toMatch(/data-id="A"[^>]*data-shape="rectangle">\s*<rect[^>]*rx="10" ry="10"/);
  expect(svg).toMatch(/data-id="C"[^>]*data-shape="diamond">\s*<polygon/);
  expect(svg).toMatch(/data-id="D"[^>]*data-shape="circle">\s*<circle/);
  expect(svg).toMatch(/<path class="edge"[^>]*data-label="继续"[^>]* d="[^"]* Q /);
  expect(svg).toMatch(/<path class="edge"[^>]*data-style="dotted"[^>]*stroke-dasharray="4 4"/);
  expect(svg).toMatch(/<marker id="arrowhead"[^>]*>\s*<polyline[^>]*fill="none"/);
  expect(svg).toMatch(/<g class="edge-label"[^>]*>\s*<rect[^>]*rx="15" ry="15"/);
});
it("keeps the direction of arrows at both ends of a connection", () => {
  const { svg } = renderArchitecture("flowchart LR\n A[左] <--> B[右]");
  expect(svg).toContain('marker-start="url(#arrowhead-start)"');
  expect(svg).toContain('marker-end="url(#arrowhead)"');
  expect(svg).toMatch(/<marker id="arrowhead-start"[^>]*refX="8"[^>]*orient="auto-start-reverse"[^>]*>\s*<polyline points="0 0, 8 2.5, 0 5"/);
});
