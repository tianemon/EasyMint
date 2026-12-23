import { promises as fs, constants } from "node:fs";
import path from "node:path";
import type { ImageContent } from "@earendil-works/pi-ai";
import type { ToolDefinition } from "../pi-sdk";
import type { AgentPermissionService } from "../permission/agent-permission-service";
import { getModelRuntime } from "../pi-init";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { imageLimits, isOpenAIImages } from "../../../shared/image-providers";
import { imageInput, imageOptions, openAiCapabilities, validateOverlay } from "./image-options";
import { imageToolsAvailable, type NativeAiSettings } from "../../../shared/native-ai";

import { Store } from "../store";

function imageMime(data: Buffer): string | undefined {
  if (data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
  if (data[0] === 255 && data[1] === 216 && data[2] === 255) return "image/jpeg";
  if (data.subarray(0, 4).toString() === "RIFF" && data.subarray(8, 12).toString() === "WEBP") return "image/webp";
  return undefined;
}

/** Bound allocation even if a reference grows after stat; reject a replaced inode before reading. */
async function readReference(file: string, signal: AbortSignal): Promise<Buffer> {
  const limit = 10 * 1024 * 1024;
  const expected = await fs.lstat(file);
  if (!expected.isFile() || expected.size > limit)
    throw new Error("Reference must be a regular image file of at most 10 MiB");
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = await handle.stat();
    if (opened.ino !== expected.ino || opened.dev !== expected.dev)
      throw new Error("Reference image changed while opening");
    const buffer = Buffer.alloc(expected.size + 1);
    let size = 0;
    while (size < buffer.length) {
      signal.throwIfAborted();
      const { bytesRead } = await handle.read(buffer, size, buffer.length - size, size);
      if (!bytesRead) break;
      size += bytesRead;
    }
    const after = await handle.stat();
    if (
      size !== expected.size ||
      after.size !== expected.size ||
      after.mtimeMs !== expected.mtimeMs ||
      after.ctimeMs !== expected.ctimeMs
    )
      throw new Error("Reference image changed while reading");
    return buffer.subarray(0, size);
  } finally {
    await handle.close();
  }
}

function configured(settings: NativeAiSettings) {
  const defaults = new Map<string, string>();
  for (const item of settings.imageDefaults ?? []) defaults.set(item.provider, item.model);
  for (const item of settings.customImages ?? []) defaults.set(item.id, item.model);
  if (settings.imageModel) defaults.set(settings.imageModel.provider, settings.imageModel.model);
  return defaults;
}

function selectedPrompt(settings: NativeAiSettings, id?: string) {
  const prompts = settings.imagePrompts ?? [];
  if (id === undefined) return prompts.find((item) => item.isDefault);
  if (id === "") return undefined;
  const match = prompts.find((item) => item.id === id);
  if (!match) throw new Error("Unknown image prompt. Check list_image_models for the current preset IDs.");
  return match;
}

export function createImageCatalogTool(store: Store): ToolDefinition {
  return {
    name: "list_image_models",
    label: "生图模型与通用提示词",
    description:
      "查询已配置的生图供应商、模型能力和通用提示词。适合回答有哪些选择，或解析用户指定的模型、风格名称。无参数返回默认项与可用 ID，传 preset 仅返回该条全文。",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: { preset: { type: "string", description: "通用提示词 ID，来自 presets[].id。" } },
    },
    async execute(_id, raw) {
      const settings = store.getSettings().nativeAi;
      if (!settings || !imageToolsAvailable(settings)) throw new Error("Image generation is disabled or unconfigured.");
      const { preset } = raw as { preset?: string };
      if (preset)
        return { content: [{ type: "text", text: JSON.stringify(selectedPrompt(settings, preset)) }], details: {} };
      const presets =
        settings.imagePrompts?.map(({ id, title, isDefault }) => ({ id, title, isDefault: !!isDefault })) ?? [];
      const runtime = await getModelRuntime(store);
      const providers = await Promise.all(
        [...configured(settings)].map(async ([provider, model]) => {
          const endpoint = settings.customImages?.find((e) => e.id === provider);
          return {
            provider,
            name: endpoint?.name ?? provider,
            protocol: endpoint?.protocol ?? provider,
            defaultModel: model,
            models: (await runtime.getAvailableOfType("image", provider))
              .filter((m) => !m.id.endsWith("-vector"))
              .map((m) => ({
                id: m.id,
                name: m.name,
                references: m.input.includes("image"),
                ...imageLimits(endpoint?.protocol, m.id),
                ...(isOpenAIImages(endpoint?.protocol) ? openAiCapabilities(m.id) : { maxOutputs: 1 }),
              })),
          };
        }),
      );
      return {
        content: [{ type: "text", text: JSON.stringify({ default: settings.imageModel, presets, providers }) }],
        details: {},
      };
    },
  };
}

/** The selected image model uses Pi auth; model calls remain outside the shell sandbox. */
export function createImageGenerationTool(
  cwd: string,
  store: Store,
  canUseTool: ReturnType<AgentPermissionService["createCanUseTool"]>,
  onSaved?: (
    file: string,
    id: string,
    ctx: Parameters<ToolDefinition["execute"]>[4],
    signal: AbortSignal,
    index: number,
  ) => Promise<void>,
): ToolDefinition {
  return createImageToolCore(store, async (input, id, cancellation, ctx) => {
    const check = async (name: string, file: string) => {
      cancellation.throwIfAborted();
      const result = await canUseTool(name, { path: file }, { signal: cancellation, toolUseID: id });
      if (result.behavior === "deny") throw new Error(result.message || "Image access denied");
    };
    const requested = path.resolve(cwd, input.output_path ?? "image-" + randomUUID().slice(0, 12));
    if (path.extname(requested)) throw new Error("output_path must be a file stem without an extension");
    await check("write", requested);
    const parent = await fs.realpath(path.dirname(requested));
    const workspace = await fs.realpath(cwd);
    const relative = path.relative(workspace, parent);
    if (relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative))
      throw new Error("Generated assets must stay inside the project");
    const stem = path.join(parent, path.basename(requested));
    const stems = Array.from({ length: input.count ?? 1 }, (_, i) => (i === 0 ? stem : stem + "-" + (i + 1)));
    for (const target of stems) {
      if (target !== requested) await check("write", target);
      for (const suffix of [".png", ".jpg", ".jpeg", ".webp", ".gif"]) {
        if (
          await fs.lstat(target + suffix).then(
            () => true,
            (error) => {
              if (error.code === "ENOENT") return false;
              throw error;
            },
          )
        )
          throw new Error("Image output already exists; choose another file stem");
      }
    }
    const referenceFiles: string[] = [];
    return {
      stems,
      async read(name) {
        const file = await fs.realpath(path.resolve(cwd, name));
        await check("read", file);
        const data = await readReference(file, cancellation);
        referenceFiles.push(file);
        return data;
      },
      async authorize() {
        for (const file of referenceFiles) await check("read", file);
        for (const target of stems) await check("write", target);
      },
      async save(file, data, index) {
        await check("write", file);
        if ((await fs.realpath(parent)) !== parent || (await fs.realpath(cwd)) !== workspace)
          throw new Error("Image output directory changed during generation");
        cancellation.throwIfAborted();
        const handle = await fs.open(
          file,
          constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0),
          0o600,
        );
        try {
          cancellation.throwIfAborted();
          await handle.writeFile(data);
          cancellation.throwIfAborted();
        } catch (error) {
          const own = await handle.stat();
          const current = await fs.lstat(file).catch(() => undefined);
          if (current?.ino === own.ino && current.dev === own.dev) await fs.unlink(file);
          throw error;
        } finally {
          await handle.close();
        }

        if (onSaved) {
          try {
            await onSaved(file, id, ctx, cancellation, index);
          } catch (e) {
            console.warn("[assets] Saved image remains available as a file", String(e));
          }
        }
        return file;
      },
    };
  });
}

export type ImageDestination = {
  stems: string[];
  read(name: string): Promise<Buffer>;
  authorize(): Promise<void>;
  save(file: string, data: Buffer, index: number): Promise<string>;
};
export function createImageToolCore(
  store: Store,
  prepare: (
    input: z.infer<typeof imageInput>,
    id: string,
    cancellation: AbortSignal,
    ctx: Parameters<ToolDefinition["execute"]>[4],
  ) => Promise<ImageDestination>,
): ToolDefinition {
  return {
    name: "generate_image",
    label: "生成或编辑图片",
    description:
      "在项目中生成或编辑位图。文生图只需 prompt，默认使用已选的生图供应商和模型。改图或参考创作还需 reference_paths，按顺序传入原图路径。批量、画质、格式和蒙版等高级选项需 OpenAI 图像协议支持。提示词和选定图片会发给生图供应商，可能产生费用。成图自动展示，回执包含已保存文件的路径。",
    promptSnippet: "根据文字或参考图生成、编辑图片。",
    parameters: z.toJSONSchema(imageInput, { target: "draft-7" }) as ToolDefinition["parameters"],
    async execute(id, raw, signal, _update, ctx) {
      const input = imageInput.parse(raw);
      const cancellation = signal ?? new AbortController().signal;
      const initial = store.getSettings().nativeAi;
      if (!initial || !imageToolsAvailable(initial)) throw new Error("Image generation is disabled or unconfigured.");
      const preset = selectedPrompt(initial, input.preset);
      const defaults = configured(initial);
      const aliases =
        initial.customImages?.filter((e) => e.protocol === input.provider || e.name === input.provider) ?? [];
      const provider =
        input.provider && !defaults.has(input.provider) && aliases.length === 1
          ? aliases[0]!.id
          : (input.provider ?? initial.imageModel!.provider);
      const defaultModel = defaults.get(provider);
      if (!defaultModel) throw new Error("Unknown image provider. Use list_image_models.");
      const selected = { provider, model: input.model ?? defaultModel };
      if (selected.model.endsWith("-vector")) throw new Error("Use the code tools for SVG.");
      const endpoint = initial.customImages?.find((item) => item.id === provider);
      const limits = imageLimits(endpoint?.protocol, selected.model);
      if (limits?.requiresReference && !input.reference_paths?.length)
        throw new Error(
          selected.model + " requires a reference. Use list_image_models to choose a text-to-image model.",
        );
      if (limits && (input.reference_paths?.length ?? 0) > limits.maxReferences)
        throw new Error(selected.model + " accepts up to " + limits.maxReferences + " reference images.");
      const openai = isOpenAIImages(endpoint?.protocol);
      const options = imageOptions(
        input,
        openai,
        selected.model,
        endpoint?.protocol === "template",
        endpoint?.protocol ?? provider,
      );
      const destination = await prepare(input, id, cancellation, ctx);
      const { stems } = destination;
      const references: ImageContent[] = [];

      for (const name of input.reference_paths ?? []) {
        const data = await destination.read(name);
        const mimeType = imageMime(data);
        if (!mimeType) throw new Error("Reference must be PNG, JPEG or WebP");

        references.push({ type: "image", data: data.toString("base64"), mimeType });
      }
      const overlay = input.mask_path ?? input.markup_path;
      if (overlay && options.metadata) {
        const data = await destination.read(overlay);
        if (imageMime(data) !== "image/png") throw new Error("Use a transparent PNG overlay.");
        if (input.mask_path && references[0]?.mimeType !== "image/png")
          throw new Error("Use a PNG reference with a PNG mask.");
        await validateOverlay(references[0]!, data);

        options.metadata.openaiImages[input.mask_path ? "mask" : "markup"] = {
          image_url: "data:image/png;base64," + data.toString("base64"),
        };
      }
      const runtime = await getModelRuntime(store);
      const model = runtime.getModelOfType("image", selected.provider, selected.model);
      if (!model) throw new Error("The selected image model is unavailable");
      if (references.length && !model.input.includes("image"))
        throw new Error("The selected image model does not accept reference images");
      // Authentication/setup can yield; recheck tightened permissions before uploading or charging.
      await destination.authorize();
      cancellation.throwIfAborted();
      const active = store.getSettings().nativeAi;
      if (
        !active ||
        !imageToolsAvailable(active) ||
        JSON.stringify(initial.imageModel) !== JSON.stringify(active.imageModel) ||
        JSON.stringify(preset) !== JSON.stringify(selectedPrompt(active, input.preset)) ||
        configured(active).get(provider) !== defaultModel ||
        JSON.stringify(active.customImages?.find((item) => item.id === provider)) !== JSON.stringify(endpoint)
      )
        throw new Error("Image configuration changed during generation setup");
      const prompt = preset ? preset.prompt + "\n\n本次具体要求（冲突时优先）：\n" + input.prompt : input.prompt;
      const requestedSize = options.metadata?.openaiImages.size;
      const saved: string[] = [];
      const result = await runtime.generateImages(
        model,
        { input: [{ type: "text", text: prompt }, ...references] },
        { signal: cancellation, ...options },
      );
      // Pi persists tool-result usage in session totals, including failed charged work.
      try {
        cancellation.throwIfAborted();
        if (result.stopReason !== "stop") throw new Error(result.errorMessage || "Image generation failed");
        const outputs = result.output.filter((item): item is ImageContent => item.type === "image");
        for (const target of stems) {
          const image = outputs[saved.length];
          if (!image) throw new Error("Expected " + stems.length + " image(s), received " + outputs.length);
          if (image.data.length > 40 * 1024 * 1024) throw new Error("Generated image exceeds 30 MiB");
          const data = Buffer.from(image.data, "base64");
          const mimeType = data.toString("ascii", 0, 3) === "GIF" ? "image/gif" : imageMime(data);
          if (!mimeType || mimeType !== image.mimeType || data.length > 30 * 1024 * 1024)
            throw new Error("Invalid generated image");
          const file =
            target +
            (mimeType === "image/gif"
              ? ".gif"
              : mimeType === "image/png"
                ? ".png"
                : mimeType === "image/jpeg"
                  ? ".jpg"
                  : ".webp");
          saved.push(await destination.save(file, data, saved.length));
        }
        return {
          content: [
            {
              type: "text",
              text: `Saved image: ${saved.join("\n")}\nModel: ${result.provider}/${result.model}${requestedSize && requestedSize !== "auto" ? "\nRequested canvas: " + requestedSize : ""}${preset ? "\nPreset: " + preset.title : ""}`,
            },
          ],
          details: {
            generatedImagePath: saved[0],
            ...(saved.length > 1 ? { generatedImagePaths: saved } : {}),
            ...(preset ? { imagePromptTitle: preset.title } : {}),
            usageProvider: result.provider,
            usageModel: result.model,
          },
          usage: result.usage,
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return {
          content: [
            {
              type: "text",
              text: saved.length
                ? message +
                  "\nSaved " +
                  saved.length +
                  " of " +
                  stems.length +
                  " images. These files are already available in chat:\n" +
                  saved.join("\n")
                : message,
            },
          ],
          details: {
            ...(saved.length ? { generatedImagePath: saved[0], generatedImagePaths: saved } : {}),
            usageProvider: result.provider,
            usageModel: result.model,
          },
          isError: true,
          usage: result.usage,
        };
      }
    },
  };
}
