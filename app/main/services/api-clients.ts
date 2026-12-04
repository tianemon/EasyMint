import { isLocalNetworkHost } from "./system-proxy";
/**
 * 内置网页搜索与抓取客户端。
 *
 * 从 builtin-mcp.ts 拆出，与工具定义解耦。
 */

import { existsSync, readFileSync } from "node:fs";
import { hasWebFetchKey } from "../../shared/web-access";
import { emHome } from "../utils/paths";
import { readWebAccessSettings } from "./em-settings-schema";
import { searchProvider, type WebSearchOutcome } from "./web-search-providers";

// ── Settings helpers ────────────────────────────────

function readEmSettings(): Record<string, unknown> {
  const p = `${emHome()}/em-settings.json`;
  try {
    if (!existsSync(p)) return {};
    return JSON.parse(readFileSync(p, "utf-8"));
  } catch { return {}; }
}

export function isToolEnabled(name: "webFetch" | "webSearch"): boolean {
  const settings = readWebAccessSettings(readEmSettings());
  return name === "webFetch" ? hasWebFetchKey(settings) : Boolean(settings.keys[settings.provider]);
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

// ── Web Fetch ───────────────────────────────────────

export async function webFetch(args: { url: string; prompt?: string }, signal?: AbortSignal, publicSourcesOnly = false): Promise<string> {
  if (publicSourcesOnly) {
    const url = new URL(args.url);
    const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
    if (!["http:", "https:"].includes(url.protocol) || !!url.username || !!url.password || isLocalNetworkHost(host) ||
        /^(?:127|0)\./.test(host) || host.endsWith(".localhost") || host === "::" || host === "::1" || host.startsWith("::ffff:")) throw new Error("资料调查仅抓取公开网页。");
  }
  const { fetchProvider, keys } = readWebAccessSettings(readEmSettings());
  if (fetchProvider === "off") throw new Error("网页抓取已关闭。");
  const key = keys[fetchProvider];
  if (!key) throw new Error("网页抓取服务未配置。");

  if (fetchProvider === "deepseek") {
    const url = URL.parse(args.url);
    if (!url?.hostname || !["http:", "https:"].includes(url.protocol) || url.username || url.password || args.url.length > 8192) {
      throw new Error("请提供不含用户名或密码、长度不超过 8192 的 HTTP 或 HTTPS 地址。");
    }
    const page = await fetchDeepSeekPage(key, args.url, signal);
    if (!page.content?.trim()) throw new Error("DeepSeek 未取得网页正文。");
    return `[Web Fetch: ${args.url}]\n${page.title ? page.title + "\n" : ""}${page.content.slice(0, 50000)}`;
  }

  try {
    const resp = await fetch("https://api.tavily.com/extract", {
      method: "POST", ...(publicSourcesOnly && { redirect: "error" }),
      headers: { "Content-Type": "application/json" },
      signal: requestSignal(signal),
      body: JSON.stringify({ api_key: key, urls: [args.url], extract_depth: "basic", format: "markdown" }),
    });
    if (resp.ok) {
      const data = await resp.json() as { results?: Array<{ raw_content?: string; url?: string }> };
      const content = data.results?.[0]?.raw_content;
      if (content) return `[Web Fetch: ${args.url}]\n${content.slice(0, 50000)}`;
    }
  } catch { signal?.throwIfAborted(); }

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
    return `[Web Fetch: ${args.url}]\n${result.slice(0, 50000)}`;
  } catch (e) {
    return `抓取失败: ${(e as Error).message}`;
  }
}

// ── Web Search ──────────────────────────────────────

export async function webSearch(args: { query: string; max_results?: number }, signal?: AbortSignal): Promise<WebSearchOutcome> {
  const { provider, keys } = readWebAccessSettings(readEmSettings());
  const query = typeof args.query === "string" ? args.query.trim() : "";
  // Keep the existing tool limit compatible with Tavily's max_results range.
  const maxResults = Math.min(Math.max(Math.floor(Number(args.max_results) || 5), 1), 20);
  return searchProvider(provider, keys[provider], query, maxResults, signal);
}
