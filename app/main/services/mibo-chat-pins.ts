import { z } from "zod";
import type { ToolDefinition } from "./pi-sdk";
import { result as toolResult, type DefineTool } from "./mibo-agents/tools";
import type { MintBotInputs } from "./mintbot-inputs";
import type { MintBotTimeline } from "./mintbot-timeline";
import type { BotHost } from "./mintbot-lifecycle";
import { pinChecklistItemInputSchema } from "../../shared/pin-checklist";
import type { MintBotPinEdge } from "../../shared/mintbot";

interface PinContext {
  inputs: MintBotInputs;
  timeline: MintBotTimeline;
  generation: string;
  notify: () => void;
}
const checklistTexts = z.array(pinChecklistItemInputSchema).min(1).max(32);
const edgeSchema = z.enum(["left", "right"]);
export function registerPinHandlers(
  ipcMain: Pick<BotHost, "handle">,
  ctx: PinContext & { chatClient: (event: Electron.IpcMainInvokeEvent) => void },
) {
  const { inputs, timeline, generation, notify, chatClient } = ctx;
  ipcMain.handle("mintbot:set-pin-checklist", async (event, raw: unknown) => {
    chatClient(event);
    const args = z
      .union([
        z.object({ generation: z.string(), ref: z.string().min(1).max(1024), items: checklistTexts }).strict(),
        z.object({ generation: z.string(), id: z.uuid(), remove: z.literal(true) }).strict(),
      ])
      .parse(raw);
    if (args.generation !== generation) throw new Error("清单不属于当前对话。");
    if ("remove" in args) {
      if (!inputs.removePinChecklist(args.id)) throw new Error("未找到该清单。");
    } else {
      if (!(await timeline.pinTarget(args.ref))) throw new Error("请选择本对话的助手回复。");
      chatClient(event);
      inputs.addPinChecklist(args.ref, args.items);
    }
    notify();
    return true;
  });
  ipcMain.handle("mintbot:set-pin-check-item", (event, raw: unknown) => {
    chatClient(event);
    const args = z
      .object({
        generation: z.string(),
        id: z.uuid(),
        itemId: z.uuid(),
        checked: z.boolean(),
        returnReceipt: z.literal(true).optional(),
      })
      .strict()
      .parse(raw);
    const result =
      args.generation === generation &&
      (args.returnReceipt
        ? inputs.setPinItemWithReceipt(args.id, args.itemId, args.checked)
        : inputs.setPinItem(args.id, args.itemId, args.checked));
    if (!result) throw new Error("清单或条目不在当前对话中。");
    if (result === true || result.changed) notify();
    return result;
  });
  async function setChatPin(
    gen: string,
    ref: string,
    pinned: boolean,
    guard: () => void,
    edge?: import("../../shared/mintbot").MintBotPinEdge,
  ) {
    guard();
    if (gen !== generation || !(await timeline.pinTarget(ref))) throw new Error("只能钉住当前 MiBo 对话中的助手回复。");
    guard();
    inputs.setPin(ref, pinned, edge);
    notify();
    return true;
  }
  ipcMain.handle("mintbot:set-pin", async (event, raw: unknown) => {
    chatClient(event);
    const {
      generation: gen,
      ref,
      pinned,
    } = z
      .object({ generation: z.string(), ref: z.string().min(1).max(1024), pinned: z.boolean() })
      .strict()
      .parse(raw);
    return setChatPin(gen, ref, pinned, () => chatClient(event));
  });

  return setChatPin;
}

export function createPinTools(
  defineTool: DefineTool,
  ctx: PinContext & {
    setChatPin: ReturnType<typeof registerPinHandlers>;
    guard: () => void;
    finalOnly: boolean;
    stageChecklist: (items: string[], edge?: MintBotPinEdge) => void;
    stagePin: (pinned: boolean, edge?: MintBotPinEdge) => void;
  },
): ToolDefinition[] {
  const { inputs, timeline, generation, notify, setChatPin, guard, finalOnly } = ctx;
  return [
    defineTool({
      name: "chat_confirmation_checklist",
      label: "聊天确认清单",
      description:
        "在当前聊天钉住需用户确认或实测的清单。list 返回清单与条目 ID，create 创建，check 更新单项，remove 取消整张清单。勾选不代表操作授权。",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["list", "create", "check", "remove"] },
          ref: { description: "本轮助手回复的引用，省略则随最终答复发布", type: "string" },
          id: { description: "check 或 remove 的清单 ID", type: "string" },
          itemId: { description: "check 的条目 ID", type: "string" },
          checked: { type: "boolean" },
          items: { description: "create 的短条目列表", type: "array", items: { type: "string" } },
          edge: { description: "新清单贴边收起的位置，默认展开", type: "string", enum: ["left", "right"] },
        },
        required: ["action"],
        additionalProperties: false,
      },
      async execute(_id, raw) {
        const args = z
          .discriminatedUnion("action", [
            z.object({ action: z.literal("list") }).strict(),
            z
              .object({
                action: z.literal("create"),
                ref: z.string().min(1).max(1024).optional(),
                items: checklistTexts,
                edge: edgeSchema.optional(),
              })
              .strict(),
            z.object({ action: z.literal("check"), id: z.uuid(), itemId: z.uuid(), checked: z.boolean() }).strict(),
            z.object({ action: z.literal("remove"), id: z.uuid() }).strict(),
          ])
          .parse(raw);
        guard();
        if (finalOnly && !(args.action === "create" && !args.ref))
          throw new Error("本次任务回报只能为自己的最终回复附上确认清单。");
        if (args.action === "list") return toolResult({ checklists: inputs.pinChecklists() });
        if (args.action === "create" && !args.ref) {
          ctx.stageChecklist(args.items, args.edge);
          return toolResult({ pendingFinal: true });
        }
        if (args.action === "create") {
          if (!(await timeline.pinTarget(args.ref!))) throw new Error("请选择本对话的助手回复。");
          guard();
          const id = inputs.addPinChecklist(args.ref!, args.items, args.edge);
          notify();
          return toolResult({ id });
        }
        const ok =
          args.action === "remove"
            ? inputs.removePinChecklist(args.id)
            : inputs.setPinItem(args.id, args.itemId, args.checked);
        if (!ok) throw new Error("清单或条目不在当前对话中。");
        notify();
        return toolResult({ ok });
      },
    }),
    defineTool({
      name: "pin_chat_reply",
      label: "钉住聊天回复",
      description:
        "钉住当前 MiBo 聊天里自己的回复，适合保留长报告或待确认事项。已有回复传完整 ref，省略则钉住本轮最终答复。pinned=false 取消，edge=left/right 让新标签贴边收起，默认展开。",
      parameters: {
        type: "object",
        properties: {
          ref: { type: "string" },
          pinned: { type: "boolean" },
          edge: { type: "string", enum: ["left", "right"] },
        },
        additionalProperties: false,
      },
      async execute(_id, raw) {
        const { ref, pinned, edge } = z
          .object({
            ref: z.string().min(1).max(1024).optional(),
            pinned: z.boolean().default(true),
            edge: edgeSchema.optional(),
          })
          .strict()
          .parse(raw);
        guard();
        if (finalOnly && ref) throw new Error("本次任务回报只能钉住自己的最终回复。");
        if (!ref) {
          ctx.stagePin(pinned, edge);
          return toolResult({ pendingFinal: pinned });
        }
        await setChatPin(generation, ref, pinned, guard, edge);
        return toolResult({ ref, pinned });
      },
    }),
  ];
}
