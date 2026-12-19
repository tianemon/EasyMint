export interface ModelReference { provider: string; model: string }

/**
 * 自定义生图端点的内部 provider 前缀。
 *
 * 为什么需要前缀：`NativeConfig.view()` 会把「有凭据的 runtime provider」全部投影成供应商条目，
 * 内部端点混进去会和「添加供应商」的重复判定、编辑、删除纠缠。UI 侧靠这个前缀把它们排除。
 */
export const CUSTOM_IMAGE_PREFIX = "em-image-";

/** 一个端点 = 一个 SDK provider + 一个 image 模型（各自独立 baseUrl 与 key）。 */
export interface CustomImageEndpoint {
  /** 稳定的内部 provider id；用下标当 id 会让删除中间项后的引用全部漂移。 */
  id: string;
  name: string;
  /** `openai` = 内置的 OpenAI images 协议；`template` = 用户自填请求映射。 */
  protocol: "openai" | "template";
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

export interface NativeAiSettings {
  imageModel?: ModelReference;
  /** SHA-256 of the selected image destination and a user-approved global note. */
  imageMemoryKeys?: string[];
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
  if (protocol !== "openai" && protocol !== "template") throw new Error("自定义生图端点协议无效");
  const baseUrl = text("baseUrl");
  let url: URL;
  try { url = new URL(baseUrl); } catch { throw new Error("自定义生图端点地址无效"); }
  // 主进程会直接请求这个地址，非 http(s) 一律拒绝。
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("自定义生图端点只支持 http(s)");
  const model = text("model");
  const endpoint: CustomImageEndpoint = {
    id, protocol, baseUrl, model, apiKey: text("apiKey", false), name: text("name", false) || model,
  };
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
  const v = value as { imageMemoryKeys?:unknown; imageModel?: unknown; autoRouting?: { planning?: unknown; execution?: unknown }; customImages?: unknown };
  const result: NativeAiSettings = {
    ...(v.imageModel ? { imageModel: ref(v.imageModel) } : {}),
    ...(v.autoRouting ? { autoRouting: { planning: ref(v.autoRouting.planning), execution: ref(v.autoRouting.execution) } } : {}),
  };
  if(result.imageModel&&Array.isArray(v.imageMemoryKeys)&&v.imageMemoryKeys.length<=12&&
      v.imageMemoryKeys.every(key=>typeof key==="string"&&/^[0-9a-f]{64}$/u.test(key))){
    result.imageMemoryKeys=[...new Set<string>(v.imageMemoryKeys)];
  }
  if (v.customImages !== undefined) {
    if (!Array.isArray(v.customImages)) throw new Error("自定义生图端点必须是数组");
    const endpoints = v.customImages.map(parseEndpoint);
    if (new Set(endpoints.map(endpoint => endpoint.id)).size !== endpoints.length) throw new Error("自定义生图端点 id 重复");
    result.customImages = endpoints;
  }
  return result;
}

export function imageMemoryScope(model:ModelReference,custom:CustomImageEndpoint[]=[]){
  const target=custom.find(item=>item.id===model.provider);
  return JSON.stringify([model.provider,model.model,target?.baseUrl,target?.protocol,target?.path]);
}
export const imageMemoryKeyInput=(scope:string,text:string)=>JSON.stringify([scope,text]);
