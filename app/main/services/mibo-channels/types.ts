import type { MiBoChannelField } from "../../../shared/mibo-connections";

export const channelImageMaxBytes = 5 * 1024 * 1024;
export const channelImageLimit = 4;

/** Adapter-validated media reference. Resolving it is an authorized ingress action. */
export interface ChannelImage {
  /** null confirms an optional reference contained no image; an unreadable advertised image throws. */
  load(signal: AbortSignal): Promise<Uint8Array | null>;
}

export function groupDisplayName(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  const cleaned = value.slice(0, 512).replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]+/gu, " ").trim();
  return Array.from(cleaned).slice(0, 64).join("").trim() || undefined;
}

export interface ChannelMessage {
  /** Only explicitly verified peer-to-peer events may ever use the owner's context. */
  direct?: boolean;
  /** Verified by the adapter only for a supported group event. */
  groupId?: string;
  /** False only for an authenticated ordinary event not explicitly directed at the bot. */
  groupMentioned?: false;
  /** Provider-reported label for this authenticated group, for settings display only. */
  groupDisplayName?: string;
  senderDisplayName?: string;
  /** Platform-reported bot account label, never an identity or a sender nickname. */
  botDisplayName?: string;
  /** Opaque provider-only, never included in model/UI data. */
  route?: string;
  externalId: string;
  peerId: string;
  senderId: string;
  text: string;
  images?: readonly ChannelImage[];
  /** 只使用收到这条消息时的平台会话及凭据，禁止按模型输出选择目的地。 */
  reply(text: string, signal?: AbortSignal): Promise<void>;
}

export type GroupNameLookup = (groupId: string, signal: AbortSignal) => Promise<string | undefined>;

export type RestoreChannelReply = (route: string, text: string, signal?: AbortSignal) => Promise<void>;

export interface ChannelOptions {
  credentials: Record<string, string>;
  signal: AbortSignal;
  /** 上次成功接收后的分页游标，随机器人身份切换而失效。 */
  cursor?: string;
  receiveOrdinaryGroup?(id: string): boolean;
  resolveGroupName?(lookup: GroupNameLookup): void;
  restoreReply?(send: RestoreChannelReply): void;
  saveCursor?(cursor: string): void;
  observePairingSender?(id: string, receivedAt: number): void;
  status(state: "connecting" | "connected" | "error", safeError?: string): void;
  receive(message: ChannelMessage): Promise<void>;
}

export interface ChannelTransport {
  supportsGroups?: boolean;
  supportsOrdinaryGroups?: true;
  id: string;
  name: string;
  description: string;
  fields: MiBoChannelField[];
  /** 长连接运行期间不返回。取消时释放连接，意外结束由主机退避重试。 */
  start(options: ChannelOptions): Promise<void>;
}

/** A newer connection owns the bot. Automatic retries would evict each other. */
export class ChannelSupersededError extends Error {}
