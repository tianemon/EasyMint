import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MessageUsage } from "./ChatBubbleActions";

describe("assistant bubble token rate", () => {
  const usage = { inputTokens: 30, outputTokens: 42, cacheReadTokens: 20 };
  it("appends approximate throughput inside the existing muted usage line", () => {
    const html = renderToStaticMarkup(createElement(MessageUsage, { usage: { ...usage, outputTokensPerSecond: 41.8 } }));
    expect(html).toContain("text-text-muted");
    expect(html).toContain("≈42 tok/s");
    expect(html.match(/class="msg-output-meta/g)).toHaveLength(1);
    expect(html.indexOf("≈42 tok/s")).toBeGreaterThan(html.indexOf("40.00%"));
  });
  it.each([undefined, NaN, Infinity, 0, -2])("does not show unmeasured speed (%s)", outputTokensPerSecond => {
    const html = renderToStaticMarkup(createElement(MessageUsage, { usage: { ...usage, outputTokensPerSecond } }));
    expect(html).toContain("40.00%");
    expect(html).not.toContain("tok/s");
  });
});
