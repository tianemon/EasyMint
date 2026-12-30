import { createHash } from "node:crypto";
import { pageToolText } from "./tool-text-page";
import { isLocalNetworkHost } from "./system-proxy";
/**
 * 内置网页搜索与抓取客户端。
 *
 * 从 builtin-mcp.ts 拆出，与工具定义解耦。
 */

import { existsSync, readFileSync } from "node:fs";
import { hasWebFetchKey, WEB_ACCESS_PROVIDER_NAMES, WEB_ACCESS_PROVIDERS, WEB_KEY_URLS, type WebAccessProvider } from "../../shared/web-access";
import { emHome } from "../utils/paths";
import { readWebAccessSettings } from "./em-settings-schema";
import { searchProvider, type WebSearchOutcome } from "./web-search-providers";

// ── Settings helpers ────────────────────────────────

// MiBo runs in its own process. Its local host has a separate settings directory.
let webSettingsRoot: string | undefined;
export function setMiBoWebSettingsRoot(root: string | undefined) { webSettingsRoot = root; }
function readEmSettings(): Record<string, unknown> {
  const p = `${webSettingsRoot ?? emHome()}/em-settings.json`;
  try {
    if (!existsSync(p)) return {};
    return JSON.parse(readFileSync(p, "utf-8"));
  } catch { return {}; }
}

// Credential readiness for restricted channels. Personal sessions can call
// the tool even without credentials, to receive configuration instructions.
export function isToolEnabled(name: "webFetch" | "webSearch"): boolean {
  const settings = readWebAccessSettings(readEmSettings());
  return name === "webFetch" ? hasWebFetchKey(settings) : Boolean(settings.keys[settings.provider]);
}

// Availability of credentials is separate from tool registration. Explicitly disabling
// page extraction still removes it from the catalog and stops already-bound calls.
export function webFetchSelected(): boolean {
  return readWebAccessSettings(readEmSettings()).fetchProvider !== "off";
}

function missingWebKey(provider: WebAccessProvider, action: "联网搜索" | "网页抓取"): string {
  const service = WEB_ACCESS_PROVIDER_NAMES[provider];
  const paths = webSettingsRoot !== undefined
    ? ["电脑：设置 → MiBo → 模型与工具 → 联网服务", "手机：MiBo 设置 → 服务配置 → 联网服务"]
    : ["电脑：设置 → EasyMint → 模型 → 模型能力增强 → 联网能力"];
  return [
    `${service} API Key 未配置，本次${action}未发出请求。请将配置路径和以下四个申请入口一起告知用户。`,
    ...paths,
    `在设置中填写并保存 ${service} 的 API Key 后即可重试。不要在聊天中发送密钥。`,
    "也可以选择其他供应商，保存对应密钥并切换服务。百度千帆仅支持搜索。",
    ...WEB_ACCESS_PROVIDERS.map(id => `${WEB_ACCESS_PROVIDER_NAMES[id]}：${WEB_KEY_URLS[id]}`),
  ].join("\n");
}

function requestSignal(signal?: AbortSignal): AbortSignal {
  const deadline = AbortSignal.timeout(15000);
  return signal ? AbortSignal.any([signal, deadline]) : deadline;
}

async function fetchDeepSeekPage(key: string, url: string, signal?: AbortSignal): Promise<{ title?: string; content?: string }> {
  const response = await fetch("https://api.deepseek.com/v1/tools/fetch", {
    method: "POST",
    redirect: "error",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ url }),
    signal: requestSignal(signal),
  });
  if (response.status === 401) throw new Error("DeepSeek API Key 无效，请在联网能力设置中检查。");
  if (response.status === 402) throw new Error("DeepSeek 账号余额不足。");
  if (response.status === 429) throw new Error("DeepSeek 请求过于频繁，请稍后重试。");
  if (!response.ok) throw new Error(`DeepSeek 请求失败（HTTP ${response.status}）。`);
  return await response.json() as { title?: string; content?: string };
}

interface DoubaoFetchResponse {
  ResponseMetadata?: { Error?: { CodeN?: number; Code?: string } };
  Result?: { Data?: { StatusCode: number; Title?: string | null; ContentText?: string | null } } | null;
}

const DOUBAO_FETCH_ERRORS: Partial<Record<number, string>> = {
  10400: "请检查网页地址。",
  10403: "请检查 API Key 和网页抓取的开通状态。",
  10406: "免费额度已用尽，请检查网页抓取的按量后付费开通状态。",
  10407: "当前没有可用的免费额度，请检查账号设置。",
  10408: "网页抓取服务不可用，请检查开通状态。",
  10409: "网页抓取需使用豆包搜索的按量后付费 API Key。",
  10410: "网页抓取的付费服务不可用，请检查开通状态。",
  10412: "调用额度不足，请检查账号状态。",
  10413: "服务拒绝抓取该网页。",
  700429: "请求过于频繁，请稍后重试。",
  700901: "API Key 无效，请在联网能力设置中检查。",
};

async function fetchDoubaoPage(key: string, url: string, signal?: AbortSignal): Promise<{ title?: string; content?: string }> {
  // https://docs.volcengine.com/docs/networked-search/doubao-search-web-analysis-fetch?lang=zh
  const request = requestSignal(signal);
  let response: Response;
  let data: DoubaoFetchResponse | undefined;
  try {
    request.throwIfAborted();
    response = await fetch("https://open.feedcoopapi.com/search_api/fetch", {
      method: "POST",
      redirect: "error",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ Url: url }),
      signal: request,
    });
    data = await response.json().catch(() => undefined) as DoubaoFetchResponse | undefined;
    request.throwIfAborted();
  } catch {
    signal?.throwIfAborted();
    if (request.aborted) throw new Error("火山豆包网页抓取请求超时，请稍后重试。");
    throw new Error("火山豆包网页抓取请求失败，请检查网络连接。");
  }

  const error = data?.ResponseMetadata?.Error;
  const reason = DOUBAO_FETCH_ERRORS[Number(error?.CodeN ?? error?.Code)];
  if (reason) throw new Error(`火山豆包：${reason}`);
  if (response.status === 401 || response.status === 403) throw new Error("火山豆包：请检查 API Key 和网页抓取的开通状态。");
  if (response.status === 429) throw new Error("火山豆包：请求过于频繁，请稍后重试。");
  if (response.status === 408 || response.status === 504) throw new Error("火山豆包网页抓取请求超时，请稍后重试。");
  if (!response.ok) throw new Error(`火山豆包网页抓取请求失败（HTTP ${response.status}）。`);
  if (error) throw new Error("火山豆包网页抓取失败，请稍后重试。");

  const page = data?.Result?.Data;
  if (!page || !Number.isInteger(page.StatusCode)) throw new Error("火山豆包未返回有效的网页抓取结果。");
  if (page.StatusCode < 200 || page.StatusCode >= 300) throw new Error(`火山豆包访问目标网页失败（HTTP ${page.StatusCode}）。`);
  return {
    title: typeof page.Title === "string" ? page.Title : undefined,
    content: typeof page.ContentText === "string" ? page.ContentText : undefined,
  };
}

// ── Web Fetch ───────────────────────────────────────

function formatFetchedPage(url: string, title: string | undefined, body: string, offset: number | undefined, revision: string | undefined,maxChars?:number) {
  const page = pageToolText(body, offset,maxChars);
  const current = offset || revision || page.nextOffset !== undefined
    ? createHash("sha256").update(url).update("\0").update(body).digest("hex")
    : undefined;
  if (revision && revision !== current) throw new Error("网页内容已经变化，请重新获取。");
  return `[Web Fetch: ${url}]\n` + (title ? title + "\n" : "") + page.text +
    (page.nextOffset === undefined ? "" : `\n\n[正文范围 ${page.offset}–${page.nextOffset}，共 ${page.total}，revision=${current}]`);
}

export async function webFetch(args: { url: string; offset?: number; revision?: string; maxChars?:number }, signal?: AbortSignal, publicSourcesOnly = false): Promise<string> {
  const { fetchProvider, keys } = readWebAccessSettings(readEmSettings());
  if (publicSourcesOnly) {
    const url = new URL(args.url);
    const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
    if (!["http:", "https:"].includes(url.protocol) || !!url.username || !!url.password || isLocalNetworkHost(host) ||
        /^(?:127|0)\./.test(host) || host.endsWith(".localhost") || host === "::" || host === "::1" || host.startsWith("::ffff:")) throw new Error("资料调查仅抓取公开网页。");
  }
  if (fetchProvider === "off") throw new Error("网页抓取已关闭。");
  const key = keys[fetchProvider];
  if (!key) throw new Error(missingWebKey(fetchProvider, "网页抓取"));

  if (fetchProvider === "deepseek" || fetchProvider === "doubao") {
    const url = URL.parse(args.url);
    if (!url?.hostname || !["http:", "https:"].includes(url.protocol) || url.username || url.password) {
      throw new Error("请提供不含用户名或密码的 HTTP 或 HTTPS 地址。");
    }
    if (fetchProvider === "deepseek" && args.url.length > 8192) throw new Error("DeepSeek 网页地址不能超过 8192 个字符。");
    const page = fetchProvider === "doubao"
      ? await fetchDoubaoPage(key, args.url, signal)
      : await fetchDeepSeekPage(key, args.url, signal);
    if (!page.content?.trim()) throw new Error(`${WEB_ACCESS_PROVIDER_NAMES[fetchProvider]} 未取得网页正文。`);
    return formatFetchedPage(args.url, page.title, page.content, args.offset, args.revision,args.maxChars);
  }

  let tavilyContent: string | undefined;
  try {
    const resp = await fetch("https://api.tavily.com/extract", {
      method: "POST", ...(publicSourcesOnly && { redirect: "error" }),
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      signal: requestSignal(signal),
      body: JSON.stringify({ urls: [args.url], extract_depth: "basic", format: "markdown" }),
    });
    if (resp.ok) {
      const data = await resp.json() as { results?: Array<{ raw_content?: string; url?: string }> };
      tavilyContent = data.results?.[0]?.raw_content;
    }
  } catch { signal?.throwIfAborted(); }

  if (tavilyContent) return formatFetchedPage(args.url, undefined, tavilyContent, args.offset, args.revision,args.maxChars);
  if (publicSourcesOnly) throw new Error("已配置的网页服务未取得公开来源。");
  try {
    if (!/^https?:\/\//i.test(args.url)) return "只支持 http/https URL";
    const resp = await fetch(args.url, {
      headers: { "User-Agent": "EasyMint/1.0" },
      signal: requestSignal(signal),
    });
    if (!resp.ok) return `抓取失败 (${resp.status})`;
    const ct = resp.headers.get("content-type") || "";
    if (!ct.includes("text/") && !ct.includes("application/json")) return `不支持的内容类型: ${ct}`;
    const text = await resp.text();
    const result = ct.includes("text/html")
      ? text.replace(/<script[\s\S]*?<\/script>/gi, "").replace(/<style[\s\S]*?<\/style>/gi, "").replace(/<[^>]+>/g, " ").replace(/\s{2,}/g, "\n").trim()
      : text;
    return formatFetchedPage(args.url, undefined, result, args.offset, args.revision,args.maxChars);
  } catch (e) {
    return `抓取失败: ${(e as Error).message}`;
  }
}

// ── Web Search ──────────────────────────────────────

export async function webSearch(args: { query: string; max_results?: number }, signal?: AbortSignal): Promise<WebSearchOutcome> {
  const { provider, keys } = readWebAccessSettings(readEmSettings());
  const query = typeof args.query === "string" ? args.query.trim() : "";
  const maxResults = args.max_results ?? 5;
  if(!Number.isSafeInteger(maxResults)||maxResults<1)return {provider,error:"返回条数须为正整数。"};
  signal?.throwIfAborted();
  if (!keys[provider]) return { provider, error: missingWebKey(provider, "联网搜索") };
  return searchProvider(provider, keys[provider], query, maxResults, signal);
}
