/**
 * EM 产品工具 — 项目预览、设计与联网
 *
 * 工具执行逻辑在此定义，API 客户端在 api-clients.ts。
 */

import { createProjectDesignTool } from "./project-design-tool";
import { createBrowserTools } from "./browser-tools";
import { webFetch, webSearch, isToolEnabled } from "./api-clients";
import type { ToolDefinition } from "./pi-sdk";
import { getDefineToolFn } from "./pi-sdk";
// 主进程 tsconfig 无 @shared 路径别名（只有 renderer 配了），这里走相对路径
import { INTENT_REQUIREMENT, stripIntentParams, withIntentParam } from "../../shared/tool-intent";

export async function createProductTools(projectPath?: string, options?: { cancellableWeb?: boolean }): Promise<ToolDefinition[]> {
  const tools: ToolDefinition[] = [];
  tools.push(...createBrowserTools(projectPath));

  tools.push(await createProjectDesignTool(projectPath));

  tools.push(...await createWebTools(options));
  return tools.filter(Boolean) as ToolDefinition[];
}

/** Shared by project sessions, materials workers and the MintBot foreground. */
export async function createWebTools(options?: { cancellableWeb?: boolean; publicSourcesOnly?: boolean }): Promise<ToolDefinition[]> {
  const defineTool = await getDefineToolFn();
  const tools: ToolDefinition[] = [];
  // web_fetch（按开关）
  if (isToolEnabled("webFetch")) {
    tools.push(defineTool({
      name: "web_fetch", label: "抓取网页",
      // 描述即能力契约：不写「支持各类网页」这类过宽承诺——动态渲染/需登录/纯二进制
      // 的 URL 可能抓取失败；写明失败兜底（返回明确错误、不产生乱码），消除模型
      // 「试了会浪费/会污染」的顾虑（对齐 read 增强的同一原则）
      description: "抓取网页内容并提取正文文本（在线文档、博客、API 页面等静态可访问网页）。"
        + "动态渲染、需登录、或返回非文本内容（如 PDF 文件、图片）的 URL 可能抓取失败，"
        + "失败会返回明确的错误信息，不会产生乱码——不确定能否抓取时直接尝试。"
        + "默认读取全文，可用 offset 和 maxChars 指定范围。"
        + `\n${INTENT_REQUIREMENT}`,
      promptSnippet: "抓取网页内容并提取文本",
      // _intent 只给模型看（聊天页展示这次抓取在查什么），转发前剥掉（见 execute）
      parameters: withIntentParam({
        type: "object" as const,
        properties: {
          url: { type: "string" as const },
          offset: { type: "integer" as const, minimum: 0, description: "正文起始字符偏移，默认 0" },
          maxChars:{type:"integer" as const,minimum:1},
          revision: { type: "string" as const, description: "可选，核对网页版本是否变化" },
        },
        required: ["url"],
      }),
      async execute(_tid: any, params: any, signal?: AbortSignal) {
        const args = stripIntentParams(params) as { url: string; maxChars?: number; offset?: number; revision?: string };
        try { const t = await webFetch(args, options?.cancellableWeb ? signal : undefined, options?.publicSourcesOnly); return { content: [{ type: "text" as const, text: t }], ...(options?.publicSourcesOnly?{details:{publicWebResult:true}}:{}) }; }
        catch (e) { return { ...(options?.publicSourcesOnly && { isError: true }), content: [{ type: "text" as const, text: `web_fetch 失败: ${(e as Error).message}` }] }; }
      },
    } as any) as any);
  }

  if (isToolEnabled("webSearch")) {
    tools.push(defineTool({
      name: "web_search", label: "联网搜索",
      description: "联网搜索并返回结果摘要（标题 + URL + 摘要片段）。适用：需要查实时/最新/在线信息、查某个话题有哪些来源时调用。"
        + "需要全文且当前有 web_fetch 时，可以用命中的 URL 抓取。没有匹配时返回空列表。"
        + "搜索失败时，向用户说明工具返回的服务、原因及可采取的操作。"
        + `\n${INTENT_REQUIREMENT}`,
      promptSnippet: "联网搜索并返回结果摘要",
      parameters: withIntentParam({
        type: "object" as const,
        properties: {
          query: { type: "string" as const },
          max_results: { type: "integer" as const, minimum:1, description: "返回结果条数，默认 5，支持范围由当前搜索服务决定" },
        },
        required: ["query"],
      }),
      async execute(_tid: any, params: any, signal?: AbortSignal) {
        const args = stripIntentParams(params) as { query: string; max_results?: number };
        const outcome = await webSearch(args, signal);
        return {
          content: [{ type: "text" as const, text: "error" in outcome ? outcome.error : JSON.stringify(outcome) }],
          details: { presentation: { kind: "web_search", provider: outcome.provider } },
          isError: "error" in outcome,
        };
      },
    } as any) as any);
  }

  return tools.filter(Boolean) as ToolDefinition[];
}
