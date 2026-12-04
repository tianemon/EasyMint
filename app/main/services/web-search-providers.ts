import { WEB_ACCESS_PROVIDER_NAMES, type WebAccessProvider } from "../../shared/web-access";

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
  publishedAt?: string;
}

export type WebSearchOutcome =
  | { provider: WebAccessProvider; results: WebSearchResult[] }
  | { provider: WebAccessProvider; error: string };

interface SearchRequest {
  query: string;
  maxResults: number;
  key: string;
  signal: AbortSignal;
}

interface SearchHit {
  title?: string;
  url?: string;
  content?: string;
  summary?: string;
  snippet?: string;
  date?: string;
  published_date?: string;
}

// Only locally defined messages from this class may be returned to the Agent.
class SearchRequestError extends Error {}

const INVALID_KEY = "API Key 无效或没有搜索权限，请在联网能力设置中检查。";
const SWITCH_SEARCH_PROVIDER = "可在联网能力设置中切换搜索服务。";
const CHECK_KEY_OR_SWITCH = "请在联网能力设置中检查 API Key，或切换搜索服务。";
const UNREADABLE_RESPONSE = `搜索服务返回了无法识别的结果。${CHECK_KEY_OR_SWITCH}`;
const UNKNOWN_PROVIDER_ERROR = `搜索服务返回错误。${CHECK_KEY_OR_SWITCH}`;
const QUOTA_EXHAUSTED = `搜索额度已用尽。${SWITCH_SEARCH_PROVIDER}`;
const FREE_QUOTA_EXHAUSTED = `免费搜索额度已用尽。${SWITCH_SEARCH_PROVIDER}`;
const INSUFFICIENT_BALANCE = "账号余额不足。";
const RATE_LIMITED = "请求过于频繁，请稍后重试。";
const TIMEOUT = "搜索请求超时，请稍后重试。";

function httpError(status: number): string {
  if (status === 401 || status === 403) return INVALID_KEY;
  if (status === 402) return INSUFFICIENT_BALANCE;
  if (status === 429) return RATE_LIMITED;
  if (status === 432) return QUOTA_EXHAUSTED; // Tavily plan usage limit
  if (status === 408 || status === 504) return TIMEOUT;
  return `搜索请求失败（HTTP ${status}）。${CHECK_KEY_OR_SWITCH}`;
}

async function postSearch<T extends object>(
  url: string,
  options: { body: object; signal: AbortSignal; bearerKey?: string; errorFrom?: (data: T) => string | undefined },
): Promise<T> {
  const response = await fetch(url, {
    method: "POST",
    redirect: "error",
    headers: {
      "Content-Type": "application/json",
      ...(options.bearerKey && { Authorization: `Bearer ${options.bearerKey}` }),
    },
    body: JSON.stringify(options.body),
    signal: options.signal,
  });
  const data = await response.json().catch(() => undefined) as T | undefined;
  options.signal.throwIfAborted();
  const providerError = data && options.errorFrom?.(data);
  if (providerError) throw new SearchRequestError(providerError);
  if (!response.ok) throw new SearchRequestError(httpError(response.status));
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new SearchRequestError(UNREADABLE_RESPONSE);
  return data;
}

function normalizeResult(hit: WebSearchResult): WebSearchResult | undefined {
  const url = typeof hit.url === "string" ? URL.parse(hit.url) : null;
  if (!url || (url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) return undefined;
  return {
    title: typeof hit.title === "string" ? hit.title.trim() : "",
    url: hit.url,
    snippet: typeof hit.snippet === "string" ? hit.snippet.trim() : "",
    ...(typeof hit.publishedAt === "string" && hit.publishedAt.trim() && { publishedAt: hit.publishedAt.trim() }),
  };
}

async function searchTavily({ query, maxResults, key, signal }: SearchRequest): Promise<WebSearchResult[]> {
  const data = await postSearch<{ results?: SearchHit[] }>("https://api.tavily.com/search", {
    signal,
    body: {
      api_key: key,
      query,
      max_results: maxResults,
      search_depth: "basic",
      include_raw_content: false,
      topic: "general",
    },
  });
  if (!Array.isArray(data.results)) throw new SearchRequestError(UNREADABLE_RESPONSE);
  return data.results.map(hit => normalizeResult({
    title: hit.title ?? "", url: hit.url ?? "", snippet: hit.content || hit.summary || hit.snippet || "",
    publishedAt: hit.published_date,
  })).filter(hit => hit !== undefined);
}

async function searchDeepSeek({ query, maxResults, key, signal }: SearchRequest): Promise<WebSearchResult[]> {
  if (Array.from(query).length > 128) throw new SearchRequestError("搜索词最多 128 个字符，请缩短查询。");
  const data = await postSearch<{ results?: SearchHit[] }>("https://api.deepseek.com/v1/tools/search", {
    signal, bearerKey: key, body: { query, count: maxResults },
  });
  if (!Array.isArray(data.results)) throw new SearchRequestError(UNREADABLE_RESPONSE);
  return data.results.map(hit => normalizeResult({
    title: hit.title ?? "", url: hit.url ?? "", snippet: hit.content || hit.summary || hit.snippet || "",
    publishedAt: hit.date ?? hit.published_date,
  })).filter(hit => hit !== undefined);
}

type BaiduResponse = { code?: number | string; references?: SearchHit[] };

function baiduError({ code }: BaiduResponse): string | undefined {
  if (!code || code === "0") return undefined;
  if (String(code) === "216003") return INVALID_KEY;
  if (code === "QUOTA_USER_DAILY_FREE") return `今日${FREE_QUOTA_EXHAUSTED}`;
  if (code === "BILLING_INSUFFICIENT_BALANCE") return INSUFFICIENT_BALANCE;
  if (code === "RATE_LIMIT_SEARCH_QPS") return RATE_LIMITED;
  if (code === "InvalidArgument") return "搜索请求参数无效。";
  if (code === "InternalError") return "搜索服务暂时不可用。";
  return UNKNOWN_PROVIDER_ERROR;
}

async function searchBaidu({ query, maxResults, key, signal }: SearchRequest): Promise<WebSearchResult[]> {
  // https://cloud.baidu.com/doc/qianfan-api/s/Jmwbl4qxs
  const data = await postSearch<BaiduResponse>("https://qianfan.baidubce.com/v2/ai_search/web_search", {
    signal, bearerKey: key, errorFrom: baiduError,
    body: {
      messages: [{ role: "user", content: query }],
      search_source: "baidu_search_v2",
      edition: "standard",
      resource_type_filter: [{ type: "web", top_k: maxResults }],
    },
  });
  return (data.references ?? []).map(hit => normalizeResult({
    title: hit.title ?? "", url: hit.url ?? "", snippet: hit.snippet || hit.content || "", publishedAt: hit.date,
  })).filter(hit => hit !== undefined);
}

type DoubaoResponse = {
  ResponseMetadata?: { Error?: { Code?: string; CodeN?: number } };
  Result?: { WebResults?: { Title?: string; Url?: string; Snippet?: string; Summary?: string; PublishTime?: string }[] } | null;
};

function doubaoError(data: DoubaoResponse): string | undefined {
  const error = data.ResponseMetadata?.Error;
  if (!error) return undefined;
  const code = Number(error.CodeN ?? error.Code);
  if (code === 10406) return FREE_QUOTA_EXHAUSTED;
  if (code === 10412) return `搜索套餐额度不足。${SWITCH_SEARCH_PROVIDER}`;
  if (code === 700429 || error.Code === "rate_limit_exceeded") return RATE_LIMITED;
  if (code === 700901 || code === 10403 || error.Code === "invalid_api_key") return INVALID_KEY;
  if (code === 10400 || code === 10402) return "搜索请求参数无效。";
  if (code === 10408) return "搜索服务已停用，请检查账号状态。";
  return UNKNOWN_PROVIDER_ERROR;
}

async function searchDoubao({ query, maxResults, key, signal }: SearchRequest): Promise<WebSearchResult[]> {
  // https://docs.volcengine.com/docs/networked-search/networked-search?lang=zh
  const data = await postSearch<DoubaoResponse>("https://open.feedcoopapi.com/search_api/web_search", {
    signal, bearerKey: key, errorFrom: doubaoError,
    body: { Query: query, SearchType: "web", Count: maxResults, Filter: { NeedContent: false, NeedUrl: true } },
  });
  if (!data.Result) throw new SearchRequestError(UNREADABLE_RESPONSE);
  return (data.Result.WebResults ?? []).map(hit => normalizeResult({
    title: hit.Title ?? "", url: hit.Url ?? "", snippet: hit.Summary || hit.Snippet || "", publishedAt: hit.PublishTime,
  })).filter(hit => hit !== undefined);
}

const searchAdapters: Record<WebAccessProvider, (request: SearchRequest) => Promise<WebSearchResult[]>> = {
  tavily: searchTavily,
  deepseek: searchDeepSeek,
  baidu: searchBaidu,
  doubao: searchDoubao,
};

export async function searchProvider(
  provider: WebAccessProvider, key: string, query: string, maxResults: number, signal?: AbortSignal,
): Promise<WebSearchOutcome> {
  const fail = (reason: string): WebSearchOutcome => ({ provider, error: `${WEB_ACCESS_PROVIDER_NAMES[provider]}：${reason}` });
  signal?.throwIfAborted();
  if (!key) return fail("API Key 未配置，请在联网能力设置中填写。");
  if (!query) return fail("搜索查询不能为空。");
  const deadline = AbortSignal.timeout(15000);
  try {
    const results = await searchAdapters[provider]({ key, query, maxResults, signal: signal ? AbortSignal.any([signal, deadline]) : deadline });
    signal?.throwIfAborted();
    return { provider, results: results.slice(0, maxResults) };
  } catch (error) {
    signal?.throwIfAborted();
    if (deadline.aborted || (error instanceof Error && error.name === "TimeoutError")) return fail(TIMEOUT);
    if (error instanceof SearchRequestError) return fail(error.message);
    // A transport error or vendor response may contain credentials. Never echo it.
    return fail(`搜索请求失败。${CHECK_KEY_OR_SWITCH}`);
  }
}
