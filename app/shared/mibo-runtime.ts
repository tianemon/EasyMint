import { featureDefaults, miBoFeatures, type FeatureId } from "./mibo-features";
import { z } from "zod";
import {easyMintSshAction,type EasyMintSshResult} from "./easymint-ssh";

export const miboProtocol = 1;
const extensionCapabilities = Object.fromEntries(miBoFeatures.map(({id,title}) => [id, {
  name: title, trigger: "个人扩展", cost: "本地编辑无需模型，委托 MiBo 时按所用模型计量。",
}])) as Record<FeatureId, { name: string; trigger: string; cost: string }>;
export const miboCapabilities = {
  ...extensionCapabilities,
  "project-read": { name: "项目和会话查询", trigger: "按需", cost: "读取本身无需模型，读出的内容进入聊天时计入输入。" },
  "project-work": { name: "普通开发会话", trigger: "按需，需要设备和项目授权", cost: "代发后由目标会话使用其模型执行。" },
  dispatch: { name: "子 Agent", trigger: "按需", cost: "每次子 Agent 执行有独立模型调用，回报也可能唤起 MiBo。" },
  web: { name: "联网搜索和抓取", trigger: "按需，需要配置搜索或抓取服务", cost: "可能使用独立服务额度，结果进入模型上下文计入输入。" },
  memory: { name: "记忆", trigger: "按需", cost: "读写本身无需模型，使用记忆时计入当前输入。" },
  schedule: { name: "定时提醒与执行", trigger: "用户创建计划后", cost: "固定文字提醒无需模型，唤醒会话时使用该会话的模型。" },
  "memory-maintenance": { name: "自动整理记忆", dailyRequests:1, trigger: "主机当地时间 03:00 后，空闲时整理已经记下的候选", cost: "每次有新候选才调用模型，失败不会在当天自动重试。" },
  "follow-up": { name: "明确关注", trigger: "跟进用户交代的未决事项", cost: "到期查证可能调用模型和联网服务，有进展时可能再唤醒 MiBo。" },
  "automatic-discovery": { name: "自动发现关注事项", trigger: "私聊先记可核实的公开变化，审核采用后每日关注", cost: "关闭后停止新增和审核候选；已有关注、手动关注和定时任务不受影响。审核、查证和回报可能使用模型。" },
  "idle-compaction": { name: "后台压缩", trigger: "对话回合结束后，达到设定的上下文阈值时在后台整理，小窗口模型按可用预算提前触发", cost: "生成摘要会调用模型，同一会话 24 小时内最多成功后台压缩一次。" },
  "host-info": { name: "MiBo 主机信息", trigger: "按需", cost: "直接读取运行状态，不单独调用模型。" },
} as const;

export type MiBoCapability = keyof typeof miboCapabilities;
export const capabilityIds = Object.keys(miboCapabilities) as [MiBoCapability, ...MiBoCapability[]];
export const capabilityId = z.enum(capabilityIds);
export const defaultMiBoCapabilities: Record<MiBoCapability, boolean> = {
  "project-read": true, "project-work": false, dispatch: false, web: false, memory: true, schedule: true,
  "memory-maintenance": false, "follow-up": false, "automatic-discovery": false, "idle-compaction": false,
  "host-info": false, ...featureDefaults,
};

/** All channel settings methods, including QR reads, require a manager and secure transport. */
export const miboConnectionMethods = [
  "host-connections", "host-group-resources", "save-host-connection", "clear-host-connection-history", "begin-weixin-login", "cancel-weixin-login", "submit-weixin-login-pin",
] as const;

export const miboChatMethods = [
  "paper", "set-extension","plugins","plugin-runtime",
  "availability", "configure", "activity", "profile", "role-settings", "save-role-settings", "persona-settings", "save-persona-settings", "reset-personalization", "preview-persona", "unread", "companion-state", "pet-direct", "pet-throw",
  "pet-packs",
  "list-todos", "mutate-todo", "mark-read", "set-user-reaction", "set-pin", "set-pin-checklist", "set-pin-check-item", "save-appearance", "save-profile", "view", "history-page", "models", "add-attachments", "attachment-image", "sent-attachment-images",
  "remove-attachment", "send", "stop-reply", "topics", "topic", "follow-ups", "follow-up-settings", "refresh-tasks", "open-delivery", "delivery-info", "tasks", "session-directory",
  "follow-session", "task-hold", "task-conversation", "task-input", "task-runs", "stop-task", "read-memory", "save-memory",
  "image-settings","save-image-settings","providers", "save-providers", "provider-catalog", "copy-provider", "host-web-settings", "save-host-web-settings",
  ...miboConnectionMethods,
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
export type MiBoRecovery = "network-offline" | "lan-unreachable" | "starting" | "guard-starting" | "worker-starting" | "updating" | "restarting" | "recovering" | "reconnecting" | "stopped" | "failed";
export type MiBoLinkStatus = { recovery?: MiBoRecovery; state: MiBoLinkState; mode?: "local" | "remote"; instanceId?: string; deviceId?: string; address?: string; access?: MiBoDeviceAccess; paused?: boolean; canRestartService?: true };
export const miBoDeploymentMode = z.enum(["cloud", "lan", "local"]);
export const miBoClientDeviceRuntime = z.object({ sameHost: z.boolean().nullable() });
// Old clients accept a string here, but only compare bare SemVer. The prefix
// keeps them connected without offering a 1.x desktop bundle over a MiBo host.
export const miBoVersionPrefix = "mibo/";
export const miBoHostRuntime = z.object({
  version: z.string().max(128).optional(),
  hosting: z.enum(["easymint", "standalone"]),
  listenScope: z.enum(["loopback", "network"]),
  platform: z.string(),
  deploymentMode: miBoDeploymentMode.optional(),
  host: z.object({ hostname: z.string() }).optional(),
}).transform(runtime => ({
  ...runtime,
  ...(runtime.version?.startsWith(miBoVersionPrefix)
    ? { version: runtime.version.slice(miBoVersionPrefix.length), independentVersion: true as const }
    : {}),
}));
export type MiBoHostRuntime = z.infer<typeof miBoHostRuntime>;
export const miBoDevicePlatform = z.enum(["darwin", "win32", "linux"]);
export const miBoDeviceAccess = z.object({ manage: z.boolean(), projects: z.boolean(), editRole: z.boolean().optional() });
export type MiBoDeviceAccess = z.infer<typeof miBoDeviceAccess>;
export const miBoDeviceInfo = z.object({
  id: z.uuid(), label: z.string(), online: z.boolean(), platform: miBoDevicePlatform.optional(), currentClient: z.boolean().optional(),
  executionOnline: z.boolean().optional(), writeDocuments: z.boolean().optional(),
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
  z.object({ action:z.literal("check-host-update") }).strict(),
  z.object({ action:z.literal("restart-guard"),instanceId:z.uuid() }).strict(),
  z.object({ action:z.literal("restart-service"),instanceId:z.uuid() }).strict(),
  z.object({ action: z.literal("update-host"), instanceId: z.uuid(), version: z.string().max(128) }).strict(),
  z.object({ action: z.literal("connection") }).strict(),
  z.object({ action: z.literal("select-host"), instanceId: z.uuid().nullable() }).strict(),
  z.object({ action: z.literal("ssh-config"), request: easyMintSshAction }).strict(),
  z.object({ action: z.literal("set-paused"), paused: z.boolean() }).strict(),
  z.object({action:z.literal("set-remote-access"), instanceId:z.uuid(), enabled:z.boolean(), host:z.ipv4().optional()}).strict(),
  z.object({ action: z.literal("set-lan"), host: z.ipv4().nullable() }).strict(),
  z.object({ action: z.literal("pair"), information: z.string().trim().min(1).max(20000) }).strict(),
  z.object({ action: z.literal("invite") }).strict(),
  z.object({ action: z.literal("disconnect"), deviceId: z.uuid() }).strict(),
  z.object({ action: z.enum(["manage-projects", "manage-device"]), enabled: z.boolean(), instanceId: z.uuid(), deviceId: z.uuid() }).strict(),
]);
export type MiBoDeviceSettingsAction = z.input<typeof miBoDeviceSettingsAction>;
export type MiBoSavedHost = {instanceId:string;address:string;sshId?:string};
export type MiBoRemoteAccess = {enabled:boolean; pendingDevices?:string[]; state:"off"|"waiting"|"connecting"|"ready"|"active"|"unavailable"};
export type MiBoDeviceSettingsResult = { status: "done" | "declined" | "accepted" | "unconfirmed" | "updated-reporting-unconfirmed"; expiresAt?: number }
  | { ssh: EasyMintSshResult }
  | {
    connection: MiBoLinkStatus; hostUpdate?: MiBoHostUpdate; canInvite: boolean; lan?: { host?: string; addresses: string[] };
    remoteAccess?: MiBoRemoteAccess;
    savedHosts?: MiBoSavedHost[];
    canRestartGuard?: true;
    localProjects?: { instanceId: string; deviceId: string; enabled: boolean; commandsEnabled?: boolean; filesEnabled?: boolean; fileFolders?:string[]; writeDocuments?: boolean };
  };

const utf8 = new TextEncoder();
export const miBoDocumentWrite = z.object({
  operationId: z.uuid(),
  name: z.string().min(1).max(160).refine(name => name === name.trim() && !name.startsWith(".") &&
    !/[<>:"/\\|?*\x00-\x1f\u202a-\u202e\u2066-\u2069\p{Cs}]/u.test(name) &&
    !/^(?:con|nul|prn|aux|clock\$|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])\s*\./iu.test(name) &&
    /\.(?:md|txt)$/iu.test(name) && utf8.encode(name).length <= 255, "请提供单个 .md 或 .txt 文件名"),
  content: z.string().min(1).max(65536).refine(text =>
    !/[\x00\p{Cs}]/u.test(text) && utf8.encode(text).length <= 65536, "请提供 64 KiB 内的 UTF-8 文本"),
}).strict();

export const deviceActions = ["project-controls", "perform-pet", "device-status", "device-command", "projects", "history", "create", "send", "follow", "stop", "receipt", "conversation", "guide", "hold", "request-project-access", "export-file", "ordinary-file-search", "ordinary-file-read", "ordinary-file-export", "ordinary-file-write"] as const;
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

export type MiBoUpdateStep = "sending"|"receiving"|"received"|"unpacking"|"installing"|"restarting"|"verifying";
export interface MiBoUpdateProgress {
  /** Active stream (true), its frozen snapshot (false), or an HTTP/local observation (omitted). */
  live?: boolean;
  updateId?: string;
  step?: MiBoUpdateStep;
  failedStep?: MiBoUpdateStep;
  sent?: { bytes: number; total: number };
  received?: { bytes: number; total: number };
  rollback?: "attempting"|"succeeded"|"failed";
  triggeredBy?: string;
  confirmed?: boolean;
}
export interface MiBoHostUpdate { recovery?: MiBoRecovery; guardVersion?:string; availableGuard?:string; targetGuard?:string; current?: string; available?: string; instanceId?: string; target?: string; error?: string; actionable: boolean; detail: string; progress?: MiBoUpdateProgress; liveProgress?:boolean }
