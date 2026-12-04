// @vitest-environment happy-dom
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { toolResultForUi } from "@shared/tool-presentation";
import { createWebTools } from "./builtin-mcp";
import { Store } from "./store";
import { registerWebAccessSettings } from "./web-access-ipc";
import { uiI18n } from "../../renderer/src/lib/i18n";
import { ChatBlockView } from "../../renderer/src/components/ChatBlocks";
import { ProvidersTab } from "../../renderer/src/components/settings/ProvidersTab";

const ipcHandlers = vi.hoisted(() => new Map<string, (event: unknown, input?: unknown) => unknown>());
vi.mock("electron", () => ({
  app: { isPackaged: false },
  ipcMain: { handle: (name: string, handler: (event: unknown, input?: unknown) => unknown) => ipcHandlers.set(name, handler) },
}));
vi.mock("./pi-sdk", () => ({ getDefineToolFn: async () => (tool: unknown) => tool }));

it("routes the settings controls through IPC to one search tool and displays the provider used", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "em-web-ui-"));
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubEnv("EASYMINT_HOME", dir);
  const oldApi = window.electronAPI;
  const request = vi.fn<typeof fetch>(async endpoint => {
    if (endpoint === "https://qianfan.baidubce.com/v2/ai_search/web_search") return Response.json({ references: [] });
    if (endpoint === "https://open.feedcoopapi.com/search_api/web_search") return Response.json({ Result: { WebResults: [] } });
    if (endpoint === "https://api.tavily.com/extract") return Response.json({ results: [{ raw_content: "Tavily fixture page" }] });
    if (endpoint === "https://open.feedcoopapi.com/search_api/fetch") return Response.json({
      Result: { Data: { StatusCode: 200, Title: "Guide", ContentText: "Doubao fixture page" } },
    });
    throw new Error("Unexpected fixture request");
  });
  vi.stubGlobal("fetch", request);
  try {
    const store = new Store(dir);
    for (const provider of ["baidu", "doubao", "tavily"] as const) {
      store.updateWebAccessSettings({ action: "saveKey", provider, key: `${provider}-fixture` });
    }
    const entry = "file:///test/index.html";
    const frame = { url: `${entry}#/settings` };
    const desktop = { sender: { mainFrame: frame }, senderFrame: frame };
    registerWebAccessSettings(store, entry, vi.fn());
    Object.assign(window, { electronAPI: { settings: { webAccess: {
      get: async () => ipcHandlers.get("settings:web-access")!(desktop),
      update: async (change: unknown) => ipcHandlers.get("settings:web-access-update")!(desktop, change),
    } } } });
    await uiI18n.changeLanguage("zh-CN");
    await act(async () => root.render(createElement(ProvidersTab)));

    const tools = await createWebTools();
    expect(tools.map(tool => tool.name).sort()).toEqual(["web_fetch", "web_search"]);
    const search = tools.find(tool => tool.name === "web_search")!;
    const fetchPage = tools.find(tool => tool.name === "web_fetch")!;
    const context = {} as Parameters<typeof search.execute>[4];
    for (const provider of ["baidu", "doubao"] as const) {
      const radio = host.querySelector<HTMLInputElement>(`input[type="radio"][value="${provider}"]`)!;
      await act(async () => radio.click());
      expect(radio.checked).toBe(true);
      expect(store.getWebAccessSettings()).toMatchObject({ provider, fetchProvider: "tavily" });
      const result = await search.execute("fixture-search", { query: "杭州西湖开放时间" }, undefined, undefined, context);
      const block = result.content[0];
      expect(block?.type).toBe("text");
      const resultText = block?.type === "text" ? block.text : "";
      expect(JSON.parse(resultText)).toEqual({ provider, results: [] });
      const uiResult = toolResultForUi(resultText, result.details, result.isError);
      const resultHost = document.createElement("div");
      const resultRoot = createRoot(resultHost);
      try {
        await act(async () => resultRoot.render(createElement(ChatBlockView, {
          block: { kind: "tool-group", items: [{ name: "web_search", input: { query: "西湖" }, result: uiResult.content, presentation: uiResult.presentation }] },
        })));
        expect(resultHost.textContent).toContain(provider === "baidu" ? "百度千帆" : "火山豆包");
      } finally {
        await act(async () => resultRoot.unmount());
      }
    }
    const page = await fetchPage.execute("fixture-fetch", { url: "https://example.org" }, undefined, undefined, context);
    expect(page.content[0]).toMatchObject({ text: expect.stringContaining("Tavily fixture page") });

    const doubaoFetch = host.querySelector<HTMLInputElement>('input[name$="-fetch"][value="doubao"]')!;
    await act(async () => doubaoFetch.click());
    expect(doubaoFetch.checked).toBe(true);
    expect(host.textContent).toContain("抓取复用上方的豆包按量后付费 API Key。");
    const baiduSearch = host.querySelector<HTMLInputElement>('input[name$="-search"][value="baidu"]')!;
    await act(async () => baiduSearch.click());
    expect(store.getWebAccessSettings()).toMatchObject({ provider: "baidu", fetchProvider: "doubao" });
    const doubaoPage = await fetchPage.execute("fixture-doubao-fetch", { url: "https://example.org/guide" }, undefined, undefined, context);
    expect(doubaoPage.content[0]).toMatchObject({ text: "[Web Fetch: https://example.org/guide]\nGuide\nDoubao fixture page" });
    expect(request).toHaveBeenLastCalledWith("https://open.feedcoopapi.com/search_api/fetch", expect.objectContaining({
      method: "POST", redirect: "error",
      headers: { Authorization: "Bearer doubao-fixture", "Content-Type": "application/json" },
      body: JSON.stringify({ Url: "https://example.org/guide" }),
    }));
    expect(request.mock.calls.map(([endpoint]) => endpoint)).toEqual([
      "https://qianfan.baidubce.com/v2/ai_search/web_search", "https://open.feedcoopapi.com/search_api/web_search", "https://api.tavily.com/extract",
      "https://open.feedcoopapi.com/search_api/fetch",
    ]);
  } finally {
    await act(async () => root.unmount());
    ipcHandlers.clear();
    host.remove();
    Object.assign(window, { electronAPI: oldApi });
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  }
});
