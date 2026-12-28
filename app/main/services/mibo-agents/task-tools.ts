import { z } from "zod";
import type { ToolDefinition } from "../pi-sdk";
import type { MintBotTaskRun } from "../../../shared/mintbot";
import { type MainWorkSource, type MintBotHandoff, taskLabel } from "../mintbot-handoff";
import type { Actor } from "./store";
import { result as toolResult, type DefineTool } from "./tools";

// Writing the task ledger and sending a message remain independent actions.
export function createDialogueTaskTools(
  defineTool: DefineTool,
  ctx: {
    generation: string;
    requestId: string;
    originId: string;
    foreground?: () => MainWorkSource & { through: number };
    actor: Actor;
    deliveryId: (owner: string, operation: string) => string;
    ledger: MintBotHandoff;
    latest: (id: string) => MintBotTaskRun | undefined;
    observe: (task: MintBotTaskRun) => void;
    privateGuard: () => void;
    linkCreated?: (id: string) => void;
  },
) {
  const {
    generation,
    requestId,
    actor: dialogueActor,
    deliveryId,
    ledger,
    latest,
    observe,
    privateGuard,
  } = ctx;
  const taskRefs = z.array(z.string().min(1)).optional();
  const taskRefsField = {
    type: "array",
    items: { type: "string" },
    description: "可直接定位的文件路径、已有资源 ID 或 URL。",
  };
  const changeDialogueTask = (
    callId: string,
    input: {
      action: Parameters<MintBotHandoff["dialogueTask"]>[0]["action"];
      taskId: string;
      runId?: string;
      title?: string;
      text: string;
      refs?: string[];
    },
  ) => {
    privateGuard();
    const updated = ledger.dialogueTask({
      ...input,
      operation: deliveryId(requestId, "dialogue-task/" + callId),
      requestId: ctx.originId,
      sessionId: dialogueActor.sessionId,
      executionId: requestId,
      main: generation,
      foreground: ctx.foreground?.(),
    });
    const current = latest(updated.id);
    if (current) observe(current);
    if (input.action === "create") ctx.linkCreated?.(updated.id);
    return toolResult({
      ...taskLabel(updated),
      taskId: updated.id,
      runId: updated.runId,
      sessionId: updated.sessionId,
      paused: updated.paused,
    });
  };
  const create: ToolDefinition = defineTool({
    name: "create_task",
    label: "登记任务",
    executionMode: "sequential",
    description: "在 MiBo 任务列表登记需要持续操作或跟进的工作，返回 taskId 和本轮 runId。已有同一目标时沿用原任务。登记本身不启动执行。",
    parameters: {
      type: "object",
      properties: {
        title: { description: "任务列表中的短标题", type: "string" },
        goal: { description: "要达成的具体结果", type: "string" },
        refs: taskRefsField,
      },
      required: ["title", "goal"],
      additionalProperties: false,
    },
    async execute(callId, raw) {
      const { title, goal, refs } = z
        .strictObject({ title: z.string().trim().min(1), goal: z.string().min(1), refs: taskRefs })
        .parse(raw);
      return changeDialogueTask(callId, {
        action: "create",
        taskId: deliveryId(requestId, "task/" + callId),
        title,
        text: goal,
        refs,
      });
    },
  });
  function update(
    _id: string,
    taskId: string,
    input: { action: string; runId?: string; refs?: string[]; text?: string },
  ) {
    const action = z.enum(["progress", "note", "continue", "stop", "complete", "fail", "wait", "pause", "resume"]).parse(input.action);
    return changeDialogueTask(_id, {
      action,
      taskId,
      runId: input.runId,
      refs: input.refs,
      text: action === "stop" ? (input.text ?? "已停止") : action === "pause" ? (input.text ?? "已暂停")
        : action === "resume" ? (input.text ?? "已恢复") : z.string().min(1).parse(input.text),
    });
  }

  return { create, update, refs: taskRefs, refsField: taskRefsField };
}
