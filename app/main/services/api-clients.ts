import { isLocalNetworkHost } from "./system-proxy";
/**
 * 内置网页搜索与抓取客户端。
 *
 * 从 builtin-mcp.ts 拆出，与工具定义解耦。
 */

import { existsSync, readFileSync } from "node:fs";
import { emHome } from "../utils/paths";
import { readWebAccessSettings } from "./em-settings-schema";

// ── Settings helpers ────────────────────────────────

function readEmSettings(): Record<string, unknown> {
  const p = `${emHome()}/em-settings.json`;
  try {
    if (!existsSync(p)) return {};
    return JSON.parse(readFileSync(p, "utf-8"));
  } catch { return {}; }
}

function activeWebAccess() {
  const { provider, keys } = readWebAccessSettings(readEmSettings());
  return { provider, key: keys[provider] };
}

export function isToolEnabled(_name: "webFetch" | "webSearch"): boolean {
  return Boolean(activeWebAccess().key);
}

function requestSignal(signal?: AbortSignal): AbortSignal {
  const deadline = AbortSignal.timeout(15000);
  return signal ? AbortSignal.any([signal, deadline]) : deadline;
}

// Standalone tool APIs use the provider's Bearer key and do not require a model request.
async function requestDeepSeek<T>(
  tool: "search" | "fetch", key: string, body: Record<string, unknown>, signal?: AbortSignal,
): Promise<T> {
  const response = await fetch(`https://api.deepseek.com/v1/tools/${tool}`, {
    method: "POST",
    redirect: "error",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: requestSignal(signal),
  });
  if (response.status === 401) throw new Error("DeepSeek API Key 无效，请在联网能力设置中检查。");
  if (response.status === 402) throw new Error("DeepSeek 账号余额不足。");
  if (response.status === 429) throw new Error("DeepSeek 请求过于频繁，请稍后重试。");
  if (!response.ok) throw new Error(`DeepSeek 请求失败（HTTP ${response.status}）。`);
  return await response.json() as T;
}

// ── Web Fetch ───────────────────────────────────────

export async function webFetch(args: { url: string; prompt?: string }, signal?: AbortSignal, publicSourcesOnly = false): Promise<string> {
  if (publicSourcesOnly) {
    const url = new URL(args.url);
    const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
    if (!["http:", "https:"].includes(url.protocol) || !!url.username || !!url.password || isLocalNetworkHost(host) ||
        /^(?:127|0)\./.test(host) || host.endsWith(".localhost") || host === "::" || host === "::1" || host.startsWith("::ffff:")) throw new Error("资料调查仅抓取公开网页。");
  }
  const { provider, key } = activeWebAccess();
  if (!key) throw new Error("网页抓取服务未配置。");

  if (provider === "deepseek") {
    const url = URL.parse(args.url);
    if (!url?.hostname || !["http:", "https:"].includes(url.protocol) || url.username || url.password || args.url.length > 8192) {
      throw new Error("请提供不含用户名或密码、长度不超过 8192 的 HTTP 或 HTTPS 地址。");
    }
    const page = await requestDeepSeek<{ title?: string; content?: string }>("fetch", key, { url: args.url }, signal);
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

export async function webSearch(args: { query: string; max_results?: number }, signal?: AbortSignal, publicSourcesOnly = false): Promise<string> {
  const { provider, key } = activeWebAccess();
  if (!key && publicSourcesOnly) throw new Error("网页搜索服务未配置。");
  if (!key) return "当前联网服务的 API Key 未配置，请在设置 → 模型 → 联网能力中填写。";
  const query = typeof args.query === "string" ? args.query.trim() : "";
  if (!query) return "搜索查询不能为空。";
  if (provider === "deepseek" && Array.from(query).length > 128) return "DeepSeek 搜索词最多 128 个字符，请缩短查询。";
  // 上限 20 取自 Tavily 官方 Search 文档的 max_results 取值范围（0–20，默认值文档标 10、
  // 最佳实践页标 5，我们一律显式传值故不受其影响）。此前写 50 会让超范围的请求被拒
  // （表现成「搜索失败 (400)」而不是自动截断）。下限 1 与默认 5 保持原语义。
  const maxResults = Math.min(Math.max(Math.floor(Number(args.max_results) || 5), 1), 20);
  type SearchResponse = { results?: Array<{ title?: string; url?: string; content?: string; summary?: string; snippet?: string }> };
  try {
    let data: SearchResponse;
    if (provider === "deepseek") {
      data = await requestDeepSeek<SearchResponse>("search", key, { query, count: maxResults }, signal);
    } else {
      const resp = await fetch("https://api.tavily.com/search", {
        method: "POST", ...(publicSourcesOnly && { redirect: "error" }),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          api_key: key,
          query,
          max_results: maxResults,
          search_depth: "basic",
          include_raw_content: false,
          topic: "general",
        }),
        signal: requestSignal(signal),
      });
      if (!resp.ok) return `搜索失败 (${resp.status})`;
      data = await resp.json() as SearchResponse;
    }
    const results = data.results || [];
    if (results.length === 0) return `[Web Search: ${query}]\n没有匹配结果。换个关键词试试。`;
    const lines = results.map((r, i) =>
      `${i + 1}. ${r.title || "(无标题)"} — ${r.url}\n   ${r.content || r.summary || r.snippet || ""}`.trim()
    );
    return `[Web Search: ${query}]（${results.length} 条）\n${lines.join("\n\n")}`;
  } catch (e) {
    signal?.throwIfAborted();
    if (provider === "deepseek" && publicSourcesOnly) throw e;
    return `搜索请求失败：${(e as Error).message}`;
  }
}
