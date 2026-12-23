import type { ImageContent, ImagesOptions } from "@earendil-works/pi-ai";
import { imageLimits } from "../../shared/image-providers";
import { z } from "zod";

type Request = { path: string; body: Record<string, unknown>; headers: Record<string, string> };
const dimensions: Record<string, string> = {
  "1:1": "1280x1280",
  "16:9": "1792x1024",
  "9:16": "1024x1792",
  "4:3": "1472x1120",
  "3:4": "1120x1472",
  "3:2": "1584x1056",
  "2:3": "1056x1584",
};
const siliconSizes: Record<string, string> = {
  "1:1": "1328x1328",
  "16:9": "1664x928",
  "9:16": "928x1664",
  "4:3": "1472x1140",
  "3:4": "1140x1472",
  "3:2": "1584x1056",
  "2:3": "1056x1584",
};
const arkSizes: Record<string, string> = {
  "1:1": "2048x2048",
  "16:9": "2560x1440",
  "9:16": "1440x2560",
  "4:3": "2304x1728",
  "3:4": "1728x2304",
  "3:2": "2496x1664",
  "2:3": "1664x2496",
};

export function imageRequest(
  kind: string,
  model: string,
  prompt: string,
  refs: ImageContent[],
  options: ImagesOptions,
): Request {
  const limits = imageLimits(kind, model);
  if (!limits) throw new Error("Unknown image protocol");
  if (limits.requiresReference && !refs.length)
    throw new Error(model + " requires a reference image. Choose a text-to-image model for generation without references.");
  if (refs.length > limits.maxReferences)
    throw new Error(model + " accepts at most " + limits.maxReferences + " references.");
  const images = refs.map((r) => "data:" + r.mimeType + ";base64," + r.data);
  const ratio = options.aspectRatio;
  const explicit = options.size === "auto" ? undefined : options.size;
  const key = options.apiKey;
  if (!key) throw new Error("Missing API key");
  if (kind === "google") {
    if (explicit && !/^(512|1K|2K|4K)$/.test(explicit)) throw new Error("Use Google image_size 512, 1K, 2K or 4K.");
    return {
      path: "interactions",
      headers: { "x-goog-api-key": key, "Api-Revision": "2026-05-20" },
      body: {
        model,
        store: false,
        input: [
          { type: "text", text: prompt },
          ...refs.map((r) => ({ type: "image", mime_type: r.mimeType, data: r.data })),
        ],
        response_format: { type: "image", mime_type: "image/png", aspect_ratio: ratio, image_size: explicit },
      },
    };
  }
  if (explicit && ratio) throw new Error("Specify either aspect_ratio or size.");
  const sizes = kind === "ark" ? arkSizes : kind === "siliconflow" ? siliconSizes : dimensions;
  if (ratio && !Object.hasOwn(sizes, ratio))
    throw new Error("Use an explicit WIDTHxHEIGHT or aspect_ratio " + Object.keys(sizes).join(", "));
  const size = explicit ?? (ratio ? sizes[ratio] : undefined);
  if (size && !/^\d+x\d+$/.test(size) && !(kind === "ark" && /^[234]K$/.test(size)))
    throw new Error("Use WIDTHxHEIGHT for size.");
  const headers = { authorization: "Bearer " + key };
  const path = "images/generations";
  switch (kind) {
    case "ark":
      return {
        path,
        headers,
        body: {
          model,
          prompt,
          size: size ?? "2K",
          image: images.length === 1 ? images[0] : images.length ? images : undefined,
        },
      };
    case "bailian": {
      const asyncTask = model === "wan2.6-t2i";
      return {
        path: asyncTask ? "services/aigc/image-generation/generation" : "services/aigc/multimodal-generation/generation",
        headers: asyncTask ? { ...headers, "X-DashScope-Async": "enable" } : headers,
        body: {
          model,
          input: { messages: [{ role: "user", content: [...images.map((image) => ({ image })), { text: prompt }] }] },
          parameters: {
            n: 1,
            size: size?.replace("x", "*"),
            ...(model === "wan2.6-image" ? { enable_interleave: false } : {}),
          },
        },
      };
    }
    case "siliconflow": {
      if (model.includes("Image-Edit") && size)
        throw new Error("Qwen Image Edit inherits the reference size. Omit size and aspect_ratio.");
      return {
        path,
        headers,
        body: {
          model,
          prompt,
          image_size: model.includes("Image-Edit")
            ? undefined
            : (size ?? (model.startsWith("Qwen/") ? "1328x1328" : "1024x1024")),
          images: images.length ? images.map((url) => ({ url })) : undefined,
        },
      };
    }
    case "tokenhub":
      return {
        path: "wand/hunyuan-image/generation",
        headers,
        body: {
          model,
          size,
          task_type: images.length ? "image2image" : "text2image",
          messages: [
            {
              role: "user",
              content: images.length
                ? [...images.map((url) => ({ type: "image_url", image_url: { url } })), { type: "text", text: prompt }]
                : prompt,
            },
          ],
        },
      };
    case "bigmodel":
      return { path, headers, body: { model, prompt, size: size ?? "1280x1280" } };
    default:
      throw new Error("Unsupported image provider");
  }
}

const task = z.object({ output: z.object({ task_id: z.string().regex(/^[a-zA-Z0-9_-]+$/), task_status: z.string() }) });
export async function resolveImageTask(
  initial: unknown,
  query: (id: string) => Promise<unknown>,
  wait: () => Promise<void>,
) {
  let result = initial;
  const first = task.safeParse(initial);
  if (!first.success) return initial;
  const id = first.data.output.task_id;
  for (;;) {
    const state = task.parse(result).output;
    if (state.task_id !== id) throw new Error("Image task mismatch");
    if (state.task_status === "SUCCEEDED") return result;
    if (!["PENDING", "RUNNING"].includes(state.task_status)) throw new Error("Image task " + state.task_status);
    await wait();
    result = await query(id);
  }
}

const part = z.object({ type: z.string(), data: z.string().optional() });
const response = z.object({
  status: z.string().optional(),
  code: z.union([z.string(), z.number()]).optional(),
  data: z.array(z.object({ url: z.string().optional(), b64_json: z.string().optional() })).optional(),
  images: z.array(z.object({ url: z.string() })).optional(),
  output: z
    .object({
      choices: z
        .array(z.object({ message: z.object({ content: z.array(z.object({ image: z.string().optional() })) }) }))
        .optional(),
    })
    .optional(),
  choices: z.array(z.object({ delta: z.object({ image: z.object({ url: z.string() }).optional() }).optional() })).optional(),
  steps: z.array(z.object({ type: z.string(), content: z.unknown().optional() })).optional(),
  output_image: z.object({ data: z.string() }).optional(),
});

export function imagePayload(kind: string, json: unknown) {
  const r = response.parse(json);
  if (r.status && !["completed", "succeeded", "partial"].includes(r.status))
    throw new Error("Image request failed: " + r.status);
  let value: string | undefined;
  switch (kind) {
    case "google": {
      const output = r.steps
        ?.filter((s) => s.type === "model_output")
        .flatMap((s) => (Array.isArray(s.content) ? s.content : []));
      value = output?.map((v) => part.parse(v)).find((v) => v.type === "image")?.data ?? r.output_image?.data;
      break;
    }
    case "bailian":
      value = r.output?.choices?.[0]?.message.content.find((v) => v.image)?.image;
      break;
    case "tokenhub":
      value = r.choices?.[0]?.delta?.image?.url;
      break;
    case "siliconflow":
      value = r.images?.[0]?.url;
      break;
    default:
      value = r.data?.[0]?.b64_json ?? r.data?.[0]?.url;
  }
  if (!value) throw new Error("No image returned by " + kind + (r.code ? " (" + r.code + ")" : ""));
  return value;
}
