import { afterEach, expect, it, vi } from "vitest";
import type { WebAccessProvider } from "../../shared/web-access";
import { searchProvider } from "./web-search-providers";

const query = "杭州西湖开放时间";
const fixtureKey = "fixture-web-key";
const url = "https://example.org/guide";
const publishedAt = "2026-11-30T09:00:00+08:00";

const contracts: {
  provider: WebAccessProvider;
  endpoint: string;
  requestBody: object;
  response: object;
  empty: object;
}[] = [
  {
    provider: "tavily",
    endpoint: "https://api.tavily.com/search",
    requestBody: { api_key: fixtureKey, query, max_results: 3, search_depth: "basic", include_raw_content: false, topic: "general" },
    response: { results: [{ title: "Guide", url, content: "Search evidence", published_date: publishedAt }] },
    empty: { results: [] },
  },
  {
    provider: "deepseek",
    endpoint: "https://api.deepseek.com/v1/tools/search",
    requestBody: { query, count: 3 },
    response: { results: [{ title: "Guide", url, summary: "Search evidence", date: publishedAt }] },
    empty: { results: [] },
  },
  {
    provider: "baidu",
    endpoint: "https://qianfan.baidubce.com/v2/ai_search/web_search",
    requestBody: {
      messages: [{ role: "user", content: query }],
      search_source: "baidu_search_v2", edition: "standard", resource_type_filter: [{ type: "web", top_k: 3 }],
    },
    response: { references: [{ title: "Guide", url, snippet: "Search evidence", date: publishedAt }] },
    empty: { references: [] },
  },
  {
    provider: "doubao",
    endpoint: "https://open.feedcoopapi.com/search_api/web_search",
    requestBody: { Query: query, SearchType: "web", Count: 3, Filter: { NeedContent: false, NeedUrl: true } },
    response: { Result: { WebResults: [{ Title: "Guide", Url: url, Summary: "Search evidence", PublishTime: publishedAt }] } },
    empty: { Result: { ResultCount: 0 } },
  },
];

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each(contracts)("uses the $provider search contract and normalizes results", async ({ provider, endpoint, requestBody, response }) => {
  const request = vi.fn<typeof fetch>(async () => Response.json(response));
  vi.stubGlobal("fetch", request);

  await expect(searchProvider(provider, fixtureKey, query, 3)).resolves.toEqual({
    provider, results: [{ title: "Guide", url, snippet: "Search evidence", publishedAt }],
  });
  expect(request).toHaveBeenCalledOnce();
  const [actualEndpoint, init] = request.mock.calls[0]!;
  expect(actualEndpoint).toBe(endpoint);
  expect(init).toMatchObject({ method: "POST", redirect: "error", signal: expect.any(AbortSignal) });
  const headers = new Headers(init?.headers);
  expect(headers.get("Authorization")).toBe(provider === "tavily" ? null : `Bearer ${fixtureKey}`);
  expect(JSON.parse(String(init?.body))).toEqual(requestBody);
});

it.each(contracts)("returns an empty list for a successful $provider search with no matches", async ({ provider, empty }) => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(empty)));
  await expect(searchProvider(provider, fixtureKey, query, 3)).resolves.toEqual({ provider, results: [] });
});

it("retains legacy snippets and omits unusable links", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ results: [
    { title: "Legacy", url, snippet: "Legacy evidence" },
    { title: "Invalid", url: "javascript:void(0)" },
    { title: "Credentialed", url: "https://user:password@example.org" },
  ] })));
  await expect(searchProvider("tavily", fixtureKey, query, 3)).resolves.toEqual({
    provider: "tavily", results: [{ title: "Legacy", url, snippet: "Legacy evidence" }],
  });
});

it("reports a missing key without a request", async () => {
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  await expect(searchProvider("baidu", "", query, 3)).resolves.toEqual({
    provider: "baidu", error: expect.stringMatching(/百度千帆.*API Key 未配置/u),
  });
  expect(request).not.toHaveBeenCalled();
});

it.each([
  { provider: "baidu", status: 429, body: { code: "QUOTA_USER_DAILY_FREE" }, reason: /百度千帆.*今日免费搜索额度已用尽.*切换搜索服务/u },
  { provider: "baidu", status: 429, body: { code: "BILLING_INSUFFICIENT_BALANCE" }, reason: /百度千帆.*余额/u },
  { provider: "baidu", status: 200, body: { code: "InvalidArgument" }, reason: /百度千帆.*参数/u },
  { provider: "doubao", status: 200, body: { ResponseMetadata: { Error: { Code: "10406" } } }, reason: /火山豆包.*免费搜索额度已用尽.*切换搜索服务/u },
  { provider: "doubao", status: 200, body: { ResponseMetadata: { Error: { CodeN: 10412 } } }, reason: /火山豆包.*搜索套餐额度不足.*切换搜索服务/u },
  { provider: "doubao", status: 429, body: { ResponseMetadata: { Error: { Code: "rate_limit_exceeded" } } }, reason: /火山豆包.*频繁/u },
  { provider: "deepseek", status: 401, body: {}, reason: /DeepSeek.*API Key 无效/u },
  { provider: "tavily", status: 432, body: {}, reason: /Tavily.*额度/u },
  { provider: "tavily", status: 504, body: {}, reason: /Tavily.*超时/u },
  { provider: "baidu", status: 200, body: { code: "UnexpectedCode" }, reason: /百度千帆.*检查 API Key，或切换搜索服务/u },
  { provider: "doubao", status: 429, body: { ResponseMetadata: { Error: { CodeN: 99999 } } }, reason: /火山豆包.*检查 API Key，或切换搜索服务/u },
  { provider: "doubao", status: 200, body: { Result: null }, reason: /火山豆包.*检查 API Key，或切换搜索服务/u },
  { provider: "tavily", status: 502, body: {}, reason: /Tavily.*HTTP 502.*检查 API Key，或切换搜索服务/u },
] satisfies { provider: WebAccessProvider; status: number; body: object; reason: RegExp }[])(
  "reports $provider HTTP $status without forwarding raw errors or retrying",
  async ({ provider, status, body, reason }) => {
    const request = vi.fn(async () => Response.json({ ...body, message: `Rejected key: ${fixtureKey}` }, { status }));
    vi.stubGlobal("fetch", request);
    const result = await searchProvider(provider, fixtureKey, query, 3);
    expect(result).toEqual({ provider, error: expect.stringMatching(reason) });
    expect(JSON.stringify(result)).not.toContain(fixtureKey);
    expect(request).toHaveBeenCalledOnce();
  },
);

it("returns configuration and switch guidance for transport failures without exposing credentials", async () => {
  const request = vi.fn(async () => { throw new Error(`Transport failure: ${fixtureKey}`); });
  vi.stubGlobal("fetch", request);
  const result = await searchProvider("doubao", fixtureKey, query, 3);
  expect(result).toMatchObject({ provider: "doubao", error: expect.stringMatching(/火山豆包.*检查 API Key，或切换搜索服务/u) });
  expect(JSON.stringify(result)).not.toContain(fixtureKey);
  expect(request).toHaveBeenCalledOnce();
});

it.each(["caller", "deadline"] as const)("aborts the in-flight request on %s cancellation", async origin => {
  const deadline = new AbortController();
  const caller = new AbortController();
  vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
  const request = vi.fn<typeof fetch>((_, options) => new Promise<Response>((_, reject) => {
    const signal = options?.signal;
    signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
  }));
  vi.stubGlobal("fetch", request);
  const result = searchProvider("baidu", fixtureKey, query, 3, caller.signal);
  if (origin === "caller") {
    caller.abort();
    await expect(result).rejects.toHaveProperty("name", "AbortError");
  } else {
    deadline.abort(new DOMException("Mock deadline", "TimeoutError"));
    await expect(result).resolves.toMatchObject({ provider: "baidu", error: expect.stringMatching(/百度千帆.*超时/u) });
  }
  expect(request).toHaveBeenCalledOnce();
});
