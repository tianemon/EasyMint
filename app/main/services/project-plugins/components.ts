import { z } from "zod";
import type { Project } from "../mibo-packages/schema";
import type { CardNode, CardItem } from "../../../shared/project-plugins";

export const primitive = {
  column: "垂直排列 children",
  row: "横向排列 children，窄屏换行",
  text: "显示 text 正文",
  metric: "title 指标名、text 数值",
  bars: "items 按 value 绘制横条图",
  list: "展示 items 列表",
  checklist: "多选列表，id 是提交字段名",
  input: "文本输入框，id 是提交字段名",
  button: "title 按钮名，action=submit 将 fields 中的输入交给 Mint，或调用组件已声明的动作",
};
export const basicContract = {
  node: "{type,id?,title?,text?,placeholder?,items?,children?,action?,fields?}，属性也可放在 props",
  items: "[{id,label,detail?,value?}]，或 bind.items={ref} 引用本会话数据。ref=changes 表示最近有记录的文件变更",
  submit:
    "仅提交用户选择的字段。使用唯一 id，button.fields 是字段名数组。checklist 可用 groupBy=folder 或 detail 分组。",
};
export const examples = {
  column: { type: "column", children: [{ type: "text", text: "概览" }] },
  row: { type: "row", children: [{ type: "metric", title: "成功", text: "6" }] },
  text: { type: "text", text: "说明" },
  metric: { type: "metric", title: "成功", text: "6" },
  bars: { type: "bars", items: [{ id: "pass", label: "成功", value: 6 }] },
  list: { type: "list", items: [{ id: "doc", label: "使用说明" }] },
  checklist: { type: "checklist", id: "targets", items: [{ id: "ui", label: "界面" }] },
  input: { type: "input", id: "message", placeholder: "补充要求" },
  button: { type: "button", title: "交给 Mint", action: "submit" },
} satisfies Record<keyof typeof primitive, CardNode>;
export const changesExample = {
  type: "column",
  title: "选择需要复核的文件",
  children: [
    { type: "checklist", id: "files", groupBy: "folder", bind: { items: "turn" } },
    { type: "input", id: "comment", placeholder: "补充要求" },
    { type: "button", title: "交给 Mint 复核", action: "submit", fields: ["files", "comment"] },
  ],
};
const key = z
  .string()
  .trim()
  .min(1)
  .refine((k) => !["__proto__", "constructor", "prototype"].includes(k));
const item = z.strictObject({
  id: key,
  label: z.string(),
  detail: z.string().optional(),
  value: z.number().optional(),
});
export const items = z
  .array(item)
  .refine((rows) => new Set(rows.map((r) => r.id)).size === rows.length, "选项 id 重复");
const node = z.strictObject({
  type: z.enum(Object.keys(primitive) as (keyof typeof primitive)[]),
  id: key.optional(),
  title: z.string().optional(),
  text: z.string().optional(),
  placeholder: z.string().optional(),
  items: items.optional(),
  groupBy: z.enum(["folder", "detail"]).optional(),
  action: key.optional(),
  fields: z.array(key).optional(),
  children: z.array(z.unknown()).optional(),
});
const record = z.record(z.string(), z.unknown());
export type Definition = NonNullable<Project["manifest"]["components"]>[number];
export function componentId(pkg: string, c: Definition) {
  return pkg + "/" + c.id + "@" + c.version.split(".")[0];
}
export type Resolved = { id: string; definition: Definition; template: unknown };
type Resolve = (type: string, parent?: Resolved) => Resolved;
export function renderTree(
  raw: unknown,
  resolve: Resolve,
  data: (ref: string) => { items: CardItem[]; ref: string },
  bindAction: (c: Resolved, operation: string) => string,
) {
  const inputs = new Set<string>(),
    buttons: CardNode[] = [];
  function expand(value: unknown, stack: Resolved[], bindings: Record<string, unknown>): CardNode {
    const spec = record.parse(value);
    const type = key.parse(spec.type);
    let props = record.parse(spec.props ?? {});
    const bind = record.parse(spec.bind ?? {});
    if (!Object.hasOwn(primitive, type)) {
      const found = resolve(type, stack.at(-1));
      if (stack.some((x) => x.id === found.id)) throw Error("组件循环引用：" + found.id);
      const schema = found.definition.props;
      if (schema) props = record.parse(z.fromJSONSchema(schema).parse(props));
      if (type === "core/changes@1") {
        const { turnId } = z.strictObject({ turnId: key.optional() }).parse(props);
        bind.turn = { ref: turnId ? "changes/" + turnId : "changes" };
      }
      const substitute = (x: unknown): unknown => {
        if (Array.isArray(x)) return x.map(substitute);
        if (x && typeof x === "object") {
          if ("prop" in x && typeof x.prop === "string" && Object.keys(x).length === 1)
            return Object.hasOwn(props, x.prop) ? props[x.prop] : undefined;
          return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, substitute(v)]));
        }
        return x;
      };
      return expand(substitute(found.template), [...stack, found], { ...bindings, ...bind });
    }
    const fields = { ...props, ...spec };
    delete fields.props;
    delete fields.bind;
    const source = bind.items;
    let dataRef: string | undefined;
    if (source !== undefined) {
      const ref = typeof source === "string" ? bindings[source] : source;
      if (!ref) throw Error("缺少绑定 " + String(source));
      const resolved = data(z.strictObject({ ref: key }).parse(ref).ref);
      fields.items = resolved.items;
      dataRef = resolved.ref;
    }
    const { children, ...rest } = node.parse(fields);
    const n: CardNode = rest;
    if (dataRef) n.dataRef = dataRef;
    if (children) n.children = children.map((child) => expand(child, stack, bindings));
    if (n.type === "input" || n.type === "checklist") {
      if (!n.id || inputs.has(n.id)) throw Error("输入组件需要唯一 id：" + String(n.id));
      inputs.add(n.id);
    }
    if (n.type !== "button" && (n.action || n.fields)) throw Error("动作与字段只能由按钮提交");
    if (n.type === "button") {
      if (!n.title) throw Error("按钮需要 title");
      if (n.action !== "submit") {
        const owner = stack.at(-1),
          actions = owner?.definition.actions;
        if (!n.action || !owner || !actions || !Object.hasOwn(actions, n.action)) throw Error("未登记的组件动作");
        n.action = bindAction(owner, actions[n.action]);
      }
      buttons.push(n);
    }
    return n;
  }
  const root = expand(raw, [], {});
  for (const button of buttons) {
    button.fields ??= [...inputs];
    for (const id of button.fields) if (!inputs.has(id)) throw Error("找不到输入字段：" + id);
  }
  return root;
}

// Definitions are inert JSON. Resolve local cycles before publishing a new install.
export function checkComponents(project: Project) {
  const m = project.manifest;
  const seen = new Set<string>();
  function visit(c: Definition) {
    if (seen.has(c.id)) throw Error("组件循环引用：" + c.id);
    if (Object.hasOwn(primitive, c.id)) throw Error("组件 ID 与基础组件冲突：" + c.id);
    seen.add(c.id);
    function check(raw: unknown) {
      const spec = record.parse(raw),
        type = key.parse(spec.type);
      if (!Object.hasOwn(primitive, type)) {
        const local = m.components?.find((x) => x.id === type || componentId(m.id, x) === type);
        if (!local) throw Error("复合模板只能引用包内组件或基础组件：" + type);
        visit(local);
      }
      const props = record.parse(spec.props ?? {});
      const action = spec.action ?? props.action;
      if ((type === "input" || type === "checklist") && !spec.id && !props.id) throw Error("输入组件缺少 id");
      if (type === "button" && !spec.title && !props.title) throw Error("按钮缺少 title");
      if (type === "button" && action !== "submit" && (!c.actions || !Object.hasOwn(c.actions, key.parse(action))))
        throw Error("未登记的按钮操作");
      if (spec.children !== undefined) z.array(z.unknown()).parse(spec.children).forEach(check);
    }
    check(JSON.parse(project.files[c.entry]));
    seen.delete(c.id);
  }
  m.components?.forEach(visit);
}
