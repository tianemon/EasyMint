import { z } from "zod";
import type { ToolDefinition } from "./pi-sdk";
import { result as toolResult, type DefineTool } from "./mibo-agents/tools";
import { ordinaryTextResult, ordinaryReadPathInput, type OrdinaryReadPath } from "../../shared/mibo-ordinary-file";
import {
  deviceCommandInput,
  deviceLogInput,
  deviceCommandResult,
  type deviceCommandRequest,
} from "../../shared/mibo-device-command";
import { splitMiBoProject } from "../../shared/mibo-runtime";
import type { executionTarget } from "./mibo-execution-target";
import type { MiBoDeviceDirectory } from "./mibo-modules";

export function createDeviceTool(
  defineTool: DefineTool,
  ctx: {
    signal: AbortSignal;
    runCommand: (
      deviceId: string,
      payload: z.output<typeof deviceCommandRequest>,
      signal: AbortSignal,
    ) => Promise<unknown>;
    readDeviceText?: (deviceId: string, payload: OrdinaryReadPath, signal: AbortSignal) => Promise<unknown>;
    devices?: MiBoDeviceDirectory;
    checkSource: () => void;
    checkAccess: () => void;
    projectEnabled: () => boolean;
    pairedTarget: (selection: { deviceId?: string; taskId?: string }) => ReturnType<typeof executionTarget>;
    bindTarget: (deviceId: string, taskId?: string) => void;
  },
): ToolDefinition {
  const { runCommand, readDeviceText, signal, pairedTarget, devices } = ctx;
  return defineTool({
    name: "device_exec",
    label: "在配对电脑执行命令",
    description:
      "直接在配对电脑的 EasyMint 标准沙箱运行一次非交互终端命令（Windows PowerShell，macOS/Linux shell）。联网受沙箱策略限制，可修改工作区。默认在设备专属工作目录运行。返回平台、cwd、退出码、标准输出和错误；大输出保存在目标设备 15 分钟，可凭引用续读。truncated 表示不完整。超时或失联时可能已有副作用，重试可能重复执行。" +
      (readDeviceText
        ? " 只读普通 UTF-8 文件可改传 readText（location: desktop/downloads/documents 或已授权目录；relative: 相对文件路径；lines: 可选首 N 行），不填 command、cwd、project 或 timeoutMs，不启动终端，默认读取全文。按行或 query 筛选默认预览 16384 字符，maxChars 可调整，有 nextOffset 时以该 offset 续读。"
        : ""),
    parameters: {
      type: "object",
      properties: {
        logRef: { description: "已有输出流的引用，与原 deviceId 一起传，不执行新命令", type: "string" },
        query: { description: "按行筛选输出", type: "string" },
        offset: { description: "起始字符偏移", type: "integer", minimum: 0 },
        maxChars: { description: "读取字符数", type: "integer", minimum: 1 },
        command: { type: "string" },
        deviceId: { type: "string" },
        taskId: { description: "用于定位关联任务的设备", type: "string" },
        project: { description: "已授权登记项目的完整 ID，与 cwd 互斥", type: "string" },
        cwd: { description: "目标电脑已有普通资料目录的绝对路径", type: "string" },
        timeoutMs: { type: "integer", minimum: 100, maximum: 300000, description: "默认 60000 毫秒" },
        ...(readDeviceText
          ? {
              readText: {
                type: "object",
                properties: {
                  location: { type: "string" },
                  relative: { type: "string" },
                  query: { type: "string" },
                  offset: { type: "integer", minimum: 0 },
                  maxChars: { type: "integer", minimum: 1 },
                  lines: { type: "integer", minimum: 1, maximum: 1000 },
                },
                required: ["location", "relative"],
                additionalProperties: false,
              },
            }
          : {}),
      },
      required: [],
      additionalProperties: false,
    },
    async execute(_callId, raw, toolSignal) {
      ctx.checkSource();
      const selection = { deviceId: z.uuid().optional(), taskId: z.uuid().optional() };
      const shellInput = z.union([deviceCommandInput.extend(selection), deviceLogInput.extend(selection)]);
      const args = (
        readDeviceText
          ? z.union([shellInput, z.object({ ...selection, readText: ordinaryReadPathInput }).strict()])
          : shellInput
      ).parse(raw);
      const operation = toolSignal ? AbortSignal.any([signal, toolSignal]) : signal;
      const guard = () => {
        operation.throwIfAborted();
        ctx.checkAccess();
      };
      guard();
      if ("readText" in args) {
        if (!readDeviceText) throw new Error("当前主机不支持读取普通文件。");
        const target = pairedTarget(args);
        ctx.bindTarget(target.id, args.taskId);
        const result = await readDeviceText(target.id, args.readText, operation);
        guard();
        if (!devices?.get(target.id)) throw new Error("目标电脑已变化。");
        return toolResult({
          deviceId: target.id,
          device: target.label,
          operation: "readText",
          ...ordinaryTextResult.parse(result),
        });
      }
      if ("logRef" in args) {
        const target = pairedTarget(args);
        const { deviceId: _deviceId, taskId: _taskId, ...request } = args;
        const result = deviceCommandResult.parse(await runCommand(target.id, request, operation));
        guard();
        return toolResult({
          deviceId: target.id,
          operation: "readLog",
          text: result.stdout,
          truncated: result.truncated,
          nextOffset: result.nextOffset,
          notice: result.notice,
        });
      }
      if (args.project && args.cwd) throw new Error("请只指定项目或目录之一。");
      const project = args.project ? splitMiBoProject(args.project) : undefined;
      if (args.project && (!project || (args.deviceId && project.deviceId !== args.deviceId) || !ctx.projectEnabled()))
        throw new Error("请核对项目授权和带设备前缀的项目 ID。");
      const target = pairedTarget({ deviceId: args.deviceId ?? project?.deviceId, taskId: args.taskId });
      if (project && project.deviceId !== target.id) throw new Error("目标电脑与项目不符。");
      ctx.bindTarget(target.id, args.taskId);
      const result = deviceCommandResult.parse(
        await runCommand(
          target.id,
          {
            command: args.command,
            ...(args.cwd ? { cwd: args.cwd } : {}),
            project: project?.projectId,
            timeoutMs: args.timeoutMs,
          },
          operation,
        ),
      );
      guard();
      if (!devices?.get(target.id) || (target.platform && target.platform !== result.platform))
        throw new Error("目标电脑已变化。");
      return toolResult({ deviceId: target.id, device: target.label, ...result });
    },
  });
}
