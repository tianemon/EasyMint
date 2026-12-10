import { z } from "zod";

export const miboProtocol = 1;
export const miboCapabilities = {
  "project-read": { name: "项目和会话查询", trigger: "按需", cost: "读取本身无需模型，读出的内容进入聊天时计入输入。" },
  "project-work": { name: "普通开发会话", trigger: "按需，需要设备和项目授权", cost: "代发后由目标会话使用其模型执行。" },
  dispatch: { name: "子 Agent", trigger: "按需", cost: "每次子 Agent 执行有独立模型调用，回报也可能唤起 MiBo。" },
  web: { name: "联网搜索和抓取", trigger: "按需，需要配置搜索或抓取服务", cost: "可能使用独立服务额度，结果进入模型上下文计入输入。" },
  memory: { name: "手动记忆", trigger: "按需", cost: "读写本身无需模型，使用记忆时计入当前输入。" },
  schedule: { name: "定时提醒与执行", trigger: "用户创建计划后", cost: "固定文字提醒无需模型，唤醒会话时使用该会话的模型。" },
  "memory-maintenance": { name: "自动记忆整理", trigger: "有新对话且达到整理条件", cost: "额外调用模型，即使当前没有聊天。" },
  "follow-up": { name: "明确关注", trigger: "跟进用户交代的未决事项", cost: "到期查证可能调用模型和联网服务，有进展时可能再唤醒 MiBo。" },
  "automatic-discovery": { name: "自动发现值得关注的事项", trigger: "近期对话有新内容且到达回顾时间", cost: "选题、查证和回报可能分别使用模型，依赖记忆整理和关注。" },
  "idle-compaction": { name: "闲时压缩", trigger: "空闲且达到现有压缩条件", cost: "后台摘要使用模型，紧急的前台压缩另计。" },
  "host-info": { name: "MiBo 主机信息", trigger: "按需", cost: "直接读取运行状态，不单独调用模型。" },
} as const;

export type MiBoCapability = keyof typeof miboCapabilities;
export const capabilityIds = Object.keys(miboCapabilities) as [MiBoCapability, ...MiBoCapability[]];
export const capabilityId = z.enum(capabilityIds);
export const defaultMiBoCapabilities: Record<MiBoCapability, boolean> = {
  "project-read": true, "project-work": false, dispatch: false, web: false, memory: true, schedule: true,
  "memory-maintenance": false, "follow-up": false, "automatic-discovery": false, "idle-compaction": false,
  "host-info": false,
};

export const miboChatMethods = [
  "availability", "configure", "activity", "profile", "role-settings", "save-role-settings", "unread", "companion-state",
  "list-todos", "mutate-todo", "mark-read", "set-user-reaction", "set-pin", "set-pin-checklist", "set-pin-check-item", "save-appearance", "save-profile", "view", "history-page", "models", "add-attachments", "attachment-image", "sent-attachment-images",
  "remove-attachment", "send", "stop-reply", "topics", "topic", "follow-ups", "follow-up-settings", "refresh-tasks", "open-delivery", "delivery-info", "tasks", "session-directory",
  "follow-session", "task-hold", "task-conversation", "task-input", "task-runs", "stop-task", "read-memory", "save-memory",
  "providers", "save-providers", "provider-catalog", "copy-provider", "host-web-settings", "save-host-web-settings",
  "voice-alpha-history", "voice-alpha-mode", "voice-alpha-input", "voice-alpha-reply", "voice-mobile",
] as const;

export const miboRequest = z.object({
  method: z.enum(miboChatMethods), args: z.array(z.unknown()).max(2).default([]),
}).strict();

export type MiBoConnection = { url: string; instanceId: string; credential: string; deviceCredential: string; deviceId: string; certificate?: string };
export const miboConnectionData = z.object({
  instanceId: z.uuid(), deviceId: z.uuid(), credential: z.string().min(24), deviceCredential: z.string().min(24),
});
export type MiBoLinkState = "unconfigured" | "offline" | "needs-model" | "connected";
export type MiBoLinkStatus = { state: MiBoLinkState; mode?: "local" | "remote"; instanceId?: string; address?: string; access?: MiBoDeviceAccess; paused?: boolean };
export const miBoDeploymentMode = z.enum(["cloud", "lan", "local"]);
export const miBoClientDeviceRuntime = z.object({ sameHost: z.boolean().nullable() });
export const miBoHostRuntime = z.object({
  version: z.string().max(128).optional(),
  hosting: z.enum(["easymint", "standalone"]),
  listenScope: z.enum(["loopback", "network"]),
  platform: z.string(),
  deploymentMode: miBoDeploymentMode.optional(),
  host: z.object({ hostname: z.string() }).optional(),
});
export type MiBoHostRuntime = z.infer<typeof miBoHostRuntime>;
export const miBoDevicePlatform = z.enum(["darwin", "win32", "linux"]);
export const miBoDeviceAccess = z.object({ manage: z.boolean(), projects: z.boolean(), editRole: z.boolean().optional() });
export type MiBoDeviceAccess = z.infer<typeof miBoDeviceAccess>;
export const miBoDeviceInfo = z.object({
  id: z.uuid(), label: z.string(), online: z.boolean(), platform: miBoDevicePlatform.optional(), currentClient: z.boolean().optional(),
  access: miBoDeviceAccess.optional(),
});
export type MiBoDeviceInfo = z.infer<typeof miBoDeviceInfo>;

export const miBoPairingInput = z.object({
  url: z.string(), invite: z.string().min(1).max(128), instanceId: z.uuid().optional(),
  fingerprint: z.string().optional(), certificate: z.string().optional(),
}).strict();

/** 手机端扫码配对用的载荷：与剪贴板那份同源，多带邀请寿命供二维码倒计时。 */
export const miBoMobilePairing = z.object({
  url: z.string(), invite: z.string().min(1).max(128), instanceId: z.uuid(),
  fingerprint: z.string().optional(), expiresAt: z.number().int(),
}).strict();
export type MiBoMobilePairing = z.infer<typeof miBoMobilePairing>;

/** 待桌面端确认的手机配对请求（确认前不签发邀请，连接信息不经二维码传递）。 */
export const miBoMobilePairRequest = z.object({
  requestId: z.uuid(), deviceId: z.string().min(1).max(128), deviceName: z.string().min(1).max(80),
  /** 将要接入的 MiBo 主机地址，弹窗里给用户核对。 */
  host: z.string(), expiresAt: z.number().int(),
}).strict();
export type MiBoMobilePairRequest = z.infer<typeof miBoMobilePairRequest>;
export interface MiBoProviderCatalog {
  info: { name: string; baseUrl?: string; apis: string[] } | null;
  models: Array<{ id: string; name: string; contextWindow: number; thinking: string[] | null }>;
}

export const miBoProjectAccessReceipt = z.object({ status: z.enum(["declined", "granted", "already_granted"]) }).strict();

export const miBoDeviceSettingsAction = z.discriminatedUnion("action", [
  z.object({ action: z.literal("update-host"), instanceId: z.uuid(), version: z.string().max(128) }).strict(),
  z.object({ action: z.literal("connection") }).strict(),
  z.object({ action: z.literal("set-paused"), paused: z.boolean() }).strict(),
  z.object({ action: z.literal("set-lan"), host: z.ipv4().nullable() }).strict(),
  z.object({ action: z.literal("pair"), information: z.string().trim().min(1).max(20000) }).strict(),
  z.object({ action: z.literal("invite") }).strict(),
  z.object({ action: z.literal("disconnect"), deviceId: z.uuid() }).strict(),
  z.object({ action: z.enum(["manage-files","add-files-folder"]), enabled: z.boolean(), instanceId: z.uuid(), deviceId: z.uuid() }).strict(),
  z.object({ action: z.literal("manage-projects"), enabled: z.boolean(), instanceId: z.uuid(), deviceId: z.uuid() }).strict(),
]);
export type MiBoDeviceSettingsAction = z.input<typeof miBoDeviceSettingsAction>;
export type MiBoDeviceSettingsResult = { status: "done" | "declined"; expiresAt?: number }
  | {
    connection: MiBoLinkStatus; hostUpdate?: MiBoHostUpdate; canInvite: boolean; lan?: { host?: string; addresses: string[] };
    localProjects?: { instanceId: string; deviceId: string; enabled: boolean; filesEnabled?: boolean; fileFolders?:string[] };
  };

export const deviceActions = ["projects", "history", "create", "send", "follow", "stop", "receipt", "conversation", "guide", "hold", "request-project-access", "export-file", "ordinary-file-search", "ordinary-file-read", "ordinary-file-export"] as const;
export type MiBoDeviceAction = typeof deviceActions[number];
export const deviceRequest = z.object({
  id: z.uuid(), action: z.enum(deviceActions), payload: z.unknown(), expiresAt: z.number().int(),
}).strict();

export function qualifyMiBoProject(device: string, project: string) {
  return `${device}/${project}`;
}

export function splitMiBoProject(project: string) {
  const split = project.indexOf("/");
  return split > 0 ? { deviceId: project.slice(0, split), projectId: project.slice(split + 1) } : undefined;
}

export interface MiBoHostUpdate { current?: string; available?: string; instanceId?: string; actionable: boolean; detail: string }
