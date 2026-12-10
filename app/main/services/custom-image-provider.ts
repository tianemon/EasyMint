/**
 * 自定义生图端点 → SDK provider 注册。
 *
 * 协议适配与请求映射都在本文件里，**不改 SDK**：`ModelRuntime.registerProvider` 的
 * `images` 字段接受「api 名 → 实现」映射，`models[].type === "image"` 让模型进 image 目录，
 * 之后 `getAvailableOfType("image")` 与 `generateImages` 都按 SDK 既有路径工作。
 *
 * 每个端点注册成独立 provider：注册接口的 `apiKey` 是 provider 级的，多个端点共用一把 key
 * 做不到，所以 id 必须稳定（不能用数组下标，删中间项会让引用漂移）。
 */
import type { ModelRuntime, ProviderModelConfig } from "@earendil-works/pi-coding-agent";
import type { ImageContent, ImagesFunction } from "@earendil-works/pi-ai";
import { CUSTOM_IMAGE_PREFIX, type CustomImageEndpoint } from "../../shared/native-ai";

const MAX_BYTES = 40 * 1024 * 1024;
const TIMEOUT_MS = 120_000;

/** api 名加 `em-` 前缀，避开 SDK 内置的 `openrouter-images` / `pi-image`，未来上游加同名实现也不会撞。 */
const apiOf = (endpoint: CustomImageEndpoint) => `em-${endpoint.protocol}-images`;

export function syncCustomImageProviders(runtime: ModelRuntime, endpoints: readonly CustomImageEndpoint[] = []): void {
  const wanted = new Set(endpoints.map(endpoint => endpoint.id));
  for (const id of runtime.getRegisteredProviderIds()) {
    if (!id.startsWith(CUSTOM_IMAGE_PREFIX) || wanted.has(id)) continue;
    // 单个端点出问题不能拖垮整个模型运行时：refresh 是全局入口，抛错会让消息与设置一起失败。
    try { runtime.unregisterProvider(id); }
    catch (error) { console.warn("[image] 注销生图端点失败", id, String(error)); }
  }
  for (const endpoint of endpoints) {
    const model: ProviderModelConfig = {
      id: endpoint.model, name: endpoint.name, type: "image", api: apiOf(endpoint),
      // 第一版只做文生图：`generate_image` 收到参考图时会据此直接报「不支持参考图」，
      // 各家的图生图协议（multipart / base64 数组 / URL 引用）差异太大，模板统一不了。
      input: ["text"], output: ["image"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    };
    try {
      runtime.registerProvider(endpoint.id, {
        name: endpoint.name,
        baseUrl: endpoint.baseUrl,
        ...(endpoint.apiKey ? { apiKey: endpoint.apiKey } : {}),
        images: { [apiOf(endpoint)]: { generateImages: createGenerator(endpoint) } },
        models: [model],
      });
    } catch (error) { console.warn("[image] 注册生图端点失败", endpoint.id, String(error)); }
  }
}

function createGenerator(endpoint: CustomImageEndpoint): ImagesFunction {
  return async (model, context, options) => {
    const base = { api: model.api, provider: model.provider, model: model.id, output: [] as ImageContent[], timestamp: Date.now() };
    try {
      const prompt = context.input
        .filter((item): item is Extract<typeof item, { type: "text" }> => item.type === "text")
        .map(item => item.text).join("\n\n").trim();
      if (!prompt) throw new Error("生图请求需要文本提示词");
      const signal = mergeSignal(options?.signal);
      const payload = endpoint.protocol === "openai"
        ? { model: model.id, prompt, n: 1, size: "1024x1024", response_format: "b64_json" }
        : renderBody(endpoint.body ?? "", model.id, prompt);
      // 主进程 fetch 已被 system-proxy 接管，这里直接用全局实现即可跟随系统代理。
      const data = await postJson(requestUrl(endpoint, model.baseUrl), payload, authHeaders(endpoint, options?.apiKey), signal);
      const path = endpoint.protocol === "openai" ? "data[0].b64_json" : endpoint.imagePath ?? "";
      const image = await extractImage(data, path, signal);
      return { ...base, output: [image], stopReason: "stop" };
    } catch (error) {
      return options?.signal?.aborted
        ? { ...base, stopReason: "aborted" }
        : { ...base, stopReason: "error", errorMessage: error instanceof Error ? error.message : String(error) };
    }
  };
}

function requestUrl(endpoint: CustomImageEndpoint, baseUrl: string): URL {
  const base = baseUrl.replace(/\/+$/u, "");
  const url = endpoint.protocol === "openai"
    ? new URL(`${base}/images/generations`)
    // path 允许绝对地址；相对路径按 baseUrl 解析
    : new URL(endpoint.path ?? "", `${base}/`);
  // 主进程会直接请求它：端点自身已在解析期校验过 http(s)，但 template 的 path 是自由文本，
  // 绝对地址可以换成别的协议，必须在这里再拦一次。
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("生图端点只支持 http(s)");
  return url;
}

function renderBody(template: string, model: string, prompt: string): unknown {
  const json = (value: string) => JSON.stringify(value).slice(1, -1);
  const text = template.replaceAll("{{model}}", json(model)).replaceAll("{{prompt}}", json(prompt));
  try { return JSON.parse(text); }
  catch { throw new Error("请求体模板不是合法 JSON"); }
}

function authHeaders(endpoint: CustomImageEndpoint, apiKey?: string): Record<string, string> {
  if (!apiKey) return {};
  if (endpoint.protocol === "openai" || (endpoint.auth ?? "bearer") === "bearer") return { authorization: `Bearer ${apiKey}` };
  if (endpoint.auth === "x-api-key") return { "x-api-key": apiKey };
  return { [endpoint.headerName ?? "authorization"]: apiKey };
}

async function postJson(url: URL, body: unknown, headers: Record<string, string>, signal: AbortSignal): Promise<unknown> {
  const res = await fetch(url, {
    method: "POST", signal,
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  // 失败响应只读前缀：错误体通常是几行说明，读满 40 MiB 上限纯属浪费内存与时间。
  if (!res.ok) throw new Error(`生图端点返回 ${res.status}：${await readPrefix(res, 300)}`);
  const raw = await readLimited(res);
  try { return JSON.parse(raw.toString("utf8")); }
  catch { throw new Error("生图端点返回的不是 JSON"); }
}

/** 流式限大小：先 `arrayBuffer()` 再判断会把超限响应整块读进内存。 */
async function readLimited(res: Response): Promise<Buffer> {
  if (!res.body) return Buffer.alloc(0);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new Error("生图响应超过 40 MiB 上限");
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

async function readPrefix(res: Response, limit: number): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    while (size < limit) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(Buffer.from(value));
      size += value.length;
    }
  } finally { await reader.cancel().catch(() => {}); }
  return Buffer.concat(chunks).toString("utf8").slice(0, limit);
}

async function extractImage(data: unknown, path: string, signal: AbortSignal): Promise<ImageContent> {
  const value = pick(data, path);
  if (typeof value !== "string" || !value.trim()) throw new Error(`响应里取不到图片（${path}）`);
  if (value.startsWith("data:")) {
    const match = /^data:([\w/+.-]+);base64,(.+)$/su.exec(value);
    if (!match) throw new Error("图片 data URL 格式无效");
    return { type: "image", data: match[2]!, mimeType: match[1]! };
  }
  if (/^https?:\/\//iu.test(value)) {
    const res = await fetch(new URL(value), { signal });
    if (!res.ok) throw new Error(`下载图片失败：${res.status}：${await readPrefix(res, 300)}`);
    const raw = await readLimited(res);
    return { type: "image", data: raw.toString("base64"), mimeType: sniffMime(raw) };
  }
  const bytes = Buffer.from(value, "base64");
  if (!bytes.length) throw new Error("图片内容为空");
  // 多数端点只给 b64 不给 mime；EM 的工具会二次校验 mime 与实际字节一致，猜错会被判「无效图片」。
  return { type: "image", data: value, mimeType: sniffMime(bytes) };
}

/** 买不起 mime 声明的端点靠魔数判断：工具端会再校验一次，这里猜错就是一次失败。 */
function sniffMime(bytes: Buffer): string {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "image/jpeg";
  if (bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  return "image/png";
}

function pick(root: unknown, path: string): unknown {
  return path.replace(/\[(\d+)\]/gu, ".$1").split(".").filter(Boolean)
    .reduce<unknown>((acc, key) => (acc && typeof acc === "object" ? (acc as Record<string, unknown>)[key] : undefined), root);
}

function mergeSignal(signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}
