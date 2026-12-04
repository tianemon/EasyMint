import { isLocalNetworkHost } from "./system-proxy";
/**
 * 外部 API 客户端 — Web Fetch / Web Search（Tavily）
 *
 * 从 builtin-mcp.ts 拆出，与工具定义解耦。
 */

import { existsSync, readFileSync } from "node:fs";
import { emHome } from "../utils/paths";
import { dropLegacyEncryptedApiKeys } from "./settings-legacy";
import { apiKeysFromDisk } from "./em-settings-schema";

// ── Settings helpers ────────────────────────────────

function readEmSettings(): Record<string, unknown> {
  const p = `${emHome()}/em-settings.json`;
  try {
    if (!existsSync(p)) return {};
    return JSON.parse(readFileSync(p, "utf-8"));
  } catch { return {}; }
}

function readApiKeys(): Record<string, string> {
  const raw = readEmSettings();
  // 磁盘上是分组结构（capabilities.* + env 池），这里组装回「环境变量名 → 值」的 Record——键名即
  // 注入给 MCP server 的环境变量名，不能改成嵌套对象。apiKeysFromDisk 内含旧扁平结构兜底。
  // 1.4 回退后明文落盘；磁盘残留的旧 safeStorage 密文（em-v1: 前缀）不可解密 → 丢弃视为未配置
  return dropLegacyEncryptedApiKeys(apiKeysFromDisk(raw) ?? (raw.apiKeys as Record<string, string> | undefined)) || {};
}

/**
 * 能力是否可用 —— **只看 key 有没有填**（用户 2026-09-15 拍板：不再设开关，填写即启用）。
 *
 * 此前是「开关 on + key 非空」两个条件，于是存在"填了 key 却没打开开关"的静默失效：
 * 界面上看不出差别，模型那边工具就是不出现。收成单一判据后不可能再出现这种状态；
 * 想关掉某项能力就清空对应的 key。
 */
export function isToolEnabled(_name: "webFetch" | "webSearch"): boolean {
  const keys = readApiKeys();
  // 判据是 **key 本身**：填了即启用、清空即停用。trim 后判空——只写了空白的 key 不算已配置
  // （否则工具会注册出来，调用时才因为 key 无效失败）。
  // 搜索与抓取共用同一个 Tavily Key：填了即两项都可用
  return !!keys.TAVILY_API_KEY?.trim();
}

// ── Web Fetch ───────────────────────────────────────

export async function webFetch(args: { url: string; prompt?: string }, signal?: AbortSignal, publicSourcesOnly = false): Promise<string> {
  if (publicSourcesOnly) {
    const url = new URL(args.url);
    const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
    if (!["http:", "https:"].includes(url.protocol) || !!url.username || !!url.password || isLocalNetworkHost(host) ||
        /^(?:127|0)\./.test(host) || host.endsWith(".localhost") || host === "::" || host === "::1" || host.startsWith("::ffff:")) throw new Error("资料调查仅抓取公开网页。");
  }
  const keys = readApiKeys();
  const tavilyKey = keys.TAVILY_API_KEY?.trim();
  if (publicSourcesOnly && !tavilyKey) throw new Error("网页抓取服务未配置。");

  if (tavilyKey) {
    try {
      const resp = await fetch("https://api.tavily.com/extract", {
        method: "POST", ...(publicSourcesOnly && { redirect: "error" }),
        headers: { "Content-Type": "application/json" },
        ...(signal && { signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) }),
        body: JSON.stringify({ api_key: tavilyKey, urls: [args.url], extract_depth: "basic", format: "markdown" }),
      });
      if (resp.ok) {
        const data = await resp.json() as { results?: Array<{ raw_content?: string; url?: string }> };
        const content = data.results?.[0]?.raw_content;
        if (content) return `[Web Fetch: ${args.url}]\n${content.slice(0, 50000)}`;
      }
    } catch { signal?.throwIfAborted(); }
  }

  if (publicSourcesOnly) throw new Error("已配置的网页服务未取得公开来源。");
  try {
    if (!/^https?:\/\//i.test(args.url)) return "只支持 http/https URL";
    const resp = await fetch(args.url, {
      headers: { "User-Agent": "EasyMint/1.0" },
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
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
  const keys = readApiKeys();
  const tavilyKey = keys.TAVILY_API_KEY?.trim();
  if (!tavilyKey && publicSourcesOnly) throw new Error("网页搜索服务未配置。");
  if (!tavilyKey) return "TAVILY_API_KEY 未配置，请在设置→模型能力增强→联网能力中填写 API Key。";
  if (!args.query) return "搜索查询不能为空。";
  // 上限 20 取自 Tavily 官方 Search 文档的 max_results 取值范围（0–20，默认值文档标 10、
  // 最佳实践页标 5，我们一律显式传值故不受其影响）。此前写 50 会让超范围的请求被拒
  // （表现成「搜索失败 (400)」而不是自动截断）。下限 1 与默认 5 保持原语义。
  const maxResults = Math.min(Math.max(Math.floor(Number(args.max_results) || 5), 1), 20);
  try {
    const resp = await fetch("https://api.tavily.com/search", {
      method: "POST", ...(publicSourcesOnly && { redirect: "error" }),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        api_key: tavilyKey,
        query: args.query,
        max_results: maxResults,
        search_depth: "basic",
        include_raw_content: false,
        topic: "general",
      }),
      // 超时对齐 webFetch 的直连分支：Tavily 无响应时不能让工具调用挂住整个回合
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
    });
    if (!resp.ok) return `搜索失败 (${resp.status})`;
    const data = await resp.json() as { results?: Array<{ title?: string; url?: string; content?: string; snippet?: string }> };
    const results = data.results || [];
    if (results.length === 0) return `[Web Search: ${args.query}]\n没有匹配结果。换个关键词试试。`;
    const lines = results.map((r, i) =>
      `${i + 1}. ${r.title || "(无标题)"} — ${r.url}\n   ${r.content || r.snippet || ""}`.trim()
    );
    return `[Web Search: ${args.query}]（${results.length} 条）\n${lines.join("\n\n")}`;
  } catch (e) { return `搜索请求失败：${(e as Error).message}。请稍后重试。`; }
}
