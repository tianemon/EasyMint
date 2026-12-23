import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { bindProjectDirectory, sameProjectDirectory } from "./project-directory";
import { isWithin } from "./permission/access-policy";
import { resolvePiReadTarget } from "./pi-sdk";
import type { PreparedRole, TemplateCaller, TemplateProfile } from "../../shared/agent-templates";
import { permissionService, readonlyDenyReason, type CanUseToolOptions, type PermissionResult } from "./permission/agent-permission-service";

const projectTools = ["read", "ls", "grep", "find", "write", "edit", "bash", "powershell", "stop_shell"];
const webTools = ["web_search", "web_fetch"];
// Old stored role revisions include these names. Memory is now admitted per execution.
const legacyKnowledgeNames = ["memory", "experience"];
const designTool = "set_project_design";
const profiles = {
  "web-research": { family: "materials", tools: [...webTools,"read_material","save_report","project_session_read"], extensions: false },
  "project-read": { family: "project", tools: ["read", "ls"], extensions: false },
  "project-work": { family: "project", tools: projectTools, extensions: true },
} as const;

export function profileRevision(profile: TemplateProfile) {
  if (!Object.hasOwn(profiles, profile)) throw new Error("未知的角色能力组合。");
  return createHash("sha256").update(JSON.stringify([2, profile, profiles[profile], webTools, legacyKnowledgeNames, designTool])).digest("hex");
}

export function profileFamily(profile: TemplateProfile) { return profiles[profile].family; }

export function effectiveProfile(role: PreparedRole, permissionMode?: string): TemplateProfile {
  return role.profile === "project-work" && (role.readOnly || permissionMode === "readonly") ? "project-read" : role.profile;
}

export function workerLoadout(caller: TemplateCaller, role: PreparedRole, permissionMode?: string) {
  const profile = effectiveProfile(role, permissionMode);
  const descriptor = profiles[profile];
  const names = new Set<string>(descriptor.tools);
  if (role.memory?.scopes.length) names.add("memory");
  // Only the desktop child journal can supply authorized attachment text.
  if (caller === "em" && descriptor.family === "project") names.add("read_subagent_document");
  if (caller === "em" && profile === "project-work") {
    names.add(designTool);
    names.add("use_skill");
    if (!role.disableWeb) { names.add("show_prototype"); names.add("browser"); for (const name of webTools) names.add(name); }
  }
  if (caller === "mintbot" && profile === "project-work") for (const name of webTools) names.add(name);
  if (role.disableWeb || role.readOnly || permissionMode === "readonly") for (const name of webTools) names.delete(name);
  if (role.readOnly || permissionMode === "readonly") names.delete("save_report");
  return {
    profile, names, external: caller === "em" && descriptor.extensions, materials: descriptor.family === "materials",
    allows(name: string, input: Record<string, unknown>) {
      if (!names.has(name)) return false;
      if (name === "memory") return input.action === "read" && (input.scope === undefined || role.memory?.scopes.some(scope => scope === input.scope) === true);
      return profile !== "project-read" || !readonlyDenyReason(name, input);
    },
  };
}


type Authorize = (name: string, input: Record<string, unknown>, context: CanUseToolOptions) => Promise<PermissionResult>;

export function bindWorkerToolset(host: {
  caller: TemplateCaller; role: PreparedRole; cwd: string; owner: string;
  getMode: () => string; check: () => void; authorize?: Authorize;
}) {
  host.check();
  if (!host.authorize) throw new Error("执行 Agent 缺少宿主权限检查。");
  const authorize: Authorize = host.authorize;
  const initial = workerLoadout(host.caller, host.role, host.getMode());
  const directory = initial.materials ? undefined : bindProjectDirectory(host.cwd);
  const returnTool = host.caller === "mintbot" ? "report_to_parent" : "yield";
  const readonly = permissionService.createCanUseTool(host.owner, host.cwd, undefined, () => "readonly");
  function canUse(external: boolean): Authorize {
    return async (name, input, context) => {
      const permitted = () => {
        host.check();
        if (directory && !sameProjectDirectory(directory, bindProjectDirectory(host.cwd))) return false;
        context.signal.throwIfAborted();
        const live = workerLoadout(host.caller, host.role, host.getMode());
        return external ? initial.external && live.external && !["yield", "report_to_parent", "task", "subagent", "create_agent_template", "memory"].includes(name.toLowerCase())
          : name === returnTool || initial.allows(name, input) && live.allows(name, input);
      };
      const denied = { behavior: "deny" as const, message: "该工具不在本次角色的工作范围内。" };
      if (!permitted()) return denied;
      let boundPath: string | undefined;
      if (name !== returnTool && effectiveProfile(host.role, host.getMode()) === "project-read") {
        if (name === "read" || name === "ls") {
          const requested = typeof input.path === "string" ? input.path : ".";
          const target = await realpath(await resolvePiReadTarget(requested, host.cwd, context.signal));
          if (!directory || !isWithin(directory.cwd, target)) return { behavior: "deny", message: "只读角色只能检查本次绑定的项目。" };
          boundPath = target;
          input = { ...input, path: target };
        }
        const decision = await readonly(name, input, context);
        if (decision.behavior === "deny") return decision;
      }
      // Bound materials tools perform their own target-specific checks; use real read/write
      // operations for the host policy instead of interpreting role tool names as shell capabilities.
      if (initial.materials && ["read_material","save_report","project_session_read"].includes(name)) return {behavior:"allow",updatedInput:input};
      const decision = await authorize(name, input, context);
      if (!permitted()) return denied;
      if (decision.behavior === "allow" && decision.executionPolicy) {
        const original = decision.assertExecutionCanStart;
        return { ...decision, assertExecutionCanStart: () => {
          if (!permitted()) throw new Error(denied.message);
          original?.();
        } };
      }
      return decision.behavior === "allow" && boundPath ? { ...decision, updatedInput: { ...decision.updatedInput, path: boundPath } } : decision;
    };
  }
  return { profile: initial.profile, external: initial.external, materials: initial.materials,
    admits: (name: string) => name === returnTool || initial.names.has(name), authorize: canUse(false), authorizeExternal: canUse(true) };
}
