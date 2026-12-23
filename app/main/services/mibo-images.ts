import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import type { Store } from "./store";
import type { ToolDefinition } from "./pi-sdk";
import type { SelectedMintBotAttachment } from "./mintbot-attachments";
import type { MintBotInputs } from "./mintbot-inputs";
import { maxMiBoFileBytes, type MiBoFileStore } from "./mibo-file-store";
import { createImageCatalogTool, createImageToolCore } from "./tools/image-generation-tool";
import { imageInput } from "./tools/image-options";

const chatInput = imageInput
  .omit({ output_path: true, reference_paths: true, mask_path: true, markup_path: true })
  .extend({
    reference_ids: z
      .array(z.uuid())
      .min(1)
      .max(16)
      .optional()
      .describe("依次传私聊附件的 imageId 或生图回执中的 fileId。首张为编辑目标。只能用本对话的图片，不能传电脑路径。"),
    mask_id: z
      .uuid()
      .optional()
      .describe("与首张 PNG 参考图等大的 PNG 蒙版附件 ID，全透明区域为编辑区，与 markup_id 互斥。"),
    markup_id: z.uuid().optional().describe("与首张参考图等大的透明 PNG 标注层附件 ID，与 mask_id 互斥。"),
  });
type Scope = {
  store: Store;
  inputs: MintBotInputs;
  archive: MiBoFileStore;
  owner: string;
  attachments: () => SelectedMintBotAttachment[];
  signal: AbortSignal;
  guard: () => void;
  activity: (id: string, active: boolean) => void;
};

export function miBoImageTools(scope: Scope): ToolDefinition[] {
  const { store, inputs, archive, owner, guard } = scope;
  const core = createImageToolCore(store, async (input, _id, signal) => {
    guard();
    return {
      stems: Array.from({ length: input.count ?? 1 }, () => "mibo-image-" + randomUUID()),
      async read(ref) {
        guard();
        const attachment = scope.attachments().find((file) => file.id === ref)?.image;
        if (attachment) return Buffer.from(attachment.data, "base64");
        const digest = inputs.privateChatDigest(ref);
        const receipt = digest && archive.get(ref);
        if (
          !receipt ||
          !receipt.name.startsWith("mibo-image-") ||
          receipt.sha256 !== digest ||
          inputs.deliveredFile(ref)?.owner !== receipt.owner
        )
          throw new Error("请使用当前私聊的图片附件或已生成图片的 ID。");
        const data = await readFile(receipt.path, { signal });
        if (createHash("sha256").update(data).digest("hex") !== digest) throw new Error("图片内容已变化。");
        return data;
      },
      async authorize() {
        guard();
      },
      async save(name, data) {
        guard();
        if (data.length > maxMiBoFileBytes) {
          if (name.endsWith(".gif")) throw new Error("GIF 超过 MiBo 的 20 MiB 限制，请减少帧数或尺寸。");
          const { loadImage, createCanvas } = await import("@napi-rs/canvas");
          const image = await loadImage(data);
          const canvas = createCanvas(image.width, image.height);
          canvas.getContext("2d").drawImage(image, 0, 0);
          data = await canvas.encode("webp", 92);
          name = name.replace(/\.[^.]+$/, ".webp");
        }
        guard();
        const receipt = await archive.receive(
          { id: randomUUID(), owner, name },
          (async function* () {
            yield data;
          })(),
          signal,
        );
        guard();
        return inputs.registerFile(receipt, undefined, true);
      },
    };
  });
  const catalog = createImageCatalogTool(store);
  return [
    {
      ...catalog,
      execute(...args) {
        guard();
        return catalog.execute(...args);
      },
    },
    {
      ...core,
      description:
        "在 MiBo 私聊中生成或编辑图片。文生图只需 prompt，默认使用已选的生图供应商和模型。改图或参考创作还需 reference_ids，按顺序传附件 imageId 或已生成图片的 fileId。批量、画质、格式和蒙版等高级选项需 OpenAI 图像协议支持。提示词和选定图片会发给生图供应商，可能产生费用。成图自动附在回复中，回执按顺序返回可用于后续编辑的 fileId。",
      parameters: z.toJSONSchema(chatInput, { target: "draft-7" }) as ToolDefinition["parameters"],
      async execute(id, raw, toolSignal, update, ctx) {
        const { reference_ids, mask_id, markup_id, ...options } = chatInput.parse(raw);
        const signal = toolSignal ? AbortSignal.any([scope.signal, toolSignal]) : scope.signal;
        signal.throwIfAborted();
        guard();
        scope.activity(id, true);
        try {
          const result = await core.execute(
            id,
            { ...options, reference_paths: reference_ids, mask_path: mask_id, markup_path: markup_id },
            signal,
            update,
            ctx,
          );
          const details = result.details as {
            generatedImagePath?: string;
            generatedImagePaths?: string[];
            usageProvider?: string;
            usageModel?: string;
            imagePromptTitle?: string;
          };
          const ids = details.generatedImagePaths ?? (details.generatedImagePath ? [details.generatedImagePath] : []);
          const files = ids.map((fileId) => ({ fileId, name: inputs.deliveredFile(fileId)?.path }));
          return {
            ...result,
            details: {
              files,
              usageProvider: details.usageProvider,
              usageModel: details.usageModel,
              imagePromptTitle: details.imagePromptTitle,
            },
            content: [
              {
                type: "text" as const,
                text: JSON.stringify({
                  files,
                  model: details.usageModel,
                  style: details.imagePromptTitle,
                  requested: options.count ?? 1,
                  ...(result.isError
                    ? { error: result.content[0]?.type === "text" ? result.content[0].text : "生图失败" }
                    : {}),
                }),
              },
            ],
          };
        } finally {
          scope.activity(id, false);
        }
      },
    },
  ];
}
