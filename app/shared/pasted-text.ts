/** Convert one large paste to an attachment; normal typing and short pastes stay editable. */
export const PASTED_TEXT_THRESHOLD = 5_000;
export const PASTED_TEXT_MAX_BYTES = 8 * 1024 * 1024;
export interface PastedTextFile { id: string; path: string; name: string; size: number }
export const LEGACY_PASTED_TEXT_NOTE = "用户粘贴的文本已保存为附件，请读取并结合用户其他文字处理；如果没有其他文字，附件内容就是用户的请求。";
export const PRIOR_PASTED_TEXT_NOTE = "用户粘贴的文本已保存为附件，请用 read 读取并按返回的 nextOffset 使用 pasteOffset 续读，结合用户其他文字处理；如果没有其他文字，附件内容就是用户的请求。";
export const PASTED_TEXT_NOTE = "用户粘贴的文本已保存为附件，可用 read 一次读取全文或指定范围，结合用户其他文字处理；如果没有其他文字，附件内容就是用户的请求。";

export function pastedTextIdFromPath(path: string): string | undefined {
  return /^pasted-text-([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.txt$/i.exec(path.split(/[/\\]/u).pop() ?? "")?.[1];
}

export function isPastedTextPath(path: string): boolean {
  return pastedTextIdFromPath(path) !== undefined;
}

export function isLargePastedText(text: string): boolean {
  let count = 0;
  for (const _character of text) {
    if (++count >= PASTED_TEXT_THRESHOLD) return true;
  }
  return false;
}

/** Restore a failed paste without overwriting text entered while the file was being saved. */
export function restorePastedText(current: string, original: string, pasted: string, start: number, end: number): string {
  if (current === original) return current.slice(0, start) + pasted + current.slice(end);
  return current ? `${current}\n${pasted}` : pasted;
}
