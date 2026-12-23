import type { PreparedRole, TemplateLimits } from "../../shared/agent-templates";
import { profileRevision } from "./tool-registry";

export function prepareWorkScope(profile: "project-work" | "web-research", limits: TemplateLimits = {}): PreparedRole {
  if (profile === "project-work" && limits.disableWeb && !limits.readOnly)
    throw new Error("项目命令无法保证严格离线，请选择只读检查或说明缺口。");
  return { template: null, prompt: "", profile, profileRevision: profileRevision(profile), readOnly: !!limits.readOnly,
    disableWeb: !!limits.disableWeb, designer: false };
}

export function assertBundledRole(role: PreparedRole) {
  if ((role.profile !== "project-work" && role.profile !== "web-research") || role.template !== null ||
      role.prompt !== "" || role.designer !== false || role.profileRevision !== profileRevision(role.profile))
    throw new Error("旧执行配置不能继续运行，请重新派单。");
  prepareWorkScope(role.profile, role);
}

export function sameTemplateHistory(a: PreparedRole, b: PreparedRole) {
  try { assertBundledRole(a); assertBundledRole(b); } catch { return false; }
  return a.profile === b.profile && a.readOnly === b.readOnly && (!a.disableWeb || b.disableWeb);
}
