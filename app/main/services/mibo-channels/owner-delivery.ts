import { z } from "zod";
import type { MiBoChannelManager } from "./manager";
import type { ReadPrivateFile } from "../mibo-agents/files";
import type { ToolDefinition } from "../pi-sdk";

const request = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("status") }),
  z.strictObject({
    action: z.literal("send"),
    channel: z.string().min(1),
    text: z
      .string()
      .refine((t) => !!t.trim())
      .optional(),
    fileId: z.string().min(1).optional(),
  }),
]);
export function ownerDeliveryTool(
  manager: MiBoChannelManager,
  bindings: Record<string, string>,
  read: ReadPrivateFile,
  guard: () => void,
  signal: AbortSignal,
  operation: (call: string) => string,
  context: () => { onlineDevices?: number; preferences?: string } = () => ({}),
  textOnly = false,
): ToolDefinition {
  return {
    name: "mibo_owner_delivery",
    label: "投递到本人私聊",
    executionMode: "sequential",
    description:
      "主动向已绑定的本人私聊投递消息，适合用户指定的通知或重要进展。status 返回可用渠道、在线设备数和已知通知偏好。send 返回平台受理状态，accepted 表示受理，unknown 表示未确认，重复提交可能重复投递。",
    parameters: {
      type: "object",
      required: ["action"],
      properties: {
        action: { type: "string", enum: ["status", "send"] },
        channel: { type: "string", description:"send 的目标渠道 ID" },
        text: { type: "string", description:"消息正文，与 fileId 二选一" },
        fileId: { type: "string", description:"MiBo 私有文件 ID，textOnly=true 时不可用" },
      },
    },
    async execute(call, raw, abort) {
      const active = abort ? AbortSignal.any([abort, signal]) : signal;
      const check = () => {
        active.throwIfAborted();
        guard();
      };
      check();
      const args = request.parse(raw);
      const routes = manager.ownerRoutes(),
        current = manager.ownerBindings();
      const available = [...routes.keys()].filter((id) => !!bindings[id] && bindings[id] === current[id]);
      const result = (value: unknown) => ({
        content: [{ type: "text" as const, text: JSON.stringify(value) }],
        details: {},
      });
      if (args.action === "status") return result({ available, ...context(), textOnly });
      const { channel, fileId, text } = args;
      if (!!fileId === !!text) throw Error("请提供文字或一个私有文件 ID。");
      const send = routes.get(channel);
      if (!send || !available.includes(channel))
        throw Error("该渠道不支持主动投递、连接不可用或原绑定已变更，未发送。");
      if (fileId && textOnly) throw Error("当前后台回报没有私有附件来源。");
      const file = fileId ? await read({ fileId }, active) : undefined;
      check();
      const id = operation(call);
      const receipt = await send(id, text ?? "", active, file);
      return result({ channel, id, ...receipt, name: file?.name, size: file?.bytes.length });
    },
  };
}

// Read just the named Markdown section for isolated follow-up reports. No intent matching.
export function notificationPreferences(markdown: string) {
  const lines = markdown.split(/\r?\n/);
  const start = lines.findIndex((line) => /^#{1,6}\s+通知偏好\s*$/.test(line));
  if (start < 0) return;
  const body = lines.slice(start + 1);
  const end = body.findIndex((line) => /^#{1,6}\s/.test(line));
  return (
    body
      .slice(0, end < 0 ? undefined : end)
      .join("\n")
      .trim() || undefined
  );
}
