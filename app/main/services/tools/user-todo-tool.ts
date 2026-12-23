/**
 * todo_user 工具 — 用户待办（.easymint/todos.json）增量管理。
 * 本工具管「用户的跨会话想法/计划清单」——
 * 清单属用户（UI「待办」面板同源共编辑），只允许单条增量操作（add/toggle/update/remove），
 * 禁止全量替换（会抹掉用户手动编辑的内容）。
 */
import type { ToolDefinition } from "../pi-sdk";
import { getDefineToolFn } from "../pi-sdk";
import { broadcast } from "../ipc-broadcast";
import { addTodo, listTodos, removeTodo, toggleTodo, updateTodo } from "../todo-service";

function text(t: string): { content: Array<{ type: "text"; text: string }>; details: unknown } {
  return { content: [{ type: "text" as const, text: t }], details: undefined };
}

/** 操作后统计摘要（含未完成列表——自证结果，用户可直接核对） */
function summarize(projectPath: string, lead: string): string {
  const r = listTodos(projectPath);
  const todos = r.data?.todos ?? [];
  const open = todos.filter((t) => t.status === "open");
  const lines = open.map((t) => `- #${t.id} ${t.title}`).join("\n");
  const tail = todos.length === 0 ? "（清单已空）" : `（未完成 ${open.length}/${todos.length}）`;
  return `${lead} ${tail}\n${lines}`;
}

export async function createUserTodoTool(projectPath: string): Promise<ToolDefinition> {
  const defineTool = await getDefineToolFn(true);
  return defineTool({
    name: "todo_user",
    label: "管理用户待办",
    description:
      "操作项目的用户待办清单（.easymint/todos.json——UI「待办」面板同源，用户跨会话的想法/计划）。"
      + "动作：list（查看）/ add（记录新想法或计划，title 必填、note 补详情）/ toggle（按 id 勾选完成或取消）"
      + "/ remove（按 id 删除）/ update（按 id 改 title/note）。"
      + "一次调用一个动作，单条增量修改——这是用户的清单，禁止全量替换或批量删除。"
      + "调用后前端面板即时同步。",
    promptSnippet: "按项目查询和逐条维护用户待办",
    promptGuidelines: [
      "用户待办跨会话保存，与本次执行进度分开。关闭面板不改变清单内容。",
      "可用 list 按关键词查重或定位条目，增删改以用户指定的内容为准。",
    ],
    parameters: {
      type: "object" as const,
      properties: {
        action: {
          type: "string" as const,
          description: "list：查看全部（含 id，toggle/remove 前先查）；add：新增（title 必填，note 可选）；toggle：按 id 切换完成状态；remove：按 id 删除；update：按 id 修改 title/note",
        },
        query: { type: "string" as const, description: "list 时按标题或备注筛选，不区分大小写；省略返回全部" },
        title: { type: "string" as const, description: "add/update 用：待办内容" },
        note: { type: "string" as const, description: "add/update 用：补充说明（可空）" },
        id: { type: "number" as const, description: "toggle/remove/update 用：清单条目的 id（list 返回）" },
      },
      required: ["action"],
    },
    async execute(_toolCallId: string, params: Record<string, unknown>, _signal: AbortSignal | undefined, _onUpdate: unknown) {
      const action = String(params.action ?? "");
      const id = params.id === undefined ? NaN : Number(params.id);

      if (action === "list") {
        const r = listTodos(projectPath);
        const query = String(params.query ?? "").trim().toLowerCase();
        const todos = (r.data?.todos ?? []).filter(t => !query || t.title.toLowerCase().includes(query) || t.note?.toLowerCase().includes(query));
        if (query && !todos.length) return text("没有匹配的用户待办。");
        const open = todos.filter((t) => t.status === "open");
        const done = todos.length - open.length;
        const lines = todos.map((t) => `- #${t.id} [${t.status === "done" ? "完成" : "未完成"}] ${t.title}${t.note ? `（备注：${t.note}）` : ""}`).join("\n");
        return text(todos.length === 0 ? "用户待办为空（未完成 0/0）" : `${query ? "匹配的" : ""}用户待办（未完成 ${open.length}/${todos.length}，完成 ${done}）：\n${lines}`);
      }

      if (action === "add") {
        const title = String(params.title ?? "").trim();
        if (!title) return text("todo_user add 参数错误：title 必填");
        const r = addTodo(projectPath, { title, note: params.note === undefined ? undefined : String(params.note).trim() });
        if (!r.ok) return text(`todo_user 操作失败：${r.error}`);
        broadcast("todos:changed", { projectPath });
        return text(summarize(projectPath, `已添加待办 #${r.data?.id}：${title}`));
      }

      if (!Number.isInteger(id) || id <= 0) {
        return text(`todo_user ${action} 参数错误：id 必须是正整数（先 list 查看现有待办的 id）`);
      }

      if (action === "toggle") {
        const before = listTodos(projectPath).data?.todos.find((t) => t.id === id);
        const r = toggleTodo(projectPath, id);
        if (!r.ok) return text(`todo_user 操作失败：${r.error}`);
        const nowDone = r.data?.status === "done";
        broadcast("todos:changed", { projectPath });
        return text(summarize(projectPath, `已${nowDone ? "标记完成" : "重新打开"}待办 #${id}：${before?.title ?? ""}`));
      }

      if (action === "remove") {
        const before = listTodos(projectPath).data?.todos.find((t) => t.id === id);
        const r = removeTodo(projectPath, id);
        if (!r.ok) return text(`todo_user 操作失败：${r.error}`);
        broadcast("todos:changed", { projectPath });
        return text(summarize(projectPath, `已删除待办 #${id}：${before?.title ?? ""}`));
      }

      if (action === "update") {
        const title = params.title === undefined ? undefined : String(params.title).trim();
        const note = params.note === undefined ? undefined : String(params.note).trim();
        if (title === undefined && note === undefined) return text("todo_user update 参数错误：需提供 title 或 note");
        const r = updateTodo(projectPath, { id, title, note });
        if (!r.ok) return text(`todo_user 操作失败：${r.error}`);
        broadcast("todos:changed", { projectPath });
        return text(summarize(projectPath, `已更新待办 #${id}：${r.data?.title ?? ""}`));
      }

      return text(`todo_user 参数错误：action 必须是 list/add/toggle/remove/update（收到 ${action}）`);
    },
  });
}
