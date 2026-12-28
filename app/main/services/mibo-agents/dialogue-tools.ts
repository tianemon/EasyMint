import { z } from "zod";
import { THINKING_ORDER } from "../../../shared/thinking-levels";
import type { ToolDefinition } from "../pi-sdk";
import { deliverySchema, type Actor, type Letter, type Peer } from "./store";
import type { DialogueRuntime } from "./runtime";
import { page, range, tool } from "./tools";

const id = z.uuid();
function publicMessage(m: Letter) {
  const { clientId: _clientId, requestId: _requestId, ...publicFields } = m;
  return publicFields;
}
export interface DialogueBindings {
  dialogues: DialogueRuntime;
  actor: Actor;
  runId: string;
  plans: (id: string) => string[];
  resolveSettings: (requested: Actor["settings"]) => Promise<Actor["settings"]>;
  latestWork: () => Map<string, string>;
  profile: () => { name: string; settings: Actor["settings"] };
  models: () => Promise<{ provider: string; id: string; thinking: readonly string[] }[]>;
}
export function dialogueTools(
  { dialogues: rt, actor, runId: run, plans, resolveSettings, latestWork, profile, models }: DialogueBindings,
  guard: () => void,
): ToolDefinition[] {
  const { store, main } = rt;
  const check = () => {
    guard();
    rt.check(actor);
  };
  const op = (call: string) => JSON.stringify([actor.sessionId, run, call]);
  const row = (p: Peer, counts?: Map<string, number>, work?: Map<string, string>) => {
    const { settings, ...meta } = p;
    return {
      ...meta,
      ...settings,
      summary: p.summary ?? (work ?? latestWork()).get(p.sessionId),
      active: rt.busy(p.sessionId),
      queued: (counts ?? store.pendingCounts()).get(p.sessionId) ?? 0,
    };
  };
  const self = () => {
    const identity = profile();
    return {
      sessionId: main,
      name: identity.name,
      ...(actor.sessionId === main ? actor.settings : identity.settings),
      summary: undefined,
      userChannel: true,
      state: "active",
      active: rt.busy(main),
    };
  };
  const visible = (m: Letter) =>
    publicMessage(m.to === actor.sessionId || actor.sessionId === main ? m : { ...m, result: undefined });
  const mail = (sessionId: string) => {
    if (actor.sessionId !== main && actor.sessionId !== sessionId) throw Error("只能查自己的收发记录。");
    return store.messages(sessionId);
  };
  return [
    tool(
      "list_agents",
      "会话池",
      "列出会话地址、工作摘要、最近活动和用量，不启动推理。query 匹配名称或摘要，state 筛选会话状态，active 筛选是否正在运行。",
      z.strictObject({
        query: z.string().optional(),
        state: z.enum(["active", "paused", "closed"]).optional(),
        active: z.boolean().optional(),
        ...range,
      }),
      check,
      (a) => {
        const counts = store.pendingCounts(),
          work = latestWork();
        return {
          self: actor.sessionId,
          ...page(
            [{ ...self(), queued: counts.get(main) ?? 0 }, ...store.peers().map((p) => row(p, counts, work))].filter(
              (p) =>
                (!a.query || p.name.includes(a.query) || p.summary?.includes(a.query)) &&
                (!a.state || p.state === a.state) &&
                (a.active === undefined || a.active === p.active),
            ),
            a,
          ),
        };
      },
    ),
    tool(
      "get_agent",
      "查看会话",
      "省略 sessionId 查询自己。返回会话状态、最近用量和主会话地址。includeModels=true 附主机当前可用模型的 provider、id 和思考档位。",
      z.strictObject({ sessionId: id.optional(), includeModels: z.boolean().optional() }),
      check,
      async ({ sessionId = actor.sessionId, includeModels }) => {
        const available = includeModels ? await models() : undefined;
        check();
        if (sessionId === main) return { ...self(), main, scheduleIds: plans(main), models: available };
        const p = store.peer(sessionId);
        if (!p) throw Error("找不到会话。");
        return { ...row(p), main, scheduleIds: plans(sessionId), models: available };
      },
    ),
    tool(
      "create_agent",
      "创建通用会话",
      "创建独立空白会话，返回 sessionId 和模型设置。省略的设置继承当前会话，不复制历史、不启动推理。",
      z.strictObject({
        name: z.string().trim().min(1).optional(),
        summary: z.string().optional().describe("会话用途或工作摘要，不作为首条消息发送"),
        model: z.strictObject({ provider: z.string().min(1), id: z.string().min(1) }).optional(),
        thinking: z.enum(THINKING_ORDER).optional(),
      }),
      check,
      async (a, call) => {
        const settings =
          a.model || a.thinking
            ? await resolveSettings({
                model: a.model ?? actor.settings.model,
                thinking: a.thinking ?? actor.settings.thinking,
              })
            : actor.settings;
        check();
        return row(store.create(op(call), actor, a.name, settings, a.summary));
      },
    ),
    tool(
      "manage_agent",
      "管理会话",
      "创建者或 MiBo 可凭当前 revision 改名、更新工作摘要（describe）、暂停、恢复或关闭会话。暂停后仍可收信，关闭保留历史。",
      z.strictObject({
        sessionId: id,
        revision: z.int().positive(),
        action: z.enum(["rename", "describe", "pause", "resume", "close"]),
        summary: z.string().optional(),
        name: z.string().trim().min(1).optional(),
      }),
      check,
      (a, call) => {
        const p = store.peer(a.sessionId);
        if (actor.sessionId !== main && p?.creatorSessionId !== actor.sessionId)
          throw Error("只有创建者或 MiBo 能管理此会话。");
        const changed = store.manage(op(call), a, a.action === "close" && plans(a.sessionId).length > 0);
        rt.refresh();
        return row(changed);
      },
    ),
    tool(
      "send_message",
      "会话间发信",
      "向指定会话发消息，text 和 refs 至少提供一项。返回消息 ID 和接收状态。普通回答不会自动发给对方。",
      z.strictObject({
        to: id.describe("目标 sessionId"),
        text: z.string().optional(),
        refs: z.array(z.string().min(1)).optional().describe("已有路径、资源 ID 或 URL，只传位置，不复制正文或授权"),
        delivery: deliverySchema
          .default("steer")
          .describe(
            "默认 steer，空闲即唤醒、忙时尽早引导。prompt 另起一次运行，followUp 待当前工具链收尾，context 静默补充，nextTurn 等下一次新运行。",
          ),
        replyTo: id.optional().describe("关联的来信 ID"),
        taskId: id.optional().describe("关联这次工作的任务 ID，便于接收会话沿用同一份任务记录"),
      }),
      check,
      (a, call) => {
        if (!a.text?.trim() && !a.refs?.length) throw Error("请提供消息正文或资料位置。");
        const { messageId, state, delivery, to, acceptedAt } = rt.send(op(call), actor, { ...a, text: a.text ?? "" });
        return { messageId, state, delivery, to, acceptedAt };
      },
    ),
    tool(
      "read_messages",
      "查询消息",
      "查看自己与其他会话的收发记录及投递结果。可按消息、对方、回复目标或任务查询。offset 和 limit 可选。",
      z.strictObject({
        messageId: id.optional(),
        from: id.optional(),
        to: id.optional(),
        replyTo: id.optional(),
        taskId: id.optional(),
        direction: z.enum(["in", "out", "both"]).optional(),
        ...range,
      }),
      check,
      (a) =>
        page(
          mail(actor.sessionId)
            .filter(
              (m) =>
                (!a.messageId || m.messageId === a.messageId) &&
                (!a.from || m.from === a.from) &&
                (!a.to || m.to === a.to) &&
                (!a.taskId || m.taskId === a.taskId) &&
                (!a.replyTo || m.replyTo === a.replyTo) &&
                (a.direction !== "in" || m.to === actor.sessionId) &&
                (a.direction !== "out" || m.from === actor.sessionId),
            )
            .map(visible),
          a,
        ),
    ),
    tool(
      "read_history",
      "查会话工作记录",
      "按 sessionId 读取通用会话收到的消息与对应结果，不唤醒模型。可选 query、runId、offset、limit。",
      z.strictObject({ sessionId: id, query: z.string().optional(), runId: id.optional(), ...range }),
      check,
      (a) =>
        page(
          mail(a.sessionId)
            .filter(
              (m) =>
                m.to === a.sessionId &&
                (!a.runId || a.runId === m.runId) &&
                (!a.query || m.text.includes(a.query) || m.result?.includes(a.query)),
            )
            .map(visible),
          a,
        ),
    ),
    tool(
      "read_runs",
      "查询会话执行",
      "查消息对应的实际执行和可见结果，可按会话、运行、消息、任务、定时计划或触发记录 ID 查询。",
      z.strictObject({
        sessionId: id.optional(),
        messageId: id.optional(),
        runId: id.optional(),
        scheduleId: id.optional(),
        occurrenceId: id.optional(),
        taskId: id.optional(),
        ...range,
      }),
      check,
      (a) =>
        page(
          mail(a.sessionId ?? actor.sessionId)
            .filter(
              (m) =>
                m.runId &&
                (!a.scheduleId || m.scheduleId === a.scheduleId) &&
                (!a.occurrenceId || m.occurrenceId === a.occurrenceId) &&
                (!a.runId || m.runId === a.runId) &&
                (!a.messageId || m.messageId === a.messageId) &&
                (!a.taskId || m.taskId === a.taskId),
            )
            .map(visible),
          a,
        ),
    ),
    tool(
      "stop_run",
      "停止会话执行",
      "请求停止指定通用会话本次执行。已经提交的动作不会回滚。",
      z.strictObject({ runId: id }),
      check,
      (a) => rt.stopRun(actor.sessionId, a.runId),
    ),
  ];
}
