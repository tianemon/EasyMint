import { z } from "zod";
import { miBoProjectAccessReceipt, type MiBoCapability,
  type MiBoDeviceInfo, type MiBoHostRuntime } from "../../shared/mibo-runtime";
import type { ToolDefinition } from "./pi-sdk";

const toolsByCapability = {
  "project-read": ["project_session_read", "project_memory_read", "local_environment"],
  "project-work": ["create_project_session", "send_to_project_session", "follow_project_session"],
  dispatch: ["dispatch_agent"],
  web: ["web_search", "web_fetch"],
  memory: ["memory", "write_memory"],
  schedule: ["create_scheduled_task", "read_scheduled_tasks", "update_scheduled_task", "mark_important_update"],
  "follow-up": ["mintbot_follow_up", "note_follow_up"],
  "host-info": ["mibo_host_info"],
} satisfies Partial<Record<MiBoCapability, string[]>>;

export interface MiBoDeviceDirectory {
  list(): MiBoDeviceInfo[];
  get(id: string): MiBoDeviceInfo | undefined;
  sameHost?(id?: string): boolean | null;
  requestProjectAccess?(deviceId: string, signal?: AbortSignal): Promise<unknown>;
}

const projectAccessInput = z.object({ deviceId: z.uuid().optional() }).strict();

export function miBoModuleTools(hostRuntime: MiBoHostRuntime, directory?: MiBoDeviceDirectory, clientId?: string): ToolDefinition[] {
  const tools: ToolDefinition[] = [{
    name: "mibo_host_info", label: "MiBo 主机信息",
    description: "读取此 MiBo 的部署形态（未配置时未知）、主机名、托管方式、监听范围、运行平台、时间和服务版本。clientDevice.sameHost 只表示已知同机关系，不是权限判断。",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    async execute() {
      return { content: [{ type: "text", text: JSON.stringify({
        ...hostRuntime, clientDevice: { sameHost: directory?.sameHost?.(clientId) ?? null }, arch: process.arch, version: process.env.EASYMINT_MIBO_VERSION ?? "dev", time: new Date().toISOString(),
      }) }], details: {} };
    },
  }];
  if (directory) tools.push({
    name: "list_mibo_devices", label: "查看已配对的设备",
    description: "列出已配对的 EasyMint 客户端，online 包括仅聊天在线，executionOnline 才表示电脑执行通道已连接，writeDocuments=true 表示开启了「操作电脑」。currentClientId 是本轮消息的发起客户端，后台回合为空。项目查看和操作以目标设备上的授权为准。",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    async execute() {
      return { content: [{ type: "text", text: JSON.stringify({ currentClientId: clientId ?? null, devices: directory.list() }) }], details: {} };
    },
  });
  const requestProjectAccess = directory?.requestProjectAccess;
  if (requestProjectAccess) tools.push({
    name: "request_project_access", label: "申请管理本机项目", executionMode: "sequential",
    description: "在目标设备的 EasyMint 申请开启「操作项目」。这是设备级权限，允许管理该设备在 EasyMint 登记的项目。省略设备时使用本轮发起设备。按回执确认后再查找本次要处理的项目。",
    parameters: { type: "object", properties: {
      deviceId: { type: "string", description: "用户指明的目标设备 ID，使用设备目录中的 ID。" },
    }, additionalProperties: false },
    async execute(_id, raw, signal) {
      const input = projectAccessInput.parse(raw);
      const deviceId = input.deviceId ?? clientId;
      if (!deviceId) throw new Error("请指定项目所在的 EasyMint 设备。");
      const receipt = miBoProjectAccessReceipt.parse(await requestProjectAccess(deviceId, signal));
      return { content: [{ type: "text", text: JSON.stringify({ ...receipt, deviceId }) }], details: {} };
    },
  });
  return tools;
}

const projectTools = new Set([
  ...toolsByCapability["project-read"], ...toolsByCapability["project-work"], ...toolsByCapability.dispatch,
  "request_project_access", "update_task", "wait_for_task_reports",
  "create_scheduled_task", "update_scheduled_task", "mintbot_follow_up",
]);

/** Keep declarations independent of the caller. Only the execution binding carries authority. */
export function activateMiBoTools(tools: ToolDefinition[], enabled: (id: string) => boolean, canUseProjects = () => true) {
  return tools.map(tool => {
    const projectTool = projectTools.has(tool.name);
    const entry = Object.entries(toolsByCapability).find(([, names]) => names.includes(tool.name));
    const capability = entry?.[0] ?? (tool.name.startsWith("schedule_") ? "schedule" : undefined);
    if (!capability && !projectTool) return tool;
    const denial = () => {
      if (projectTool && !canUseProjects()) return "当前设备仅获准聊天。";
      if (capability && !enabled(capability) ||
          tool.name === "request_project_access" && !enabled("project-read") && !enabled("project-work")) return "此 MiBo 能力已停用。";
    };
    const initialDenial = denial();
    const description = tool.name === "project_session_read"
      ? tool.description + " 目录包含获准的已连接 EM 设备。读取和代发时使用目录给出的完整项目 ID。"
      : tool.description;
    return { ...tool, description, async execute(...args: Parameters<typeof tool.execute>) {
      // Opening a grant cannot upgrade an already-bound turn; revocations take effect immediately.
      const unavailable = initialDenial ?? denial();
      if (unavailable) throw new Error(unavailable);
      return tool.execute(...args);
    } };
  });
}
