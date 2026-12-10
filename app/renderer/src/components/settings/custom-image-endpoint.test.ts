import { describe, expect, it } from "vitest";
import type { CustomImageEndpoint } from "@shared/native-ai";
import { imageAfterEndpointChange } from "./custom-image-endpoint";

const endpoint = (id: string, model: string): CustomImageEndpoint => ({
  id, name: model, protocol: "openai", baseUrl: "https://api.example.com/v1", model, apiKey: "sk-test",
});
const ref = (provider: string, model: string) => JSON.stringify({ provider, model });

const a = endpoint("em-image-a1", "gpt-image-2");
const b = endpoint("em-image-b2", "wanx-v1");
const builtin = ref("openrouter", "google/gemini-3.1-flash-image");

describe("端点改动后 imageModel 该怎么变", () => {
  it("已选内置模型时新增端点，不动选中项", () => {
    expect(imageAfterEndpointChange(builtin, [], a)).toBe(builtin);
  });

  it("未选时新增端点，顺手选上它", () => {
    expect(imageAfterEndpointChange("", [], a)).toBe(ref(a.id, a.model));
  });

  it("新增端点不会影响已选的另一个端点", () => {
    expect(imageAfterEndpointChange(ref(b.id, b.model), [b], a)).toBe(ref(b.id, b.model));
  });

  it("编辑当前选中的端点，跟随新的模型名", () => {
    const renamed = endpoint(a.id, "gpt-image-2.6");
    expect(imageAfterEndpointChange(ref(a.id, a.model), [a, b], renamed)).toBe(ref(a.id, renamed.model));
  });

  it("编辑未选中的端点，不动选中项", () => {
    const renamed = endpoint(a.id, "gpt-image-2.6");
    expect(imageAfterEndpointChange(builtin, [a, b], renamed)).toBe(builtin);
    expect(imageAfterEndpointChange(ref(b.id, b.model), [a, b], renamed)).toBe(ref(b.id, b.model));
  });

  it("删除当前选中的端点，清空", () => {
    expect(imageAfterEndpointChange(ref(a.id, a.model), [a, b], a, true)).toBe("");
  });

  it("删除端点不会清掉内置模型或另一个端点的选中项", () => {
    expect(imageAfterEndpointChange(builtin, [a, b], a, true)).toBe(builtin);
    expect(imageAfterEndpointChange(ref(b.id, b.model), [a, b], a, true)).toBe(ref(b.id, b.model));
  });

  it("未选时删除端点，保持未选", () => {
    expect(imageAfterEndpointChange("", [a], a, true)).toBe("");
  });
});
