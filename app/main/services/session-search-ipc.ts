import path from "node:path";
import { BrowserWindow, type IpcMainInvokeEvent, type WebContents } from "electron";
import { z } from "zod";
import { expectPayload } from "../ipc-validation";
import { resolveHome } from "../utils/paths";
import { isMiBoWorkspace } from "./mibo-workspace";
import { SessionSearch } from "./session-search";
import type { Store } from "./store";
import { getWindowProjectId } from "./window-manager";

const request = z.strictObject({ projectId: z.string(), query: z.string() });

export function createSessionSearchHandler(
  store: Pick<Store, "getProjects" | "getSettings">,
  running: (id: string) => boolean,
) {
  type Reader = { projectId: string; index: SessionSearch; release: () => void; idle?: NodeJS.Timeout };
  const readers = new WeakMap<WebContents, Reader>();
  return async (event: IpcMainInvokeEvent, raw: unknown) => {
    const { projectId, query } = expectPayload(request, raw);
    const owner = event.sender;
    const win = BrowserWindow.fromWebContents(owner);
    if (!win || !isMiBoWorkspace(owner) || !event.senderFrame || event.senderFrame !== owner.mainFrame) {
      throw new Error("请在项目窗口中搜索会话。");
    }
    // A component may unmount after navigation. An old close must not
    // cancel the search belonging to a different project in the same window.
    const current = readers.get(owner);
    if (!query.trim()) {
      if (current?.projectId === projectId) {
        // Cancel this query now. A quick reopen can reuse already filtered text.
        current.index.close(true);
        clearTimeout(current.idle);
        current.idle = setTimeout(current.release, 60_000);
        current.idle.unref?.();
      }
      return { hits: [], unavailable: 0 };
    }
    const currentRoot = () => {
      if (
        owner.isDestroyed() ||
        win.isDestroyed() ||
        event.senderFrame !== owner.mainFrame ||
        (getWindowProjectId(win.id) ?? "") !== projectId
      )
        throw new Error("当前窗口的项目已变化。");
      if (!projectId)
        return path.resolve(resolveHome(store.getSettings().defaultProjectDir || "~/EasyMintProject"), "workspace");
      const project = store.getProjects().find((item) => item.id === projectId);
      if (!project) throw new Error("当前项目不可用。");
      return path.resolve(resolveHome(project.path));
    };
    const root = currentRoot();
    if (current && (current.projectId !== projectId || current.index.root !== root)) current.release();
    let reader = readers.get(owner);
    if (reader) clearTimeout(reader.idle);
    if (!reader) {
      const index = new SessionSearch(root, running);
      const release = () => {
        if (readers.get(owner)?.index !== index) return;
        clearTimeout(reader?.idle);
        owner.off("destroyed", release);
        owner.off("did-navigate", release);
        index.close();
        readers.delete(owner);
      };
      owner.once("destroyed", release);
      owner.once("did-navigate", release);
      reader = { projectId, index, release };
      readers.set(owner, reader);
    }
    try {
      const result = await reader.index.search(query);
      if (readers.get(owner) !== reader || currentRoot() !== root) throw new Error("当前窗口的项目已变化。");
      return result;
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") return { hits: [], unavailable: 0 };
      throw error;
    }
  };
}
