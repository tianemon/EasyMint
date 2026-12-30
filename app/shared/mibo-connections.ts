import type { PetPersona } from "./mibo-pet";

export const miboGroupTools = ["web", "feedback", "references"] as const;
export type MiBoGroupTool = typeof miboGroupTools[number];
export interface MiBoGroupFeedback {
  id: string;
  createdAt: number;
  /** 本群内匿名标识，不含平台账号。 */
  sender: string;
  text: string;
}

/** 仅用于此群公开回复的设置，空值不继承本人的称呼和私人提示。 */
export interface MiBoGroupDefaults {
  /** 群覆盖省略时继承通用设置，空数组明确禁用全部。 */
  tools?: MiBoGroupTool[];
  duties: string;
  style?: PetPersona;
  mode: "short" | "long";
  /** 0 分别停用；短会话至少保留一项。 */
  ttlMinutes: number;
  maxRounds: number;
  maxChars: number;
}
export interface MiBoSaveGroupDefaults {
  instanceId: string;
  id: "group-defaults";
  revision: number;
  groupDefaults: MiBoGroupDefaults;
}
export interface MiBoGroupChatSettings extends Partial<MiBoGroupDefaults> {
  receiveMode?: "mentions" | "all";
  replyMode?: "mentions" | "model";
  groupId: string;
  duties: string;
  style?: PetPersona;
}

/** 凭据只在保存请求中出现；读取时密钥只返回已配置的字段名。 */
export interface MiBoChannelField {
  key: string;
  label: string;
  secret: boolean;
  required: boolean;
  hint?: string;
}

export interface MiBoGroupForwarding {
  enabled: boolean;
  rules: string[];
}

export interface MiBoChannelView {
  id: string;
  name: string;
  description: string;
  fields: MiBoChannelField[];
  values: Record<string, string>;
  configuredSecrets: string[];
  secretLengths?: Record<string, number>;
  enabled: boolean;
  revision: number;
  /** 旧版协议兼容字段，仅回显已绑定本人的 ID 或空数组，不参与授权。 */
  allowedSenders: string[];
  /** 缺省保留，空串解绑；只有显式绑定的本人私聊接入主上下文。 */
  ownerSenderId?: string;
  /** 默认即时唤醒；关闭后每分钟轮询。 */
  autoWake?: boolean;
  historyCount?: number;
  status: "disabled" | "connecting" | "connected" | "error";
  error?: string;
  lastReceivedAt?: number;
  lastReplyAt?: number;
  /** Verified by the platform at pairing; discovery only, never an authorization. */
  pairingSenderId?: string;
  /** QQ setup only: ephemeral and visible only to management clients, never model tools. */
  qqPairing?: { code: string; expiresAt: number };
  /** Verified QQ group mentions do not require member approval. */
  groupMentionsOpen?: true;
  lastSenderId?: string;
  lastSenderDirect?: boolean;
  /** 仅支持群配置的通道返回。已发现群来自当前机器人实际收到的事件，最新在前。 */
  groupForwarding?: MiBoGroupForwarding;
  groupChat?: { lastGroupId?: string; knownGroupIds: string[]; groupNames?: Record<string, string>; capabilities?: { receiveAll?: true; modelReply?: true }; groups: MiBoGroupChatSettings[] };
  /** 只返回给发起扫码的管理设备。二维码按纯文本在本机绘制，不作为 URL 加载。 */
  login?: { loginId: string; challengeId?: string; state: "pending" | "scanned" | "pin_required" | "error"; qrContent?: string; error?: string };
}

/** Management-only. Last 24 hours of verified group mentions, not chat content. */
export interface MiBoGroupTraffic {
  channel: "qq";
  groupId: string;
  received: number;
  blocked: number;
  lastAt: number;
  /** Peak per minute in the latest incident. Member is a per-room alias. */
  alert?: { id: string; at: number; lastAt: number; kind: "member" | "group"; count: number; member?: string };
}

export interface MiBoDisplayPreference { enabled: boolean; revision: number }
export interface MiBoSaveDisplayPreference extends MiBoDisplayPreference { id: "chat-display"; instanceId: string }

export interface MiBoHostConnections {
  platformChatDisplay?: MiBoDisplayPreference;
  groupTraffic?: MiBoGroupTraffic[];
  instanceId: string;
  channels: MiBoChannelView[];
  groupDefaults?: MiBoGroupDefaults & { revision: number };
  resetGroup?: { id: string; groupId: string };
}

export interface MiBoSaveHostConnection {
  instanceId: string;
  id: string;
  revision: number;
  enabled: boolean;
  /** 密钥留空或缺省保留旧值；明确删除用 clearSecrets。 */
  values: Record<string, string>;
  /** 仅供旧主机识别。当前主机忽略此字段。 */
  allowedSenders?: string[];
  /** 缺省保留，空串解绑；只有显式绑定的本人私聊接入主上下文。 */
  ownerSenderId?: string;
  /** 默认即时唤醒；关闭后每分钟轮询。 */
  autoWake?: boolean;
  clearSecrets?: string[];
  /** 缺省保留，传空数组清除群设置，不影响本人账号。 */
  groupForwarding?: MiBoGroupForwarding;
  groupChat?: { groups: MiBoGroupChatSettings[]; toolsEdited?: true };
}

export const miboConnectionLimits = { senders: 128, sender: 256, value: 4096, groups: 64, forwardingRules: 20, forwardingRule: 500, duties: 2000 } as const;

export function validMiBoSenderId(value: string): boolean {
  return value.length > 0 && value.length <= miboConnectionLimits.sender && !/[\s,，\p{Cc}\p{Cf}]/u.test(value);
}

export interface MiBoWeixinLoginRequest {
  instanceId: string;
  revision: number;
}

export interface MiBoWeixinLoginCancel extends MiBoWeixinLoginRequest {
  loginId: string;
}

export interface MiBoWeixinLoginPin extends MiBoWeixinLoginCancel {
  challengeId: string;
  pin: string;
}

export interface MiBoClearHostConnectionHistory {
  instanceId: string;
  id: string;
  revision: number;
  confirmed: true;
  groupId?: string;
}
