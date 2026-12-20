import { z } from "zod";
import { maskSecrets } from "../../utils/secret-mask";
import type { ToolDefinition } from "../pi-sdk";
import type { MiBoChannelManager } from "./manager";
import type { ChannelJob } from "./runtime";

// Same private transport as mintbot-history-mcp: one capability per call, no listener,
// network endpoint, exported credential or model-provided host identity.
function privateTool(tool: Pick<ToolDefinition, "name" | "label" | "parameters" | "description" | "executionMode">,
  invoke: (args: unknown, signal: AbortSignal) => Promise<unknown>, terminate = false) {
  return { ...tool, async execute(_id: string, input: unknown, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const [{ Server }, { Client }, { InMemoryTransport }, { CallToolRequestSchema, ListToolsRequestSchema }] = await Promise.all([
      import("@modelcontextprotocol/sdk/server/index.js"), import("@modelcontextprotocol/sdk/client/index.js"),
      import("@modelcontextprotocol/sdk/inMemory.js"), import("@modelcontextprotocol/sdk/types.js"),
    ]);
    const server = new Server({ name: "mibo-channels", version: "1" }, { capabilities: { tools: {} } });
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [{ name: tool.name, description: tool.description, inputSchema: tool.parameters }],
    }));
    server.setRequestHandler(CallToolRequestSchema, async (request, context) => {
      if (request.params.name !== tool.name) throw new Error("当前回合无此平台操作权限");
      const active = signal ? AbortSignal.any([signal, context.signal]) : context.signal;
      active.throwIfAborted();
      return result(await invoke(request.params.arguments, active));
    });
    const client = new Client({ name: "mibo", version: "1" });
    const [local, remote] = InMemoryTransport.createLinkedPair();
    try {
      await server.connect(remote);
      await client.connect(local, { signal });
      const response = await client.callTool({ name: tool.name, arguments: z.record(z.string(), z.unknown()).parse(input) }, undefined, { signal, timeout: 30_000 });
      const part = Array.isArray(response.content) && response.content[0];
      if (response.isError || part?.type !== "text" || typeof part.text !== "string") throw new Error("平台工具调用失败");
      return { ...result(JSON.parse(part.text)), terminate };
    } finally {
      await Promise.allSettled([client.close(), server.close()]);
    }
  }} satisfies ToolDefinition;
}

const usage = "连接是同一用户的额外消息渠道，不是新会话。本人已读和已回复的消息自然进入 MiBo 主上下文，聊天窗口分开展示。仅当缺失原文、需要核对或会话已压缩时，按需查独立的平台记录，不要重复读。limit=1 返回单条完整原文。";
const search = {
  query: z.string().trim().max(128).optional(),
  limit: z.number().int().min(1).max(10).optional(),
};
const searchFields = {
  query: { type: "string", maxLength: 128 },
  limit: { type: "integer", minimum: 1, maximum: 10 },
};
const result = (value: unknown) => ({content: [{type: "text" as const, text: JSON.stringify(value)}], details: {}});
const channel = z.enum(["weixin", "qq", "feishu", "lark", "dingtalk", "wecom"]);
const action = z.enum(["status", "history", "configure", "request_clear"]);

/** Trusted paired chat only. A link is navigation, never authorization to mutate anything. */
export function connectionTool(manager: Pick<MiBoChannelManager, "toolAccess">, clientId: string, canManage: () => boolean): ToolDefinition {
  return privateTool({
    name: "mibo_connection", label: "MiBo 平台连接", executionMode: "sequential",
    description: usage + " status 读取当前连接、缺少的必填字段名称和是否绑定本人，用于按实际进度引导；不返回账号、密钥、二维码或消息正文。history 查本人的平台私聊。configure 和 request_clear 只返回连接设置入口，请原样发送 Markdown 链接，等待用户在管理设备上操作。不要索取密钥、二维码或验证码。清除仅涉及主机的平台记录，不会删除平台端或已经进入主上下文的内容。",
    parameters: { type: "object", additionalProperties: false, required: ["channel","action"],
      properties: { channel: { type: "string", enum: channel.options }, action: { type: "string", enum: action.options }, ...searchFields } },
  }, async input => {
    const args = z.object({ channel, action, ...search }).strict().parse(input);
    return manager.toolAccess(args.channel,{clientId,canManage},args.action,args.query ?? "",args.limit ?? 4);
  });
}

/** A notice has a single destination. The SDK cannot supply a sender, device, token or confirmation flag. */
export function noticeTools(job: ChannelJob, signal: AbortSignal) {
  let complete = false;
  let attempted = false;
  const historyTool = privateTool({
    name: "mibo_channel_history", label: "查原平台私聊", description: usage + " 仅查当前本人私聊，不含本条。",
    parameters: { type: "object", additionalProperties: false, properties: searchFields },
  }, async input => {
    signal.throwIfAborted();
    const args = z.object(search).strict().parse(input);
    return job.history(args.query ?? "",args.limit ?? 4);
  });
  const replyTool = privateTool({
    name: "mibo_channel_reply", label: "回复原消息", executionMode: "sequential",
    description: "仅回复当前消息的原平台和本人私聊一次，不能更换收件人。无需回复时使用 note。",
    parameters: {type: "object", additionalProperties: false, required: ["action"], properties: {
      action: {type: "string", enum: ["reply","note"]}, text: {type: "string", maxLength:4000},
    }},
  }, async (input, active) => {
    signal.throwIfAborted();
    if (attempted) throw new Error("本条消息已处理");
    const args = z.discriminatedUnion("action",[
      z.object({ action: z.literal("reply"), text: z.string().trim().min(1).max(4000) }).strict(),
      z.object({ action: z.literal("note") }).strict(),
    ]).parse(input);
    attempted = true;
    if (args.action === "reply") await job.reply(maskSecrets(args.text), AbortSignal.any([signal, active]));
    complete = true;
    return { action: args.action, ok: true };
  }, true);
  // Text-only completions still use the same MCP validation, cancellation and reply capability.
  const reply = (text: string) => replyTool.execute(job.notice.id, { action: "reply", text }, signal);
  const tools: ToolDefinition[] = [historyTool, replyTool];
  return { tools, reply, attempted: () => attempted, complete: () => complete };
}
