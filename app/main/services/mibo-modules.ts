import { z } from "zod";
import { miBoProjectAccessReceipt, type MiBoCapability,
  type MiBoDeviceInfo, type MiBoHostRuntime } from "../../shared/mibo-runtime";
import type { ToolDefinition } from "./pi-sdk";

// Execution policy only. A tool without a rule keeps its own execution guard.
// This table never constructs declarations or changes the order sent to Pi.
interface ToolPolicy {
  capability?:MiBoCapability;
  project?:boolean;
  request?:boolean;
  event?:boolean;
}
const policy:Readonly<Record<string,ToolPolicy>>={
  em_project:{project:true},
  project_session_read:{capability:"project-read",project:true},
  project_memory_read:{capability:"project-read",project:true},
  local_environment:{capability:"project-read",project:true},
  create_project_session:{capability:"project-work",project:true},
  send_to_project_session:{capability:"project-work",project:true},
  follow_project_session:{capability:"project-work",project:true},
  dispatch_agent:{capability:"dispatch",project:true},
  request_project_access:{project:true},

  wait_for_task_reports:{project:true},
  web_search:{capability:"web"},
  web_fetch:{capability:"web"},
  memory:{capability:"memory"},
  write_memory:{capability:"memory"},
  create_scheduled_task:{capability:"schedule",project:true,request:true},
  read_scheduled_tasks:{capability:"schedule",request:true},
  update_scheduled_task:{capability:"schedule",project:true,request:true},
  mark_important_update:{capability:"schedule"},
  mintbot_follow_up:{capability:"follow-up",project:true,request:true},
  mibo_host_info:{capability:"host-info"},
  react_to_message:{request:true},
  read_mintbot_tasks:{event:true},
  finish_task_report:{event:true},
  pin_chat_reply:{event:true},
  chat_confirmation_checklist:{event:true},
  mibo_todo:{event:true},
  mibo_notes:{capability:"notes"},
  mintbot_topic:{event:true},
};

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
    description: "在目标设备的 EasyMint 申请开启「操作项目」。这是设备级权限，允许管理该设备在 EasyMint 登记的项目。省略设备时使用本轮发起设备。返回设备的授权结果。",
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

function unavailable(tool:ToolDefinition):ToolDefinition {
  return {...tool, async execute(){throw new Error("当前回合没有此工具所需的授权或任务来源。");}};
}

type MainToolSet={
  core:ToolDefinition[];
  topic:ToolDefinition;
  projects:ToolDefinition[];
  images:ToolDefinition[];
  web:ToolDefinition[];
  pasted:ToolDefinition;
  memory:ToolDefinition[];
  schedules:ToolDefinition[];
  followUp?:ToolDefinition;
  actions:ToolDefinition[];
  candidates:ToolDefinition[];
  pet:ToolDefinition[];
  handbook:ToolDefinition;
  note:ToolDefinition;
  connection?:ToolDefinition;
  platforms?:ToolDefinition[];
};

interface MainToolScope {
  host?:{hostRuntime:MiBoHostRuntime;devices?:MiBoDeviceDirectory};
  clientId?:string;
  review?:{automatic:boolean;canNote:boolean};
  userTurn:boolean;
  unbound?:boolean;
  taskEvent:boolean;
  restrictedEvent:boolean;
  recheck?:string;
  hasRequest:boolean;
  enabled:(id:string)=>boolean;
  canUseProjects:()=>boolean;
  bind:(tool:ToolDefinition)=>ToolDefinition;
}

/** The only assembly point for MiBo's main conversation. Keep order stable.
 * Source-specific authority affects execution, not the declarations sent to Pi. */
export function assembleMiBoMainTools(parts:MainToolSet,scope:MainToolScope):ToolDefinition[]{
  const {host,enabled,canUseProjects}=scope;
  const note=scope.review?.canNote?parts.note:unavailable(parts.note);
  const reviewDelivery=(parts.platforms??[]).filter(t=>t.name==="mibo_owner_delivery");
  if(scope.review?.automatic)return [note,...reviewDelivery];
  const main=[
    ...parts.core,parts.topic,...parts.projects,...parts.images,...parts.web,parts.pasted,
    ...parts.memory,...parts.schedules,...(parts.followUp?[parts.followUp]:[]),...parts.actions,
  ].map(scope.bind);
  const modules=host?miBoModuleTools(host.hostRuntime,host.devices,scope.clientId):[];
  // A host-wide switch removes its tools on the next session assembly.
  // Per-device authority stays at execution, so changing channels keeps the same catalog.
  const capabilityOf = (name: string) => policy[name]?.capability ?? (name.startsWith("schedule_") ? "schedule" : undefined);
  const switchedOff = (name: string) => {
    if (!host) return false;
    if (name === "request_project_access") return !enabled("project-read") && !enabled("project-work");
    const capability = capabilityOf(name);
    return !!capability && !enabled(capability);
  };
  const active=[
    ...main.map(tool=>scope.restrictedEvent&&!policy[tool.name]?.event&&tool.name!==scope.recheck?unavailable(tool):tool),
    ...modules.map(tool=>scope.taskEvent||scope.unbound?unavailable(tool):tool),
    ...parts.candidates,...parts.pet,
  ].filter(tool=>!switchedOff(tool.name)).map(tool=>{
    const rule=policy[tool.name];
    const capability=capabilityOf(tool.name);
    if(!scope.hasRequest&&rule?.request)return unavailable(tool);
    if(!host||(!capability&&!rule?.project))return tool;
    const denial=()=>{
      if(scope.unbound&&rule?.project&&capability!=="schedule")return "本轮没有配对设备的项目授权。";
      if(rule?.project&&!canUseProjects())return "当前设备仅获准聊天。";
      if(switchedOff(tool.name)) return "此 MiBo 能力已停用。";
    };
    const initialDenial=denial();
    const description=tool.name==="project_session_read"
      ?tool.description+" 目录包含已授权的在线设备，跨设备定位用完整项目 ID。"
      :tool.description;
    return {...tool,description,async execute(...args:Parameters<ToolDefinition["execute"]>){
      const blocked=initialDenial??denial();
      if(blocked)throw new Error(blocked);
      return tool.execute(...args);
    }};
  });
  const catalog=[...active,scope.userTurn?parts.handbook:unavailable(parts.handbook)];
  const tools=scope.review ? [...catalog.map(unavailable),note,...reviewDelivery] : [
    ...catalog,...(enabled("follow-up")?[note]:[]),...(parts.connection?[parts.connection]:[]),...(parts.platforms??[]),
  ];
  const names=new Set<string>();
  for(const tool of tools){
    if(names.has(tool.name))throw new Error("MiBo 工具重复注册："+tool.name);
    names.add(tool.name);
  }
  return tools;
}
