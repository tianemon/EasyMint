import { IMAGE_PRESETS, isImageProvider, type ImageProvider } from "./image-providers";
export interface ModelReference {
  provider: string;
  model: string;
}

/**
 * 自定义生图端点的内部 provider 前缀。
 *
 * 为什么需要前缀：`NativeConfig.view()` 会把「有凭据的 runtime provider」全部投影成供应商条目，
 * 内部端点混进去会和「添加供应商」的重复判定、编辑、删除纠缠。UI 侧靠这个前缀把它们排除。
 */
export const CUSTOM_IMAGE_PREFIX = "em-image-";

export const imageEnabled = (settings?: NativeAiSettings) => settings?.imageEnabled ?? !!settings?.imageModel;
export const imageToolsAvailable = (settings?: NativeAiSettings) => imageEnabled(settings) && !!settings?.imageModel;

export function imageModelIds(endpoint: CustomImageEndpoint) {
  return [
    ...new Set([
      endpoint.model,
      ...(endpoint.customModel ? [endpoint.customModel] : []),
      ...(endpoint.protocol === "template" ? [] : IMAGE_PRESETS[endpoint.protocol].models),
    ]),
  ];
}

export interface CustomImageEndpoint {
  /** 稳定的内部 provider id；用下标当 id 会让删除中间项后的引用全部漂移。 */
  id: string;
  name: string;
  /** `openai` = 内置的 OpenAI images 协议；`template` = 用户自填请求映射。 */
  protocol: ImageProvider | "template";
  keySource?: string;
  /** Keep a manually entered ID available after selecting a built-in default. */
  customModel?: string;
  baseUrl: string;
  model: string;
  /**
   * 明文存在 `em-settings.json`（0600）里。刻意**不**写 `auth.json`：那是 pi 的凭据真源，
   * 往里塞内部 provider 会让导入 pi 配置、删除供应商等既有逻辑把它当成用户供应商。
   */
  apiKey: string;
  /** 以下四项仅 `protocol === "template"` 使用。 */
  path?: string;
  body?: string;
  /** 响应里取图片的点路径，如 `data[0].b64_json` 或 `data[0].url`。 */
  imagePath?: string;
  auth?: "bearer" | "x-api-key" | "header";
  headerName?: string;
}

export interface ImagePrompt {
  id: string;
  title: string;
  prompt: string;
  isDefault?: boolean;
}

export function sameImagePrompt(a: ImagePrompt, b: ImagePrompt) {
  return a.id === b.id || a.prompt.trim().replace(/\r\n/g, "\n") === b.prompt.trim().replace(/\r\n/g, "\n");
}

export interface NativeAiSettings {
  imageEnabled?: boolean;
  imageDefaults?: ModelReference[];
  imageModel?: ModelReference;
  imagePrompts?: ImagePrompt[];
  autoRouting?: { planning: ModelReference; execution: ModelReference };
  customImages?: CustomImageEndpoint[];
}

export const AUTO_MODEL_ID = "easymint-auto";

const ENDPOINT_ID = new RegExp(`^${CUSTOM_IMAGE_PREFIX}[a-z0-9-]{1,32}$`);

function parseEndpoint(input: unknown): CustomImageEndpoint {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("自定义生图端点格式无效");
  const raw = input as Record<string, unknown>;
  const text = (key: string, required = true): string => {
    const value = raw[key];
    if (typeof value !== "string") throw new Error(`自定义生图端点缺少 ${key}`);
    const trimmed = value.trim();
    if (required && !trimmed) throw new Error(`自定义生图端点缺少 ${key}`);
    return trimmed;
  };
  const id = text("id");
  if (!ENDPOINT_ID.test(id)) throw new Error("自定义生图端点 id 无效");
  const protocol = text("protocol");
  if (!isImageProvider(protocol) && protocol !== "template") throw new Error("自定义生图端点协议无效");
  const baseUrl = text("baseUrl");
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error("自定义生图端点地址无效");
  }
  // 主进程会直接请求这个地址，非 http(s) 一律拒绝。
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("自定义生图端点只支持 http(s)");
  const model = text("model");
  const endpoint: CustomImageEndpoint = {
    id,
    protocol,
    baseUrl,
    model,
    apiKey: text("apiKey", false),
    name: text("name", false) || model,
  };
  if (protocol !== "template" && typeof raw.keySource === "string" && raw.keySource && !endpoint.apiKey)
    endpoint.keySource = raw.keySource;
  if (protocol !== "template" && protocol !== "openrouter" && typeof raw.customModel === "string" && raw.customModel.trim())
    endpoint.customModel = raw.customModel.trim();
  if (protocol === "template") {
    endpoint.path = text("path");
    endpoint.body = text("body");
    endpoint.imagePath = text("imagePath");
    const auth = text("auth", false) || "bearer";
    if (auth !== "bearer" && auth !== "x-api-key" && auth !== "header") throw new Error("自定义生图端点鉴权方式无效");
    endpoint.auth = auth;
    if (auth === "header") endpoint.headerName = text("headerName");
  }
  return endpoint;
}

export function parseNativeAiSettings(value: unknown): NativeAiSettings {
  if (value === undefined) return {};
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid native AI settings");
  const ref = (input: unknown): ModelReference => {
    const v = input as Partial<ModelReference> | undefined;
    if (!v || typeof v.provider !== "string" || !v.provider.trim() || typeof v.model !== "string" || !v.model.trim()) {
      throw new Error("Select a provider and model");
    }
    if (v.model === AUTO_MODEL_ID) throw new Error("Select a physical model");
    return { provider: v.provider, model: v.model };
  };
  const v = value as {
    imageEnabled?: unknown;
    imageDefaults?: unknown;
    imagePrompts?: unknown;
    imageModel?: unknown;
    autoRouting?: { planning?: unknown; execution?: unknown };
    customImages?: unknown;
  };
  const result: NativeAiSettings = {
    ...(typeof v.imageEnabled === "boolean" ? { imageEnabled: v.imageEnabled } : {}),
    ...(Array.isArray(v.imageDefaults) ? { imageDefaults: v.imageDefaults.map(ref) } : {}),
    ...(v.imageModel ? { imageModel: ref(v.imageModel) } : {}),
    ...(v.autoRouting
      ? { autoRouting: { planning: ref(v.autoRouting.planning), execution: ref(v.autoRouting.execution) } }
      : {}),
  };
  if (v.imagePrompts !== undefined) {
    if (!Array.isArray(v.imagePrompts)) throw new Error("Invalid image prompt list");
    const ids = new Set<string>();
    let hasDefault = false;
    result.imagePrompts = v.imagePrompts.map((item) => {
      if (
        !item ||
        typeof item.id !== "string" ||
        !item.id.trim() ||
        ids.has(item.id) ||
        typeof item.title !== "string" ||
        !item.title.trim() ||
        typeof item.prompt !== "string" ||
        !item.prompt.trim()
      )
        throw new Error("Invalid image prompt");
      ids.add(item.id);
      const isDefault = item.isDefault === true;
      if (isDefault && hasDefault) throw new Error("Only one default image prompt is allowed");
      hasDefault ||= isDefault;
      return { id: item.id, title: item.title.trim(), prompt: item.prompt.trim(), ...(isDefault ? { isDefault } : {}) };
    });
  }
  if (v.customImages !== undefined) {
    if (!Array.isArray(v.customImages)) throw new Error("自定义生图端点必须是数组");
    const endpoints = v.customImages.map(parseEndpoint);
    if (new Set(endpoints.map((endpoint) => endpoint.id)).size !== endpoints.length)
      throw new Error("自定义生图端点 id 重复");
    result.customImages = endpoints;
  }
  return result;
}

/** Each window writes just its edited fields. Explicit null clears a selection. */
export type NativeAiEdit = {
  importedId?: string;
  base: NativeAiSettings;
  changes: { [K in keyof NativeAiSettings]?: NativeAiSettings[K] | null };
};

export function mergeNativeAiEdit(current: NativeAiSettings, edit: NativeAiEdit): NativeAiSettings {
  const base = parseNativeAiSettings(edit.base);
  const next = parseNativeAiSettings({ ...current, ...edit.changes });
  for (const key of Object.keys(edit.changes) as (keyof NativeAiSettings)[]) {
    const live = JSON.stringify(current[key]);
    if (live !== JSON.stringify(base[key]) && live !== JSON.stringify(next[key])) {
      throw new Error("Native AI settings changed in another window");
    }
  }
  return next;
}
