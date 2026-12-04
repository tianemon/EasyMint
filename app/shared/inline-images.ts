/** An image carried by a Pi message, without a file-path dependency. */
export interface InlineImage {
  type: "image";
  mimeType: string;
  data: string;
}

/** Ignore text, paths, malformed image blocks and unsafe data-URL media types. */
export function inlineImages(content: unknown): InlineImage[] {
  if (!Array.isArray(content)) return [];
  return content.filter((value): value is InlineImage => {
    if (!value || typeof value !== "object") return false;
    const block = value as Partial<InlineImage>;
    return block.type === "image" && typeof block.data === "string" && block.data.length > 0
      && typeof block.mimeType === "string" && /^image\/[a-z0-9.+-]+$/i.test(block.mimeType);
  });
}

/** The encoded blocks remain available as attachments even when a text-only model omitted them. */
export function viewedInlineImages(message: { content?: unknown; emImageInputOmitted?: boolean }): InlineImage[] {
  return message.emImageInputOmitted ? [] : inlineImages(message.content);
}

export function inlineImageSrc(image: InlineImage): string {
  return `data:${image.mimeType};base64,${image.data}`;
}
