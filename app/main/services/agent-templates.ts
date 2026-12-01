import { createHash, randomUUID } from "node:crypto";
import type { AgentTemplate, ManagedTemplate, PreparedRole, TemplateCaller, TemplateCard, TemplateInput, TemplateLimits, TemplateRoute, CallableTemplates } from "../../shared/agent-templates";
import { getCallableTemplateDefinitions, getConfiguredTemplates, getConversationConfig, getPromptDefaults, initializePromptConfigurationForStartup, removeConfiguredTemplate, saveConfiguredTemplate } from "./system-prompt-manager";
import { profileFamily, profileRevision } from "./tool-registry";
import { getDefineToolFn } from "./pi-sdk";

export type { AgentTemplate, TemplateInput as AgentTemplateInput } from "../../shared/agent-templates";
export const MINT_TEMPLATE_ID = "mint";
const hash = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
const aliases = new Map([["builder", "default-builder"], ["evaluator", "default-evaluator"]]);
const listeners = new Set<() => void>();

function legacyRole(id: string, name: string, description: string, prompt: string, agentType: string): AgentTemplate {
  return { id, name, description, prompt, agentType, profile: "project-work", callers: ["em"], enabled: true, origin: "builtin", revision: hash([id, prompt]) };
}
function lookup(rows: AgentTemplate[], id: string): AgentTemplate | undefined {
  if (id === "mint-designer") return legacyRole(id, "UI 设计", "旧设计任务兼容", getPromptDefaults().legacyDesigner, "designer");
  return rows.find(row => row.id === id) ?? rows.find(row => row.id === aliases.get(id));
}

export function listTemplates(): AgentTemplate[] {
  const main = getConversationConfig().main;
  return [legacyRole("mint", main.nickname, "主会话助手", main.rules, "mint"), ...getConfiguredTemplates()];
}
export function getTemplate(id: string) { return lookup(getConfiguredTemplates(), id); }

export function callableTemplates(caller: TemplateCaller, route: TemplateRoute = "any"): CallableTemplates {
  const visible = (row: AgentTemplate) => row.enabled && row.callers.includes(caller);
  const matches = (row: AgentTemplate) => route === "any" || profileFamily(row.profile) === route;
  return {
    list() {
      const items: TemplateCard[] = getCallableTemplateDefinitions().filter(row => visible(row) && matches(row))
        .map(({ id, name, description, profile, revision }) => ({ id, name, description, profile, revision }));
      return { revision: hash(items), items };
    },
    resolve(choice, limits = {}) {
      let row: AgentTemplate | undefined;
      if (choice.kind === "template") {
        try { row = lookup(getCallableTemplateDefinitions(), choice.id); }
        catch { return { ok: false, code: "unavailable", message: "执行模板配置不可用，请在设置中检查。" }; }
        if (!row || !visible(row)) return { ok: false, code: "unavailable", message: "指定执行模板不存在或当前不可用，请刷新模板清单。" };
        if (choice.expectedRevision && row.revision !== choice.expectedRevision)
          return { ok: false, code: "revision_conflict", message: "模板版本已变化，请重新查看。" };
      }
      if (row ? !matches(row) : route === "materials") return { ok: false, code: "wrong_route", message: "该模板不适合当前派单入口。" };
      const profile = row?.profile ?? "project-work";
      if (profile === "project-work" && limits.disableWeb && !limits.readOnly) {
        return { ok: false, code: "capability_unavailable", message: "项目命令无法保证严格离线，请按用户要求选择只读检查或说明缺口。" };
      }
      return { ok: true, value: { template: row ? { id: row.id, revision: row.revision } : null, prompt: row?.prompt ?? "",
        profile, profileRevision: profileRevision(profile), readOnly: !!limits.readOnly, disableWeb: !!limits.disableWeb,
        designer: row?.agentType === "designer" && profile === "project-work" } };
    },
  };
}

/** Turn structured catalog errors into the current host's existing failure/receipt path. */
export function prepareTemplate(catalog: CallableTemplates, id?: string, limits?: TemplateLimits): PreparedRole {
  const result = catalog.resolve(id === undefined ? { kind: "general" } : { kind: "template", id }, limits);
  if (!result.ok) throw new Error(result.message);
  return result.value;
}
export function templateCatalogHint(caller: TemplateCaller) {
  try {
    const { revision, items } = callableTemplates(caller).list();
    return JSON.stringify({ revision, roles: items.slice(0, 8).map(({ id, description }) => ({ id, description: description.slice(0, 160) })), total: items.length });
  } catch { return "模板配置暂不可用，可在设置中检查。"; }
}

export function assertTemplateCurrent(caller: TemplateCaller, role: PreparedRole) {
  if (role.profileRevision !== profileRevision(role.profile)) throw new Error("执行能力定义已变化，请重新派单。");
  if (!role.template) {
    if (role.profile !== "project-work" || role.prompt !== "" || role.designer) throw new Error("通用执行快照无效。");
    return;
  }
  const current = prepareTemplate(callableTemplates(caller), role.template.id);
  if (current.template?.id !== role.template.id || current.profile !== role.profile) throw new Error("模板能力已改变，请核对本次执行。");
}
export function watchTemplate(caller: TemplateCaller, role: PreparedRole, revoke: (reason: Error) => void) {
  const check = () => {
    try { assertTemplateCurrent(caller, role); } catch (error) { revoke(error instanceof Error ? error : new Error(String(error))); }
  };
  if (role.template) listeners.add(check);
  check();
  return () => { listeners.delete(check); };
}
export function sameTemplateHistory(a: PreparedRole, b: PreparedRole) {
  return a.template?.id === b.template?.id && a.profile === b.profile && a.profileRevision === b.profileRevision
    && a.prompt === b.prompt && a.designer === b.designer && a.readOnly === b.readOnly && (!a.disableWeb || b.disableWeb);
}
export async function createTemplateListTool(caller: TemplateCaller) {
  const defineTool = await getDefineToolFn();
  const catalog = callableTemplates(caller);
  return defineTool({
    name: "list_agent_templates", label: "查看可调用的角色",
    description: "按需查看本入口可委派的最新角色、用途和能力组合。已知 ID 可直接派单。",
    parameters: { type: "object", properties: { offset: { type: "integer", minimum: 0 } } },
    async execute(_id: string, { offset = 0 }: { offset?: number }) {
      const { revision, items } = catalog.list();
      const start = Math.max(0, Math.trunc(offset)), end = start + 20;
      return { content: [{ type: "text" as const, text: JSON.stringify({ revision, items: items.slice(start, end), nextOffset: end < items.length ? end : undefined }) }], details: {} };
    },
  });
}
function changed<T>(result: T): T { for (const listener of listeners) listener(); return result; }
export function createTemplate(input: TemplateInput): AgentTemplate {
  return changed(saveConfiguredTemplate(randomUUID(), { ...input, agentType: input.agentType ?? "custom" }));
}
export function updateTemplate(id: string, input: Partial<TemplateInput>, revision?: string): AgentTemplate {
  if (id === "mint" || id === "mint-designer") throw new Error("请在主对话设置中修改");
  const before = getTemplate(id);
  if (!before) throw new Error("模板不存在");
  return changed(saveConfiguredTemplate(before.id, input, revision ?? before.revision));
}
export function deleteTemplate(id: string, revision?: string): void {
  if (id === "mint" || id === "mint-designer") throw new Error("系统内置模板不可删除");
  const before = getTemplate(id);
  if (!before || before.origin === "builtin") throw new Error("系统内置模板不可删除或模板不存在");
  changed(removeConfiguredTemplate(before.id, false, revision ?? before.revision));
}
export function restoreTemplate(id: string, revision?: string): AgentTemplate {
  const before = getTemplate(id);
  if (!before || before.origin !== "builtin" || id === "mint-designer") throw new Error("该模板不支持恢复");
  return changed(removeConfiguredTemplate(before.id, true, revision ?? before.revision)!);
}
function managed(row: AgentTemplate): ManagedTemplate {
  const builtin = row.origin === "builtin";
  const baseline = builtin ? getPromptDefaults().templates.find(t => t.id === row.id) : undefined;
  return { ...row, editableFields: builtin ? ["prompt", "callers", "enabled"] : ["name", "description", "prompt", "profile", "callers", "enabled"],
    availableCallers: baseline?.callers ?? ["em", "mintbot"], canRemove: !builtin, canRestorePrompt: builtin };
}

export const templateAdmin = {
  list: () => getConfiguredTemplates().map(managed),
  get(id: string) {
    const row = getConfiguredTemplates().find(t => t.id === id);
    if (!row) throw new Error("模板不存在");
    return managed(row);
  },
  create: (input: TemplateInput) => managed(createTemplate(input)),
  update: (id: string, patch: Partial<TemplateInput>, revision: string) => managed(updateTemplate(id, patch, revision)),
  remove: deleteTemplate,
  restorePrompt: (id: string, revision: string) => managed(restoreTemplate(id, revision)),
};
/** 显式启动迁移；读取模板和配置接口本身保持只读。 */
export function seedDefaults(): string | undefined { return initializePromptConfigurationForStartup(); }

// ═══════════════════════════════════════════════════════════════════════════════
// Escalation protocol — cross-Agent communication
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Escalation file format (.easymint/escalation.json).
 * Builder/Evaluator write this when blocked. Mint reads it and reports to user.
 */
export interface Escalation {
  type: "escalation";
  from: string;        // Agent name
  taskId: string;       // task.json task id
  reason: string;       // human-readable reason
  details: string;      // detailed error / context
  options: string[];    // suggested actions, e.g. ["重试", "跳过", "人工介入"]
  timestamp: number;
}

/**
 * Decision file format (.easymint/decision.json).
 * Mint writes this after user makes a decision, then Mint continues task execution.
 */
export interface Decision {
  taskId: string;
  action: "retry" | "skip" | "abort";
  reason?: string;
  timestamp: number;
}
