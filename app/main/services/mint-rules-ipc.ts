import { BrowserWindow, ipcMain, type IpcMainInvokeEvent } from "electron";
import path from "node:path";
import type { MintRuleReference } from "../../shared/mint-rules";
import { isSafeSessionId } from "../../shared/session-id";
import { resolveHome } from "../utils/paths";
import type { AgentService } from "./agent-service";
import { isMiBoRenderer } from "./mibo-desktop-settings";
import { isMiBoWorkspace } from "./mibo-workspace";
import { previewMintReference, readMintRules, saveMintRules } from "./mint-rules";
import { getMintSessionRules } from "./pi-session";
import type { Store } from "./store";
import { getWindowProjectId } from "./window-manager";

export function registerMintRules(store: Store, agent: AgentService, renderer: string) {
  function requireWorkspace(event: IpcMainInvokeEvent) {
    if (!isMiBoWorkspace(event.sender) || !isMiBoRenderer(event, renderer)) throw new Error("Desktop workspace required");
  }
  ipcMain.handle("mint-rules:read", event => {
    requireWorkspace(event);
    return readMintRules();
  });
  ipcMain.handle("mint-rules:preview", (event, source: MintRuleReference) => {
    requireWorkspace(event);
    return previewMintReference(source);
  });
  ipcMain.handle("mint-rules:save", (event, content: string, revision: string | null) => {
    requireWorkspace(event);
    return saveMintRules(content, revision);
  });
  ipcMain.handle("mint-rules:session", (event, sessionId: string) => {
    requireWorkspace(event);
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed() || typeof sessionId !== "string" || !isSafeSessionId(sessionId)) return null;
    const projectId = getWindowProjectId(win.id);
    const project = projectId && store.getProjects().find(item => item.id === projectId);
    const chat = agent.findActiveChat(sessionId);
    if (!project || !chat?.session || chat.sessionId !== sessionId ||
        path.resolve(chat.projectPath) !== path.resolve(resolveHome(project.path))) return null;
    return getMintSessionRules(chat.session);
  });
}
