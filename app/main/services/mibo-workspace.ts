import type { WebContents } from "electron";

// Membership is granted by the main process when it creates an EasyMint workspace.
// Same-origin asset previews and editor windows are not workspace windows.
const workspaces = new WeakSet<WebContents>();
const primary = new WeakSet<WebContents>();
export function registerMiBoWorkspace(contents: WebContents, isPrimary = false): void {
  workspaces.add(contents);
  if (isPrimary) primary.add(contents);
}
export function isPrimaryMiBoWorkspace(contents: WebContents): boolean { return primary.has(contents); }
export function isMiBoWorkspace(contents: WebContents): boolean { return workspaces.has(contents); }
