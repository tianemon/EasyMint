import { z } from "zod";
import type { ToolDefinition } from "../pi-sdk";
import type { MiBoChannelManager } from "./manager";
import type { ChannelJob } from "./runtime";
import type { ChannelAttachment } from "./types";

// Same private transport as mintbot-history-mcp: one capability per call, no listener,
// network endpoint, exported credential or model-provided host identity.
function privateTool(tool: Pick<ToolDefinition, "name" | "label" | "parameters" | "description" | "executionMode">,
  invoke: (args: unknown, signal: AbortSignal) => Promise<unknown>) {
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
      return result(JSON.parse(part.text));
    } finally {
      await Promise.allSettled([client.close(), server.close()]);
    }
  }} satisfies ToolDefinition;
}

const channelRole = "平台是 MiBo 主会话收发消息的渠道。本人私聊中的委托由 MiBo 在服务端照常执行。";
const usage = channelRole + "本人私聊与主聊天共享上下文。";
const search = {
  query: z.string().trim().optional(),
  limit: z.number().int().min(1).optional(),
};
const searchFields = {
  query: { type: "string", description: "私聊记录筛选词" },
  limit: { type: "integer", minimum: 1, description: "返回最近多少条完整记录，省略取 4 条。" },
};
const result = (value: unknown) => ({content: [{type: "text" as const, text: JSON.stringify(value)}], details: {}});
const channel = z.enum(["weixin", "qq", "feishu", "lark", "dingtalk", "wecom"]);
const action = z.enum(["status", "history", "configure", "request_clear"]);

/** Authenticated owner only. A link is navigation, never authorization to mutate anything. */
export function connectionTool(manager: Pick<MiBoChannelManager, "toolAccess">, clientId: string, canManage: () => boolean): ToolDefinition {
  return privateTool({
    name: "mibo_connection", label: "MiBo 平台连接", executionMode: "sequential",
    description: usage + " status 读取当前连接、缺少的必填字段名称和是否绑定本人；不返回账号、密钥、二维码或消息正文。history 查本人的平台私聊。configure 和 request_clear 只返回连接设置入口，返回的 Markdown 链接供用户在管理设备上操作。清除仅涉及主机的平台记录，不会删除平台端或已经进入主上下文的内容。",
    parameters: { type: "object", additionalProperties: false, required: ["channel","action"],
      properties: { channel: { type: "string", enum: channel.options }, action: { type: "string", enum: action.options }, ...searchFields } },
  }, async input => {
    const args = z.object({ channel, action, ...search }).strict().parse(input);
    return manager.toolAccess(args.channel,{clientId,canManage},args.action,args.query ?? "",args.limit ?? 4);
  });
}

/** Declare only installed transports. The channel belongs to the binding, never the arguments. */
export function platformTools(manager:Pick<MiBoChannelManager,"toolChannels"|"toolAccess">,clientId:string,canManage:()=>boolean):ToolDefinition[]{
  return manager.toolChannels().map(({id,name})=>privateTool({
    name:id,label:name,executionMode:"sequential",
    description:name+" 消息渠道工具。本人私聊中的委托由 MiBo 主会话照常执行。status 查状态，history 查本人私聊，configure 和 request_clear 仅返回用户操作入口，不直接更改设置或删除记录。",
    parameters:{type:"object",additionalProperties:false,required:["action"],
      properties:{action:{type:"string",enum:action.options},...searchFields}},
  },async input=>{
    const args=z.strictObject({action,...search}).parse(input);
    return manager.toolAccess(id,{clientId,canManage},args.action,args.query??"",args.limit??4);
  }));
}

/** A notice has a single destination. The SDK cannot supply a sender, device, token or confirmation flag. */
export function noticeTools(job: ChannelJob | undefined, signal: AbortSignal) {
  let complete = false;
  let attempted = false;
  const historyTool = privateTool({
    name: "mibo_channel_history", label: "查原平台私聊", description: "查询同一渠道此前的本人私聊，不含当前来信。与主聊天一样，可按关键词筛选历史原文。",
    parameters: { type: "object", additionalProperties: false, properties: searchFields },
  }, async input => {
    signal.throwIfAborted();
    const args = z.object(search).strict().parse(input);
    if(!job)throw Error("当前没有绑定的平台来信。");
    return job.history(args.query ?? "",args.limit ?? 4);
  });
  const replyTool = privateTool({
    name: "mibo_channel_reply", label: "回复原消息", executionMode: "sequential",
    description: "仅处理当前绑定的平台来信。status 查询回复能力和状态，不占回复机会。reply 将 text 发回原平台的本人私聊，回执表示消息投递状态。note 仅记录已处理，不发消息。每条来信只能处理一次，不能更换收件人。",
    parameters: {type: "object", additionalProperties: false, required: ["action"], properties: {
      action: {type: "string", enum: ["reply","note","status"]}, text: {type: "string"},
    }},
  }, async (input, active) => {
    signal.throwIfAborted();
    if(!job)throw Error("当前没有绑定的平台来信。");

    const args = z.discriminatedUnion("action",[
      z.object({ action: z.literal("reply"), text: z.string().refine(value => value.trim().length > 0) }).strict(),
      z.object({ action: z.literal("note") }).strict(),
      z.object({ action: z.literal("status") }).strict(),
    ]).parse(input);
    if(args.action==="status"){
      const available=!attempted&&!job.signal.aborted;
      return {channel:job.notice.channel,available,attempted,complete,text:available,
        attachment:available&&!!job.fileReplies,
        ...(job.fileReplies?{attachmentDelivery:"以平台实际回执为准"}:{})};
    }
    if (attempted) throw new Error("本条消息已处理");
    attempted = true;
    if (args.action === "reply") await job.reply(args.text, AbortSignal.any([signal, active]));
    complete = true;
    return { action: args.action, ok: true };
  });
  // Text-only completions still use the same MCP validation, cancellation and reply capability.
  const reply = (text: string) => replyTool.execute(job?.notice.id??"", { action: "reply", text }, signal);
  const tools: ToolDefinition[] = [historyTool, replyTool];
  const file=async(attachment:ChannelAttachment)=>{
    signal.throwIfAborted();
    if(!job?.fileReplies)throw Error("当前没有支持文件回复的平台来信。");
    if(attempted)throw Error("本条消息已处理。");
    attempted=true;
    await job.reply("",signal,attachment);
    complete=true;
    return {state:"accepted",channel:job.notice.channel,name:attachment.name,size:attachment.bytes.length};
  };
  return { tools, reply, file, attempted: () => attempted, complete: () => complete };
}
