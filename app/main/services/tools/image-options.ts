import { imageDimensions, standardRatio } from "../../../shared/image-dimensions";
import { z } from "zod";
import type { ImageContent } from "@earendil-works/pi-ai";

const file = z.string().min(1);
export const imageInput = z
  .object({
    prompt: z
      .string()
      .trim()
      .min(1)
      .describe("本次画面要求，含要原样出现的文字。改图时说明改哪里、保留什么。已选通用提示词会自动合并，无需复述。"),
    provider: file.optional().describe("生图供应商 ID，独立于聊天供应商。省略用默认值，切换时用目录中的 provider。"),
    model: file
      .optional()
      .describe("所选供应商下的模型 ID，省略用该供应商的默认模型。跨供应商指定模型时同时传 provider。"),
    preset: z
      .string()
      .optional()
      .describe("生图通用提示词 ID。省略沿用默认风格（若有），空字符串仅本次停用。临时风格直接写入 prompt。"),
    output_path: file.optional().describe("项目内新文件的路径，不带扩展名。默认自动命名，目录须已存在，不覆盖原图。"),
    reference_paths: z
      .array(file)
      .min(1)
      .max(16)
      .optional()
      .describe(
        "按顺序传入附件或上次成图的本地路径，首张为编辑目标。每张 PNG、JPEG 或 WebP ≤10 MiB，数量依模型而定。勿传 URL 或 Base64。",
      ),
    aspect_ratio: z
      .string()
      .regex(/^[1-9]\d*:[1-9]\d*$/)
      .optional()
      .describe("宽:高，如横屏 16:9、竖屏 9:16。可单用或搭配 1080p 等档位。"),
    size: z
      .union([file, z.number().int().positive()])
      .optional()
      .describe(
        "如 720p、1080p、1440p、4K、auto 或 宽x高。1080p 默认横向，明确像素时省略 aspect_ratio。实际尺寸依模型适配。",
      ),
    count: z
      .number()
      .int()
      .min(1)
      .max(10)
      .optional()
      .describe("OpenAI 图像协议单次生成的图片数，默认 1，多张会增加费用。"),
    quality: z
      .enum(["low", "medium", "high", "xhigh", "max", "auto"])
      .optional()
      .describe("OpenAI 渲染质量。xhigh 和 max 适用于 GPT Image 2.5/2.6 的 Flare 与 Sunburst。"),
    complexity: z
      .enum(["low", "medium", "high"])
      .optional()
      .describe("GPT Image 2.6 的画面规划复杂度，独立于渲染质量。"),
    background: z
      .enum(["auto", "opaque", "transparent"])
      .optional()
      .describe("OpenAI 背景。透明背景需模型支持，使用 PNG 或 WebP。"),
    format: z
      .enum(["png", "jpeg", "webp", "gif"])
      .optional()
      .describe("OpenAI 输出格式。GIF 需模型及账号支持，不能配合蒙版或压缩。"),
    compression: z.number().int().min(0).max(100).optional().describe("仅在 format 为 jpeg 或 webp 时传压缩百分比。"),
    frame_count: z.number().int().min(2).max(16).optional().describe("仅 GIF，动画帧数，默认 9。"),
    frame_duration_ms: z
      .number()
      .int()
      .min(1)
      .max(655350)
      .optional()
      .describe("仅 GIF，每帧时长，建议 20–2000 毫秒，默认 200。"),
    mask_path: file
      .optional()
      .describe("OpenAI 局部编辑。传与首张 PNG 参考图等大的 PNG 蒙版路径，全透明区域为编辑区。与 markup_path 互斥。"),
    markup_path: file
      .optional()
      .describe(
        "GPT Image 2.5/2.6 的标注引导编辑。传与首张参考图等大的透明 PNG 标注层路径，在 prompt 说明标注含义。与 mask_path 互斥。",
      ),
  })
  .strict();
type Request = z.infer<typeof imageInput>;

export function openAiCapabilities(model: string) {
  const latest = /^gpt-image-2\.6(?:-|$)/.test(model);
  const modern = latest || /^gpt-image-2\.5(?:-|$)/.test(model);
  const first = /^gpt-image-1(?:[.-]|$)/.test(model);
  return {
    maxReferences: 16,
    maxOutputs: 10,
    mask: true,
    markup: modern,
    transparent: latest || first,
    gif: latest ? "requires_preview_access" : false,
    complexity: latest,
    extendedQuality: modern,
  };
}

function openAiSize(dimensions: ReturnType<typeof imageDimensions>, model: string) {
  const { value, pixels, shape, tier, preset, ratio: requestedRatio } = dimensions;
  if (requestedRatio !== undefined && !(requestedRatio >= 1 / 3 && requestedRatio <= 3))
    throw new Error("Aspect ratio must be between 1:3 and 3:1.");
  if (!pixels && !tier && value && value !== "auto")
    throw new Error("Use 720p, 1080p, 1440p, 4K, WIDTHxHEIGHT or auto.");
  if (!pixels && !tier && shape === undefined) return "auto";
  const ratio = shape ?? (tier === "1K" ? 1 : 16 / 9);
  if (!(ratio >= 1 / 3 && ratio <= 3)) throw new Error("Aspect ratio must be between 1:3 and 3:1.");
  // GPT Image 1 has only three fixed canvases.
  if (/^gpt-image-1(?:[.-]|$)/.test(model)) return ratio === 1 ? "1024x1024" : ratio > 1 ? "1536x1024" : "1024x1536";
  const snap = (n: number) => Math.round(n / 16) * 16;
  let width: number, height: number;
  if (pixels) {
    const [w, h] = pixels;
    const scale = preset
      ? Math.min(3840 / Math.max(w, h), Math.sqrt(8294400 / (w * h)), Math.max(1, Math.sqrt(655360 / (w * h))))
      : 1;
    width = snap(w * scale);
    height = snap(h * scale);
    if (preset && width * height < 655360) {
      if (width >= height) width += 16;
      else height += 16;
    }
  } else {
    const target = tier === "4K" ? 3840 : tier === "2K" ? 2560 : tier === "1K" || ratio === 1 ? 1024 : 1536;
    const long = Math.max(
      Math.ceil(Math.sqrt(655360 * Math.max(ratio, 1 / ratio)) / 16) * 16,
      Math.min(target, Math.floor(Math.sqrt(8294400 * Math.max(ratio, 1 / ratio)) / 16) * 16),
    );
    const short = Math.max(
      snap(long / Math.max(ratio, 1 / ratio)),
      Math.ceil(Math.max(long / 3, 655360 / long) / 16) * 16,
    );
    width = ratio >= 1 ? long : short;
    height = ratio >= 1 ? short : long;
  }
  if (
    width * height > 8294400 &&
    width <= 3840 &&
    height <= 3840 &&
    (!pixels || preset || pixels[0] * pixels[1] <= 8294400)
  ) {
    if (width > height) width -= 16;
    else height -= 16;
  }
  if (
    !width ||
    !height ||
    width > 3840 ||
    height > 3840 ||
    width * height < 655360 ||
    width * height > 8294400 ||
    Math.max(width / height, height / width) > 3
  )
    throw new Error("Try 1080p or auto. Use 655360–8294400 pixels, at most 3840 per edge and ratio 1:3 to 3:1.");
  return width + "x" + height;
}

export function imageOptions(input: Request, openai: boolean, model: string, template: boolean, provider?: string) {
  const {
    quality,
    complexity,
    background,
    format,
    compression,
    count,
    frame_count,
    frame_duration_ms,
    mask_path,
    markup_path,
  } = input;
  const dimensions = imageDimensions(input.size, input.aspect_ratio);
  const { pixels, preset, shape, ratio: requestedRatio, value, tier } = dimensions;
  // A 16-pixel canvas step can move either edge by up to 8 pixels.
  const tolerance = openai ? 8 : 1;
  if (
    pixels &&
    !preset &&
    requestedRatio !== undefined &&
    (!Number.isFinite(requestedRatio) ||
      Math.abs(pixels[0] - requestedRatio * pixels[1]) > tolerance * Math.max(1, requestedRatio))
  )
    throw new Error(
      "size conflicts with aspect_ratio. Use WIDTHxHEIGHT alone, or a tier such as 1080p with aspect_ratio.",
    );
  if (!openai) {
    if (
      [
        quality,
        complexity,
        background,
        format,
        compression,
        frame_count,
        frame_duration_ms,
        mask_path,
        markup_path,
      ].some((v) => v !== undefined) ||
      (count ?? 1) > 1
    )
      throw new Error(
        "This provider supports only its native image inputs, size and aspect_ratio. Choose OpenAI for advanced options.",
      );
    if (template && ((value && value !== "auto") || input.aspect_ratio))
      throw new Error("Template does not support size or aspect_ratio.");
    if (provider === "siliconflow" && model.includes("Image-Edit")) return {};
    if (shape !== undefined && (!Number.isFinite(shape) || shape <= 0)) throw new Error("Invalid aspect ratio");
    const dimensional = provider === "google" || provider === "openrouter" || provider === "radius";
    if (pixels || tier) {
      if (pixels && (!pixels[0] || !pixels[1])) throw new Error("Invalid image dimensions");
      const ratio = shape ?? (tier === "1K" ? 1 : 16 / 9);
      if (dimensional) {
        const edge = pixels ? Math.max(...pixels) : 0;
        return {
          size: tier ?? (edge > 2560 ? "4K" : edge > 1280 ? "2K" : "1K"),
          aspectRatio: input.aspect_ratio ?? standardRatio(ratio),
        };
      }
      if (pixels && !preset && ![720, 1080, 1440, 2160].includes(Math.min(...pixels))) return { size: value };
      if (provider === "ark" && tier && !input.aspect_ratio) return { size: tier === "1K" ? "2K" : tier };
      return { aspectRatio: standardRatio(ratio) };
    }
    return {
      ...(value && value !== "auto" ? { size: String(input.size) } : {}),
      ...(input.aspect_ratio ? { aspectRatio: input.aspect_ratio } : {}),
    };
  }
  if ((mask_path || markup_path) && !input.reference_paths?.length)
    throw new Error("mask_path or markup_path requires a reference image.");
  if (mask_path && markup_path) throw new Error("Choose mask_path or markup_path, not both.");
  if (background === "transparent" && format && format !== "png" && format !== "webp")
    throw new Error("Use PNG or WebP for transparency.");
  if (compression !== undefined && format !== "jpeg" && format !== "webp")
    throw new Error("Compression requires JPEG or WebP.");
  if ((frame_count || frame_duration_ms) && format !== "gif") throw new Error("Frame controls require GIF.");
  if (format === "gif" && mask_path) throw new Error("GIF does not support masks.");
  const caps = openAiCapabilities(model);
  // Custom aliases may expose additional features. Only reject known incompatible models.
  if (/^gpt-image-(?:1(?:[.-]|$)|2(?:-|$|\.[56](?:-|$)))/.test(model)) {
    if (markup_path && !caps.markup) throw new Error("Markup requires GPT Image 2.5 or 2.6.");
    if (background === "transparent" && !caps.transparent)
      throw new Error("This model does not support transparent backgrounds.");
    if ((quality === "xhigh" || quality === "max") && !caps.extendedQuality)
      throw new Error("Use quality high or lower on this model.");
    if (complexity && !caps.complexity) throw new Error("Complexity requires GPT Image 2.6.");
    if (format === "gif" && !caps.gif) throw new Error("GIF requires GPT Image 2.6 with preview access.");
  }
  const openaiImages: Record<string, unknown> = {
    size: openAiSize(dimensions, model),
    n: count ?? 1,
    quality,
    complexity,
    background,
    output_format: format,
    output_compression: compression,
    frame_count,
    frame_duration_ms,
  };
  return { metadata: { openaiImages } };
}

export async function validateOverlay(source: ImageContent, overlay: Buffer) {
  const { loadImage, createCanvas } = await import("@napi-rs/canvas");
  const base = await loadImage(Buffer.from(source.data, "base64"));
  if (overlay.length < 24 || overlay.readUInt32BE(16) !== base.width || overlay.readUInt32BE(20) !== base.height)
    throw new Error("PNG overlay dimensions must match the first image.");
  const image = await loadImage(overlay);
  const ctx = createCanvas(base.width, base.height).getContext("2d");
  ctx.drawImage(image, 0, 0);
  const pixels = ctx.getImageData(0, 0, base.width, base.height).data;
  for (let i = 3; i < pixels.length; i += 4) if (pixels[i] === 0) return;
  throw new Error("PNG overlay must contain transparent pixels.");
}
