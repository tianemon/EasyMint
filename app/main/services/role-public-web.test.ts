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

it("returns search evidence with its source for both native and legacy snippet fields", async () => {
  const dir = mkdtempSync(path.join(tmpdir(),"em-search-evidence-"));
  vi.stubEnv("EASYMINT_HOME",dir);
  vi.stubGlobal("fetch",vi.fn(async () => Response.json({results:[
    {title:"Current",url:"https://example.org/current",content:"Current evidence"},
    {title:"Legacy",url:"https://example.org/old",snippet:"Legacy evidence"},
  ]})));
  try {
    writeFileSync(path.join(dir,"em-settings.json"),JSON.stringify({capabilities:{web:{apiKey:"fixture"}}}));
    const result = await webSearch({query:"fixture"},undefined,true);
    expect(result).toMatch(/current\s+Current evidence/u);
    expect(result).toMatch(/old\s+Legacy evidence/u);
  } finally { vi.unstubAllEnvs(); vi.unstubAllGlobals(); rmSync(dir,{recursive:true,force:true}); }
});

it("preserves both keys and routes search and fetch to the selected service after each switch", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "em-web-provider-"));
  const query = "DeepSeek site:example.org";
  const url = "https://example.org/guide";
  const request = vi.fn<typeof fetch>(async input => {
    switch (input) {
      case "https://api.tavily.com/search": return Response.json({ results: [{ title: "Tavily", url, content: "Tavily evidence" }] });
      case "https://api.tavily.com/extract": return Response.json({ results: [{ raw_content: "Tavily page" }] });
      case "https://api.deepseek.com/v1/tools/search": return Response.json({ results: [{ title: "DeepSeek", url, summary: "DeepSeek evidence" }] });
      case "https://api.deepseek.com/v1/tools/fetch": return Response.json({ title: "Guide", content: "DeepSeek page" });
      default: throw new Error("Unexpected web request");
    }
  });
  vi.stubEnv("EASYMINT_HOME", dir);
  vi.stubGlobal("fetch", request);
  try {
    const store = new Store(dir);
    store.saveSettings({ ...store.getSettings(), apiKeys: { TAVILY_API_KEY: "tavily-fixture", LOCAL_MCP_TOKEN: "local-fixture" } });
    store.saveVoiceInputKey("voice-fixture");
    store.updateWebAccessSettings({ action: "saveKey", provider: "deepseek", key: "deepseek-fixture" });
    expect(store.getWebAccessSettings().provider).toBe("tavily");
    expect(await webSearch({ query, max_results: 3 })).toContain("Tavily evidence");
    expect(await webFetch({ url })).toContain("Tavily page");

    expect(store.updateWebAccessSettings({ action: "select", provider: "deepseek" }).availabilityChanged).toBe(false);
    store.saveSettings({ ...store.getSettings(), contextThreshold: 80 });
    const reopened = new Store(dir);
    expect(reopened.getWebAccessSettings()).toEqual({
      provider: "deepseek",
      keys: { tavily: "tavily-fixture", deepseek: "deepseek-fixture" },
    });
    expect(reopened.getSettings().apiKeys).toEqual({ TAVILY_API_KEY: "tavily-fixture", LOCAL_MCP_TOKEN: "local-fixture" });
    expect(reopened.getVoiceInputKey()).toBe("voice-fixture");
    expect(await webSearch({ query, max_results: 3 })).toContain("DeepSeek evidence");
    expect(await webFetch({ url })).toContain("Guide\nDeepSeek page");
    expect(request.mock.calls.map(([endpoint]) => endpoint)).toEqual([
      "https://api.tavily.com/search", "https://api.tavily.com/extract",
      "https://api.deepseek.com/v1/tools/search", "https://api.deepseek.com/v1/tools/fetch",
    ]);
    expect(JSON.parse(String(request.mock.calls[0]?.[1]?.body))).toMatchObject({ api_key: "tavily-fixture", query, max_results: 3 });
    expect(JSON.parse(String(request.mock.calls[1]?.[1]?.body))).toMatchObject({ api_key: "tavily-fixture", urls: [url] });
    expect(request.mock.calls[2]?.[1]).toMatchObject({ headers: { Authorization: "Bearer deepseek-fixture" }, redirect: "error" });
    expect(JSON.parse(String(request.mock.calls[2]?.[1]?.body))).toEqual({ query, count: 3 });
    expect(request.mock.calls[3]?.[1]).toMatchObject({ headers: { Authorization: "Bearer deepseek-fixture" }, body: JSON.stringify({ url }) });

    expect(store.updateWebAccessSettings({ action: "saveKey", provider: "deepseek", key: "" }).availabilityChanged).toBe(true);
    expect(isToolEnabled("webSearch")).toBe(false);
    expect(isToolEnabled("webFetch")).toBe(false);
    await expect(webSearch({ query }, undefined, true)).rejects.toThrow("未配置");
    await expect(webFetch({ url })).rejects.toThrow("未配置");
    expect(request).toHaveBeenCalledTimes(4);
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
    expect(await webSearch({ query: "界".repeat(129) })).toContain("最多 128 个字符");
    expect(request).not.toHaveBeenCalled();
    await expect(webFetch({ url: "https://example.org/guide" })).rejects.toThrow("DeepSeek API Key 无效");
    expect(request).toHaveBeenCalledExactlyOnceWith("https://api.deepseek.com/v1/tools/fetch", expect.anything());
  } finally {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    rmSync(dir, { recursive: true, force: true });
  }
});
