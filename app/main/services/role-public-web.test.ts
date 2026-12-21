import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isToolEnabled, webFetch, webSearch } from "./api-clients";
import { Store } from "./store";
vi.mock("electron",()=>({app:{isPackaged:false}}));

it("materials fetching requires the configured provider and never falls back to a machine-local request", async()=>{
  const dir=mkdtempSync(path.join(tmpdir(),"em-role-web-"));
  const request=vi.fn(async()=>new Response(JSON.stringify({results:[]}),{status:200}));
  vi.stubEnv("EASYMINT_HOME",dir);
  vi.stubGlobal("fetch",request);
  try{
    const url="https://example.org/guide";
    await expect(webFetch({url},undefined,true)).rejects.toThrow("未配置");
    expect(request).not.toHaveBeenCalled();
    writeFileSync(path.join(dir,"em-settings.json"),JSON.stringify({capabilities:{web:{apiKey:"local-fixture"}}}));
    await expect(webFetch({url:"http://localhost/fixture"},undefined,true)).rejects.toThrow("公开");
    expect(request).not.toHaveBeenCalled();
    await expect(webFetch({url},undefined,true)).rejects.toThrow("未取得");
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith("https://api.tavily.com/extract",expect.objectContaining({redirect:"error"}));
  }finally{vi.unstubAllEnvs();vi.unstubAllGlobals();rmSync(dir,{recursive:true,force:true});}
});

it.each(["tavily", "deepseek"] as const)("retains legacy %s search and extraction on upgrade and changes each independently", async legacyProvider => {
  const dir = mkdtempSync(path.join(tmpdir(), "em-web-provider-"));
  const url = "https://example.org/guide";
  const request = vi.fn<typeof fetch>(async input => {
    switch (input) {
      case "https://api.tavily.com/extract": return Response.json({ results: [{ raw_content: "Tavily page" }] });
      case "https://api.deepseek.com/v1/tools/fetch": return Response.json({ title: "Guide", content: "DeepSeek page" });
      default: throw new Error("Unexpected web request");
    }
  });
  vi.stubEnv("EASYMINT_HOME", dir);
  vi.stubGlobal("fetch", request);
  try {
    writeFileSync(path.join(dir, "em-settings.json"), JSON.stringify({
      capabilities: { web: { provider: legacyProvider, apiKey: "tavily-fixture", deepseekApiKey: "deepseek-fixture" } },
      env: { LOCAL_MCP_TOKEN: "local-fixture" },
    }));
    const store = new Store(dir);
    store.saveVoiceInputKey("voice-fixture");
    expect(store.getWebAccessSettings()).toEqual({
      provider: legacyProvider, fetchProvider: legacyProvider,
      keys: { tavily: "tavily-fixture", deepseek: "deepseek-fixture", baidu: "", doubao: "" },
    });

    store.updateWebAccessSettings({ action: "saveKey", provider: "baidu", key: "baidu-fixture" });
    store.updateWebAccessSettings({ action: "saveKey", provider: "doubao", key: "doubao-fixture" });
    expect(store.updateWebAccessSettings({ action: "select", provider: "baidu" }).availabilityChanged).toBe(false);
    store.updateWebAccessSettings({ action: "select", provider: "doubao" });
    store.saveSettings({ ...store.getSettings(), contextThreshold: 80 });
    const reopened = new Store(dir);
    expect(reopened.getWebAccessSettings()).toEqual({
      provider: "doubao", fetchProvider: legacyProvider,
      keys: { tavily: "tavily-fixture", deepseek: "deepseek-fixture", baidu: "baidu-fixture", doubao: "doubao-fixture" },
    });
    expect(reopened.getSettings().apiKeys).toEqual({ TAVILY_API_KEY: "tavily-fixture", LOCAL_MCP_TOKEN: "local-fixture" });
    expect(reopened.getVoiceInputKey()).toBe("voice-fixture");
    const legacyPage = legacyProvider === "tavily" ? "Tavily page" : "Guide\nDeepSeek page";
    expect(await webFetch({ url })).toContain(legacyPage);
    const otherProvider = legacyProvider === "tavily" ? "deepseek" : "tavily";
    store.updateWebAccessSettings({ action: "selectFetch", provider: otherProvider });
    expect(await webFetch({ url })).toContain(otherProvider === "tavily" ? "Tavily page" : "Guide\nDeepSeek page");
    expect(request).toHaveBeenCalledWith("https://api.tavily.com/extract", expect.objectContaining({
      headers: expect.objectContaining({ Authorization: "Bearer tavily-fixture" }),
      body: JSON.stringify({ urls: [url], extract_depth: "basic", format: "markdown" }),
    }));
    expect(request).toHaveBeenCalledWith("https://api.deepseek.com/v1/tools/fetch", expect.objectContaining({
      headers: expect.objectContaining({ Authorization: "Bearer deepseek-fixture" }), body: JSON.stringify({ url }),
    }));

    expect(store.updateWebAccessSettings({ action: "selectFetch", provider: "off" }).availabilityChanged).toBe(true);
    expect(isToolEnabled("webSearch")).toBe(true);
    expect(isToolEnabled("webFetch")).toBe(false);
    expect(store.getWebAccessSettings().provider).toBe("doubao");
    await expect(webFetch({ url })).rejects.toThrow("已关闭");
    expect(request).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("keeps DeepSeek failures on the selected service and blocks local sources for public research", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "em-deepseek-web-"));
  const request = vi.fn(async () => new Response(null, { status: 401 }));
  vi.stubEnv("EASYMINT_HOME", dir);
  vi.stubGlobal("fetch", request);
  try {
    writeFileSync(path.join(dir, "em-settings.json"), JSON.stringify({
      capabilities: { web: { provider: "deepseek", apiKey: "inactive-tavily", deepseekApiKey: "active-deepseek" } },
    }));
    await expect(webFetch({ url: "http://localhost/private" }, undefined, true)).rejects.toThrow("公开");
    expect(await webSearch({ query: "界".repeat(129) })).toMatchObject({ provider: "deepseek", error: expect.stringContaining("最多 128 个字符") });
    expect(request).not.toHaveBeenCalled();
    await expect(webFetch({ url: "https://example.org/guide" })).rejects.toThrow("DeepSeek API Key 无效");
    expect(request).toHaveBeenCalledExactlyOnceWith("https://api.deepseek.com/v1/tools/fetch", expect.anything());
  } finally {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("Doubao page extraction", () => {
  const url = "https://example.org/guide";
  const key = "doubao-fixture";
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "em-doubao-fetch-"));
    vi.stubEnv("EASYMINT_HOME", dir);
    writeFileSync(path.join(dir, "em-settings.json"), JSON.stringify({
      capabilities: { web: { provider: "tavily", fetchProvider: "doubao", apiKey: "tavily-fixture", doubaoApiKey: key } },
    }));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  it.each([
    { body: { ResponseMetadata: { Error: { CodeN: 10409, Message: key } }, Result: null }, reason: /火山豆包.*按量后付费 API Key/u },
    { body: { ResponseMetadata: { Error: { Code: "10406" } }, Result: null }, reason: /火山豆包.*额度已用尽/u },
    { body: { Result: { Data: { StatusCode: 404, ContentText: "Not found" } } }, reason: /火山豆包访问目标网页失败.*HTTP 404/u },
    { body: { Result: { Data: { StatusCode: 200, ContentText: null } } }, reason: /火山豆包.*未取得网页正文/u },
  ])("reports the provider or target page failure without a second request ($reason)", async ({ body, reason }) => {
    const request = vi.fn(async () => Response.json(body));
    vi.stubGlobal("fetch", request);
    const result = webFetch({ url });
    await expect(result).rejects.toThrow(reason);
    await expect(result).rejects.not.toThrow(key);
    expect(request).toHaveBeenCalledExactlyOnceWith("https://open.feedcoopapi.com/search_api/fetch", expect.anything());
  });

  it("requires a Doubao key and preserves the public-source URL checks", async () => {
    const request = vi.fn();
    vi.stubGlobal("fetch", request);
    await expect(webFetch({ url: "http://localhost/guide" }, undefined, true)).rejects.toThrow("仅抓取公开网页");
    await expect(webFetch({ url: "file:///guide" })).rejects.toThrow("HTTP 或 HTTPS");
    new Store(dir).updateWebAccessSettings({ action: "saveKey", provider: "doubao", key: "" });
    expect(isToolEnabled("webSearch")).toBe(true);
    expect(isToolEnabled("webFetch")).toBe(false);
    await expect(webFetch({ url })).rejects.toThrow("火山豆包 网页抓取服务未配置");
    expect(request).not.toHaveBeenCalled();
  });

  it.each(["caller", "deadline"] as const)("ends an in-flight request on %s cancellation", async origin => {
    const caller = new AbortController();
    const deadline = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
    const request = vi.fn<typeof fetch>((_, init) => new Promise<Response>((_, reject) => {
      const signal = init?.signal;
      signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
    }));
    vi.stubGlobal("fetch", request);
    const result = webFetch({ url }, caller.signal, true);
    if (origin === "caller") {
      caller.abort();
      await expect(result).rejects.toHaveProperty("name", "AbortError");
    } else {
      deadline.abort();
      await expect(result).rejects.toThrow("火山豆包网页抓取请求超时");
    }
    expect(request).toHaveBeenCalledTimes(1);
  });
});

it("can retrieve the tail beyond the old web fetch cutoff and refuses mixing changed pages", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "em-web-pages-"));
  const url = "https://example.org/guide";
  const raw = "首".repeat(53_000) + "END";
  let content = raw;
  vi.stubEnv("EASYMINT_HOME", dir);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ results: [{raw_content:content}] })));
  try {
    writeFileSync(path.join(dir,"em-settings.json"), JSON.stringify({capabilities:{web:{apiKey:"fixture"}}}));
    const texts: string[] = [];
    let offset: number | undefined;
    let revision: string | undefined;
    do {
      const page: string = await webFetch({url,offset,revision},undefined,true);
      const marker = /\n\n\[还有正文：使用 offset=(\d+)、revision=(\w+) 继续。\]$/.exec(page);
      texts.push(page.slice(page.indexOf("\n") + 1, marker?.index ?? page.length));
      offset = marker ? Number(marker[1]) : undefined;
      revision = marker?.[2];
    } while (offset !== undefined);
    expect(texts.join("")).toBe(raw);
    const page = await webFetch({url},undefined,true);
    const match = /offset=(\d+)、revision=(\w+)/.exec(page)!;
    content += "changed";
    await expect(webFetch({url,offset:Number(match[1]),revision:match[2]},undefined,true)).rejects.toThrow("已经变化");
  } finally { vi.unstubAllEnvs(); vi.unstubAllGlobals(); rmSync(dir, { recursive: true, force: true }); }
});
