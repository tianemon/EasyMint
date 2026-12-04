import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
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
      body: JSON.stringify({ api_key: "tavily-fixture", urls: [url], extract_depth: "basic", format: "markdown" }),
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
