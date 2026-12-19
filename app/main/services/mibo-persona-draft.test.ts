import { expect, it } from "vitest";
import { refinementPrompt } from "./mibo-persona-draft";

it("polishes only the written field without asking the model to discard qualifiers", () => {
  const original = "熟悉前话少一点，但遇到严重问题立刻说。我没问建议时先听完。";
  const request = refinementPrompt({
    mode: "refine", field: "speech", text: original, traits: [], limit: 180, locale: "zh-CN",
  });
  expect(JSON.parse(request.text)).toEqual({ 原文: original });
  expect(request.systemPrompt).toContain("保留原文每一条不同的意思");
  expect(request.systemPrompt).toContain("程度、否定、例外、适用情境和语气");
  expect(request.systemPrompt).toContain("清楚完整比更短重要");
  expect(request.systemPrompt).not.toContain("原文已充分时适当精炼");
});

it("keeps cross-mode conversion explicit rather than a normal refinement side effect", () => {
  const request = refinementPrompt({
    mode: "refine", convert: true, field: "relation", text: "有不同意见时直说。", traits: [], limit: 120, locale: "zh-CN",
  });
  expect(request.systemPrompt).toContain("从整体个性中仅提取与本项相关的倾向");
  expect(JSON.parse(request.text)).toEqual({ 原文: "有不同意见时直说。" });
});
