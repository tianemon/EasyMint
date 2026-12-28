import type { ToolDefinition } from "./pi-sdk";

// Keep the shared EasyMint definitions intact. The parameter schema already
// describes the display-only _intent field.
export function describeMiBoWebTool(tool: ToolDefinition): ToolDefinition {
  const description = tool.name === "web_search"
    ? "联网搜索，返回标题、网址和摘要片段，未命中时返回空列表。"
    : tool.name === "web_fetch"
      ? "抓取网页正文，默认返回全文，offset 和 maxChars 可指定字符范围。动态渲染、需登录或非文本资源可能无法提取。"
      : undefined;
  if (!description) return tool;
  const fields = (tool.parameters as { properties?: Record<string, unknown> } | undefined)?.properties;
  const intent = fields?._intent ? " _intent 填写本次操作的简短说明。" : "";
  return { ...tool, description: description + intent };
}
