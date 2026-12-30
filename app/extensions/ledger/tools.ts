import type { ToolDefinition } from "../../main/services/pi-sdk";
import { type SaveExport, type LedgerStore, schemas, type Action } from "./store";
// Compact SDK declarations share field names with the strict host schemas.

const string = { type: "string" },
  integer = { type: "integer" };
const strings = { type: "array", items: string };
const record = {
  kind: { type: "string", enum: ["expense", "income", "transfer", "refund"] },
  amount: string,
  date: string,
  currency: string,
  note: string,
  category: string,
  account: string,
  toAccount: string,
  originalId: string,
  tags: strings,
  refs: strings,
};
const columns = { ...strings, description: "CSV 明细列，按给定顺序。可选 date、kind、currency、amount、category、note、account、toAccount、tags、id、revision、voided、originalId、refs。" };
const metrics = { ...strings, description: "非 CSV 汇总指标，可选 net、income、balance、expense、refund、transfer、count。" };
const groups = { ...strings, description: "非 CSV 分组维度，可选 category、month、date、account、kind、tag。" };
const target = {
  id: { ...string, description: "目标流水的 id" },
  revision: { ...integer, description: "对应流水的版本号，账单引用中的 v 后数字。版本冲突表示记录已有变更。" },
};
const filters = {
  from: string,
  until: string,
  ids: { ...strings, description: "限定流水 ID。用户从账单选中一笔或多笔时，传所选记录的 id 数组，其他筛选同时生效。" },
  status: { type: "string", enum: ["active", "void", "all"], description: "默认 active。已作废用 void，核对状态变化用 all。" },
  currency: string,
  kind: string,
  tag: string,
  category: string,
  account: string,
  keyword: { ...string, description: "匹配备注、分类、账户或标签" },
  ref: string,
};
const targets = {
  type: "object",
  required: ["targets"],
  properties: {
    targets: { type: "array", items: { type: "object", properties: target, required: ["id", "revision"] } },
  },
};
const params: Record<Action, ToolDefinition["parameters"]> = {
  add: {
    type: "object",
    required: ["entries"],
    properties: {
      entries: { type: "array", items: { type: "object", properties: record, required: ["kind", "amount", "date"] } },
    },
  },
  update: {
    type: "object",
    required: ["changes"],
    properties: {
      changes: {
        type: "array",
        items: {
          type: "object",
          properties: {
            ...target,
            patch: {
              type: "object",
              description: "kind,amount,date,currency,note,category,account,toAccount,originalId,tags[],refs[]",
            },
          },
          required: ["id", "revision", "patch"],
        },
      },
    },
  },
  void: targets,
  restore: targets,
  query: {
    type: "object",
    properties: {
      ...filters,
      limit: integer,
      cursor: integer,
      ascending: { type: "boolean" },
      history: { type: "boolean" },
    },
  },
  summary: {
    type: "object",
    properties: {
      ...filters,
      by: { type: "string", enum: ["category", "month", "date", "account", "kind", "tag"] },
      compare: { type: "object", properties: { from: string, until: string } },
    },
  },
  template: {
    type: "object",
    required: ["action"],
    properties: {
      action: { type: "string", enum: ["list", "save", "delete"] },
      name: string,
      revision: integer,
      settings: {
        type: "object",
        required: ["format"],
        properties: {
          format: { type: "string", enum: ["csv", "json", "text", "html", "png", "pdf"] },
          columns,
          metrics,
          groups,
        },
      },
    },
  },
  export: {
    type: "object",
    properties: {
      ...filters,
      format: { type: "string", enum: ["csv", "json", "text", "html", "png", "pdf"] },
      template: string,
      columns,
      metrics,
      groups,
      version: integer,
    },
  },
};
const descriptions: Record<Action, string> = {
  add: "批量记账并返回记录和小计。金额正数字符串，默认CNY，日期YYYY-MM-DD。转账填双账户，退款可关联originalId，refs为凭证引用。",
  update: "批量修改流水并返回新旧记录。patch省略保留，null清空可选文字，[]清空列表。版本不符整批拒绝。",
  void: "作废流水，保留历史，退出统计。",
  restore: "恢复作废流水并计入统计。",
  query: "查询已有账单的流水及当前版本，默认完整倒序，history含修订。cursor为偏移，next供续读。",
  summary: "分币种汇总和对比。net为扣退款后支出，balance为结余，转账单列。标签可重叠。",
  template: "管理报表模板。list列出配置；save用name、settings和revision(新建0)；delete按名称和版本删除。",
  export:
    "导出账单明细或汇总报表，返回私有 fileId，不发送。默认导出 CSV 明细。template 按名称套用模板，可临时覆盖。version 锁定账本版本。",
};
export function ledgerTools(
  store: LedgerStore,
  runId: string,
  guard: () => void,
  changed: () => void,
  save?: SaveExport,
): ToolDefinition[] {
  return (Object.keys(schemas) as Action[]).map((action) => ({
    name: "ledger_" + action,
    label: "记账 · " + action,
    executionMode: "sequential",
    description:
      descriptions[action] +
      (["query", "summary", "export"].includes(action) ? " 默认有效，日期含from不含until。" : ""),
    parameters: params[action],
    async execute(callId, raw, signal) {
      signal?.throwIfAborted();
      guard();
      const result = await store.run(
        action,
        raw,
        JSON.stringify(["agent", runId, callId]),
        runId,
        save
          ? (name, body) => {
              guard();
              signal?.throwIfAborted();
              return save(name, body, guard);
            }
          : undefined,
      );
      if (["add", "update", "restore", "void"].includes(action)) changed();
      return { content: [{ type: "text", text: JSON.stringify(result) }], details: {} };
    },
  }));
}
