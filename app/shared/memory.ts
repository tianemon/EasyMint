/** Memory settings and Markdown editing contracts shared with the renderer. */
export const miBoMaintenanceRequestsPerDay=4;
export type MemoryMode = "record" | "use" | "off";
export const MEMORY_DOCUMENT_FILES = { global: "MEMORY.md", bot: "BOT_MEMORY.md" } as const;
export type MemoryDocumentScope = keyof typeof MEMORY_DOCUMENT_FILES;
export interface MemorySettings {
  enabled: boolean;
  background: boolean;
  enabledAt?: number;
}
export const DEFAULT_MEMORY_SETTINGS: MemorySettings = { enabled: true, background: true };
export function parseMemorySettings(raw: unknown): MemorySettings {
  // 配置"缺失"与"损坏"必须区分：缺失用产品默认（开启），损坏则失败关闭——
  // 否则一个被写坏的字段会让后台分析（调用模型、外发上下文）自动打开。
  if (raw !== undefined && (raw === null || typeof raw !== "object" || Array.isArray(raw)))
    return { enabled: false, background: false };
  const r = raw && typeof raw === "object" ? raw as Partial<MemorySettings> : {};
  if ((r.enabled !== undefined && typeof r.enabled !== "boolean") ||
      (r.background !== undefined && typeof r.background !== "boolean") ||
      (r.enabledAt !== undefined && (typeof r.enabledAt !== "number" || !Number.isFinite(r.enabledAt))))
    return { enabled: false, background: false };
  // 未配置时按默认开启；只有显式写 false 才算关闭。
  const enabled = typeof r.enabled === "boolean" ? r.enabled : DEFAULT_MEMORY_SETTINGS.enabled;
  const background = typeof r.background === "boolean" ? r.background : DEFAULT_MEMORY_SETTINGS.background;
  return { enabled,
    background,
    ...(typeof r.enabledAt === "number" && Number.isFinite(r.enabledAt) ? { enabledAt: r.enabledAt } : {}) };
}

export interface MemoryDocument { file: string; content: string; hash: string }
export interface MemoryView { settings: MemorySettings; status: { pending: number; error?: string } }
export interface MemoryApi {
  onChanged(callback: (settings?: MemorySettings, session?: { sessionId: string; mode: MemoryMode }) => void): () => void;
  state(): Promise<MemoryView>;
  configure(patch: Partial<Pick<MemorySettings, "enabled" | "background">>): Promise<MemorySettings>;
  readDocument(scope?: MemoryDocumentScope): Promise<MemoryDocument>;
  saveDocument(content: string, hash: string, scope?: MemoryDocumentScope): Promise<MemoryDocument>;
  sessionMode(sessionId: string, mode?: MemoryMode): Promise<MemoryMode>;
}
