import { observeReplyFileTool } from "../reply-file-writes";
import { observeTurnPatchCommand } from "../turn-file-changes";
import path from "node:path";
import {markProjectRuleChanged} from "../project-rule-files";
import { permissionErrorText } from "../../../shared/tool-presentation";
/**
 * wrapToolWithPermission — 在每个工具 execute 前做权限拦截
 *
 * 移植自 Proma pi-agent-adapter.ts:721-755
 */

import type { PermissionResult } from "./agent-permission-service";

/** 宿主内部执行策略。Symbol 不会出现在工具 schema，也不能由模型参数伪造。 */
export const EXECUTION_POLICY = Symbol("easymint.executionPolicy");
// Keep the live guard in the host. ExecutionContext itself crosses the Windows IPC boundary.
export const EXECUTION_START_CHECK = Symbol("easymint.executionStartCheck");

export interface ToolWrapOptions {
  changeOwner?: string;
  canUseTool?: (
    toolName: string,
    input: Record<string, unknown>,
    options: { signal: AbortSignal; toolUseID: string; displayName?: string; description?: string },
  ) => Promise<PermissionResult>;
}

function displayToolName(name: string, input: Record<string, unknown>): string {
  if (name === "Bash") {
    const cmd = typeof input.command === "string" ? input.command : "?";
    return cmd.length > 40 ? `Bash(${cmd.slice(0, 40)}…)` : `Bash(${cmd})`;
  }
  if (name === "write" || name === "Write") {
    const fp = typeof input.file_path === "string" ? input.file_path : "?";
    return `Write(${fp})`;
  }
  if (name.startsWith("mcp__")) {
    return name.replace(/^mcp__/, "").split("__").join(" / ");
  }
  return name;
}

export function wrapToolWithPermission<T extends { name: string; label?: string; description?: string; execute: (...args: any[]) => any }>(
  definition: T,
  options: ToolWrapOptions,
): T {
  const { canUseTool } = options;
  if (!canUseTool) return definition;

  const originalExecute = definition.execute as (...args: any[]) => any;

  return {
    ...definition,
    async execute(toolCallId: string, params: any, signal: any, onUpdate: any, ctx: any) {
      const rawInput = params as Record<string, unknown>;
      const permission = await canUseTool(
        definition.name,
        rawInput,
        {
          signal: signal ?? new AbortController().signal,
          toolUseID: toolCallId,
          displayName: displayToolName(definition.name, rawInput),
          description: definition.description,
        },
      );
      if (permission.behavior === "deny") {
        throw new Error(permission.block ? permissionErrorText(permission.block, permission.message) : permission.message || "操作被拒绝");
      }
      // updatedInput 只承载工具参数修订；运行策略用不可枚举 Symbol 单独传递，模型 schema 不可伪造。
      const updated = (permission as { updatedInput?: Record<string, unknown> }).updatedInput;
      const finalParams = updated ? { ...rawInput, ...updated } : params;
      if (permission.behavior === "allow" && permission.executionPolicy) {
        Object.defineProperty(finalParams, EXECUTION_POLICY, {
          value: permission.executionPolicy,
          enumerable: false,
          configurable: false,
        });
        Object.defineProperty(finalParams, EXECUTION_START_CHECK, { value: permission.assertExecutionCanStart });
      }
      const finished = await observeReplyFileTool(ctx?.sessionManager, definition.name, finalParams,
        permission.executionPolicy?.workspaceRealPath ?? ctx?.cwd);
      const changeCwd = permission.executionPolicy?.workspaceRealPath ?? ctx?.cwd;
      const changes = (definition.name === "bash" || definition.name === "powershell") && typeof changeCwd === "string" && finalParams.background !== true
        ? observeTurnPatchCommand(ctx?.sessionManager?.getSessionId?.(), options.changeOwner, changeCwd, finalParams.command)
        : undefined;
      let result;
      let succeeded = false;
      try {
        result = await originalExecute.call(definition, toolCallId, finalParams, signal, onUpdate, ctx);
        succeeded = !result?.isError && !signal?.aborted;
      } finally {
        if (finished) await finished(succeeded);
        try { changes?.(succeeded); } catch (error) { console.warn("[turn-changes] 无法记录补丁:", error); }
      }
      if(["write","edit","read"].includes(definition.name.toLowerCase())&&!result?.isError){
        const file=finalParams.path ?? finalParams.file_path,cwd=permission.executionPolicy?.workspaceRealPath ?? ctx?.cwd;
        if(typeof file==="string"&&(path.isAbsolute(file)||typeof cwd==="string"))markProjectRuleChanged(path.resolve(typeof cwd==="string"?cwd:".",file));
      }
      return result;
    },
  };
}
