import { z } from "zod";
import type { ToolDefinition } from "../pi-sdk";
import { projectCommand, type ProjectCommand } from "../project-plugins/management";
import { result } from "./tools";
export type ProjectControl = (project: string, command: ProjectCommand, signal: AbortSignal) => Promise<unknown>;
export function projectControls(
  control: ProjectControl,
  guard: (write: boolean) => void,
  signal: AbortSignal,
): ToolDefinition {
  return {
    name: "em_project",
    label: "管理 EasyMint 项目",
    executionMode: "sequential",
    description:
      "查询已授权 EasyMint 项目的插件、工具、技能或客户端定时计划。按当前修订启停已有插件、调整非内置工具或暂停、恢复、结束已有项目计划。不会启动开发会话。",
    parameters: {
      type: "object",
      properties: {
        project: { type: "string", description: "目标设备上的完整项目 ID" },
        action: { type: "string", enum: ["plugins", "tools", "skills", "schedules", "configure", "schedule"] },
        query: { type: "string" },
        id: { type: "string", description: "要修改的插件或计划 ID" },
        revision: { type: "integer" },
        installId: { type: "string", description: "修改插件时传当前安装 ID" },
        name: { type: "string", description: "只修改一个工具时传工具名" },
        enabled: { type: "boolean" },
        mode: { type: "string", enum: ["inherit", "direct", "deferred", "codemode", "model-only"] },
        state: { type: "string", enum: ["pause", "resume", "end"] },
      },
      required: ["project", "action"],
      additionalProperties: false,
    },
    async execute(_, raw, abort) {
      const { project, ...fields } = z.looseObject({ project: z.string().min(1) }).parse(raw);
      const command = projectCommand.parse(fields);
      const write = command.action === "configure" || command.action === "schedule";
      const active = abort ? AbortSignal.any([abort, signal]) : signal;
      active.throwIfAborted();
      guard(write);
      const receipt = await control(project, command, active);
      active.throwIfAborted();
      guard(write);
      return result(receipt);
    },
  };
}
