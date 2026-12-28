import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { getResourcesDir } from "../utils/paths";
import type { ToolDefinition } from "./pi-sdk";

// Only shipped articles, never a path supplied by the model. No filesystem scan on startup.
const topic = z.enum(["index", "start", "devices", "projects", "plugins", "files", "svg", "notes", "journal", "ledger", "library", "research", "reminders", "memory", "personality",
  "voice", "channels", "weixin", "qq", "feishu", "lark", "dingtalk", "wecom", "groups"]);
const desktop = ["index", "start", "projects", "sessions", "models", "tools", "plugins", "browser", "ui",
  "library", "memory", "permissions", "mibo", "installation", "troubleshooting"];
const request = z.object({ topic: z.string().optional(), query: z.string().trim().min(1).optional() }).strict();
const query = { type: "string", description: "搜索章节标题与正文，返回相关摘要" };

async function lookup(product: "easymint" | "mibo", input: unknown, signal?: AbortSignal) {
  const args = request.parse(input);
  signal?.throwIfAborted();
  const topics = product === "mibo" ? [...topic.options] : [...desktop, ...topic.options.map(id => "mibo." + id)];
  const id = args.topic ?? "index";
  if (!topics.includes(id)) throw new Error("未知的产品手册章节");
  const read = (key: string) => {
    const shared = key.startsWith("mibo.");
    return readFile(path.join(getResourcesDir(), "prompts", shared ? "mibo-handbook" : product + "-handbook",
      (shared ? key.slice(5) : key) + ".md"), { encoding: "utf8", signal });
  };
  if (!args.query) return { content: [{ type: "text" as const, text: await read(id) }], details: {topic: id} };
  const terms = args.query.toLowerCase().split(/\s+/);
  const matches: { key: string; score: number; snippet: string }[] = [];
  for (const key of args.topic ? [id] : topics) {
    signal?.throwIfAborted();
    const lines = (await read(key)).split("\n");
    const best = [key, ...lines].map(line => ({
      line, score: terms.filter(term => line.toLowerCase().includes(term)).length,
    })).sort((a, b) => b.score - a.score)[0];
    if (best?.score) matches.push({ key, score: best.score, snippet: key + " " + lines[0] + "\n" + best.line.slice(0, 240) });
  }
  const results = matches.sort((a,b) => b.score - a.score).slice(0, 8);
  return {content: [{type:"text" as const, text: results.map(row => row.snippet).join("\n\n") || "未找到相关章节。"}],
    details: {topics: results.map(row => row.key)}};
}

export const miboHandbookTool = {
  name: "mibo_handbook", label: "查阅 MiBo 产品档案",
  description: "查询本版 MiBo 功能、配置和教程，包括 SVG 插画示例。省略参数返回目录，topic 读取章节，query 搜索关键词。手册不代表当前连接状态。",
  parameters: { type: "object", additionalProperties: false, properties: { topic: { type: "string", enum: topic.options }, query } },
  execute: (_id: string, input: unknown, signal?: AbortSignal) => lookup("mibo", input, signal),
} satisfies ToolDefinition;

export const easymintHandbookTool = {
  name: "easymint_handbook", label: "查询 EasyMint 产品手册",
  description: "查询本版 EasyMint 和 MiBo 的功能、设置入口、用法及排障说明。省略参数返回目录，topic 读取章节，query 搜索关键词。手册不代表设备实时状态。",
  parameters: { type: "object", additionalProperties: false, properties: { topic: { type: "string" }, query } },
  execute: (_id: string, input: unknown, signal?: AbortSignal) => lookup("easymint", input, signal),
} satisfies ToolDefinition;
