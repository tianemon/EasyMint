import { getPreset } from "./platform-presets";

export const IMAGE_PRESETS = {
  ark: {
    name: "Volcengine Ark",
    url: "https://ark.cn-beijing.volces.com/api/v3",
    key: "https://ark.volcengine.com/region:cn-beijing/apikey",
    models: [
      "doubao-seedream-5-5-261028",
      "doubao-seedream-5-0-pro-260628",
      "doubao-seedream-5-0-flash-260915",
      "doubao-seedream-4-0-260415",
    ],
  },
  bailian: {
    name: "Alibaba Cloud Model Studio",
    url: "https://dashscope.aliyuncs.com/api/v1",
    key: "https://bailian.console.aliyun.com/cn-beijing/model/settings/api-key",
    models: ["qwen-image-2.0-pro", "qwen-image-2.0", "wan2.6-t2i", "wan2.6-image"],
  },
  siliconflow: {
    name: "SiliconFlow",
    url: "https://api.siliconflow.cn/v1",
    key: "https://cloud.siliconflow.cn/account/ak",
    models: ["Qwen/Qwen-Image", "Qwen/Qwen-Image-Edit-2509", "Kwai-Kolors/Kolors", "OpenMOSS-Team/MOSS-Image"],
  },
  tokenhub: {
    name: "Tencent Cloud TokenHub",
    url: "https://tokenhub.tencentmaas.com/v1",
    key: "https://console.cloud.tencent.com/tokenhub/apikey",
    models: ["hy-image-v3.5"],
  },
  bigmodel: {
    name: "Zhipu AI",
    url: "https://open.bigmodel.cn/api/paas/v4",
    key: "https://bigmodel.cn/usercenter/proj-mgmt/apikeys",
    models: ["glm-image"],
  },
  openai: {
    name: getPreset("openai")!.label,
    url: "https://api.openai.com/v1",
    key: "https://platform.openai.com/api-keys",
    models: ["gpt-image-2.6-flare", "gpt-image-2.6-sunburst", "gpt-image-2.5-flare", "gpt-image-2.5-sunburst"],
  },
  google: {
    name: getPreset("google")!.label,
    url: "https://generativelanguage.googleapis.com/v1beta",
    key: "https://aistudio.google.com/apikey",
    models: ["gemini-nano-banana-3", "gemini-3.1-flash-image", "gemini-3-pro-image", "gemini-3.1-flash-lite-image"],
  },
  openrouter: {
    name: getPreset("openrouter")!.label,
    url: "https://openrouter.ai/api/v1",
    key: "https://openrouter.ai/settings/keys",
    models: [] as string[],
  },
  compatible: { name: "OpenAI compatible", url: "", key: "", models: [] as string[] },
};
export type ImageProvider = keyof typeof IMAGE_PRESETS;
export const isImageProvider = (id: string): id is ImageProvider => Object.hasOwn(IMAGE_PRESETS, id);
export const isOpenAIImages = (kind?: string) => kind === "openai" || kind === "compatible";

// Match a custom chat provider by its actual service address, never by an editable name.
export function sharedImageUrl(kind: ImageProvider, id: string, raw?: string) {
  const official = IMAGE_PRESETS[kind].url;
  if (!official) return;
  const base = raw?.trim().replace(/\/+$/, "");
  if (!base) return id === kind && getPreset(kind) ? official : undefined;
  if (base === official) return official;
  if (
    kind === "bailian" &&
    /^https:\/\/(?:dashscope(?:-intl|-us)?\.aliyuncs\.com|[a-z0-9-]+\.(?:cn-beijing|ap-southeast-1|us-east-1)\.maas\.aliyuncs\.com)\/(?:compatible-mode\/v1|api\/v1)$/.test(
      base,
    )
  )
    return base.replace(/compatible-mode\/v1$/, "api/v1");
  if (kind === "google" && base === official + "/openai") return official;
  if (id === kind && (kind === "openai" || kind === "openrouter")) return base;
}

export function imageLimits(kind: string | undefined, model: string) {
  switch (kind) {
    case "ark":
      return { maxReferences: model.includes("seedream-4-") ? 14 : 10 };
    case "bailian":
      return {
        maxReferences: model === "wan2.6-t2i" ? 0 : model === "wan2.6-image" ? 4 : 3,
        requiresReference: model === "wan2.6-image",
      };
    case "siliconflow":
      return {
        maxReferences: model.includes("Image-Edit") ? 3 : model.includes("Kolors") ? 1 : 0,
        requiresReference: model.includes("Image-Edit"),
      };
    case "tokenhub":
      return { maxReferences: 5 };
    case "bigmodel":
      return { maxReferences: 0 };
    case "google":
      return { maxReferences: 14 };
    default:
      return undefined;
  }
}
