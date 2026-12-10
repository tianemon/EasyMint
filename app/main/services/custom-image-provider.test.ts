import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { syncCustomImageProviders } from "./custom-image-provider";
import type { CustomImageEndpoint } from "../../shared/native-ai";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
  vi.unstubAllGlobals();
});

async function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-img-")); roots.push(root);
  fs.writeFileSync(path.join(root, "models.json"), JSON.stringify({ providers: {} }));
  fs.writeFileSync(path.join(root, "auth.json"), "{}");
  return ModelRuntime.create({ modelsPath: path.join(root, "models.json"), authPath: path.join(root, "auth.json"), allowModelNetwork: false });
}

const openai: CustomImageEndpoint = {
  id: "em-image-a1", name: "GPT Image", protocol: "openai",
  baseUrl: "https://api.example.com/v1", model: "gpt-image-2", apiKey: "sk-test",
};
const template: CustomImageEndpoint = {
  id: "em-image-b2", name: "Custom", protocol: "template",
  baseUrl: "https://gw.example.com/v1", model: "wanx", apiKey: "k-x",
  path: "text2image", body: '{"model":"{{model}}","prompt":"{{prompt}}"}',
  imagePath: "output.results[0].url", auth: "x-api-key",
};
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]).toString("base64");
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00]);

const generate = (runtime: ModelRuntime, endpoint: CustomImageEndpoint) => {
  const model = runtime.getModelOfType("image", endpoint.id, endpoint.model)!;
  return runtime.generateImages(model, { input: [{ type: "text", text: "一只猫" }] });
};

describe("自定义生图端点", () => {
  it("注册后进 image 目录并可选，删除后注销", async () => {
    const runtime = await setup();
    syncCustomImageProviders(runtime, [openai]);
    expect(runtime.getModelsOfType("image", openai.id).map(m => m.id)).toEqual(["gpt-image-2"]);
    expect((await runtime.getAvailableOfType("image")).map(m => `${m.provider}/${m.id}`)).toEqual(["em-image-a1/gpt-image-2"]);
    syncCustomImageProviders(runtime, []);
    expect(runtime.getModelsOfType("image", openai.id)).toEqual([]);
    expect(runtime.getRegisteredProviderIds()).not.toContain(openai.id);
  });

  it("没有 key 的端点不进可选列表", async () => {
    const runtime = await setup();
    syncCustomImageProviders(runtime, [{ ...openai, apiKey: "" }]);
    expect(runtime.getModelsOfType("image", openai.id)).toHaveLength(1);
    expect(await runtime.getAvailableOfType("image")).toEqual([]);
  });

  it("openai 协议按 /images/generations 发请求并回填 mime", async () => {
    const runtime = await setup();
    syncCustomImageProviders(runtime, [openai]);
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ data: [{ b64_json: PNG }] }), { headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await generate(runtime, openai);
    expect(result.stopReason).toBe("stop");
    expect(result.output).toEqual([{ type: "image", data: PNG, mimeType: "image/png" }]);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toBe("https://api.example.com/v1/images/generations");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer sk-test");
    expect(JSON.parse(init.body as string)).toEqual({ model: "gpt-image-2", prompt: "一只猫", n: 1, size: "1024x1024", response_format: "b64_json" });
  });

  it("template 协议替换模板、转义提示词并下载图片 URL", async () => {
    const runtime = await setup();
    syncCustomImageProviders(runtime, [template]);
    const fetchMock = vi.fn(async (input: unknown) => String(input).endsWith("text2image")
      ? new Response(JSON.stringify({ output: { results: [{ url: "https://cdn.example.com/a.jpg" }] } }), { headers: { "content-type": "application/json" } })
      : new Response(JPEG));
    vi.stubGlobal("fetch", fetchMock);
    const model = runtime.getModelOfType("image", template.id, template.model)!;
    const result = await runtime.generateImages(model, { input: [{ type: "text", text: 'a "quoted" cat' }] });
    expect(result.stopReason).toBe("stop");
    expect(result.output[0]).toEqual({ type: "image", data: JPEG.toString("base64"), mimeType: "image/jpeg" });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toBe("https://gw.example.com/v1/text2image");
    expect((init.headers as Record<string, string>)["x-api-key"]).toBe("k-x");
    expect(JSON.parse(init.body as string)).toEqual({ model: "wanx", prompt: 'a "quoted" cat' });
  });

  it("端点报错时给出错误信息而不是抛异常", async () => {
    const runtime = await setup();
    syncCustomImageProviders(runtime, [openai]);
    vi.stubGlobal("fetch", async () => new Response("quota exceeded", { status: 429 }));
    const result = await generate(runtime, openai);
    expect(result.stopReason).toBe("error");
    expect(result.errorMessage).toContain("429");
    expect(result.output).toEqual([]);
  });

  it("取不到图片时按路径报错", async () => {
    const runtime = await setup();
    syncCustomImageProviders(runtime, [openai]);
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ data: [] }), { headers: { "content-type": "application/json" } }));
    const result = await generate(runtime, openai);
    expect(result.stopReason).toBe("error");
    expect(result.errorMessage).toContain("data[0].b64_json");
  });
});
