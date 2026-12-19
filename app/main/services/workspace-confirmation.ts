import { randomUUID } from "node:crypto";
import type { BrowserWindow, IpcMainInvokeEvent, WebContents } from "electron";
import { z } from "zod";
import { workspaceConfirmationChannels as channels, type WorkspaceConfirmationOptions } from "../../shared/workspace-confirmation";

const answerInput = z.object({ id: z.uuid(), accepted: z.boolean() }).strict();
type Owner = Pick<BrowserWindow, "webContents" | "isDestroyed" | "isVisible" | "isMinimized">;
const pending = new Map<string, { answer(event: IpcMainInvokeEvent, value: boolean): boolean }>();

function current(owner: Owner): boolean {
  return !owner.isDestroyed() && owner.isVisible() && !owner.isMinimized() && !owner.webContents.isDestroyed();
}

/** UI only signals intent: the initiating handler owns and revalidates the exact action. */
export function confirmInWorkspace(owner: Owner | null | undefined, options: WorkspaceConfirmationOptions, signal?: AbortSignal): Promise<boolean> {
  if (!owner || !current(owner) || signal?.aborted) return Promise.resolve(false);
  let contents: WebContents, frame: WebContents["mainFrame"], url: string;
  try {
    contents = owner.webContents;
    frame = contents.mainFrame;
    url = frame.url;
  } catch {
    return Promise.resolve(false);
  }
  return new Promise(resolve => {
    const id = randomUUID(), expiresAt = Date.now() + 60_000;
    const end = (accepted: boolean) => {
      if (!pending.delete(id)) return;
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      contents.removeListener("destroyed", cancel);
      contents.removeListener("render-process-gone", cancel);
      contents.removeListener("did-start-navigation", cancel);
      try { if (!contents.isDestroyed()) contents.send(channels.expired, id); } catch { /* gone */ }
      resolve(accepted);
    };
    const cancel = () => end(false);
    const timer = setTimeout(cancel, 60_000);
    timer.unref();
    pending.set(id, {answer(event, value) {
      // Only the principal main document that received the prompt may decide.
      if (event.sender !== contents || event.senderFrame !== frame) return false;
      if (!current(owner) || frame.url !== url || signal?.aborted || Date.now() >= expiresAt) {
        cancel();
        return false;
      }
      end(value);
      return true;
    }});
    contents.once("destroyed", cancel);
    contents.once("render-process-gone", cancel);
    contents.once("did-start-navigation", cancel);
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) { cancel(); return; }
    try { contents.send(channels.request, { ...options, id, expiresAt }); }
    catch { cancel(); }
  });
}

export function answerWorkspaceConfirmation(event: IpcMainInvokeEvent, raw: unknown): boolean {
  const input = answerInput.safeParse(raw);
  return input.success ? pending.get(input.data.id)?.answer(event, input.data.accepted) ?? false : false;
}
