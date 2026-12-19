import { EventEmitter } from "node:events";
import type { BrowserWindow, IpcMainInvokeEvent } from "electron";
import { afterEach, expect, it, vi } from "vitest";
import { workspaceConfirmationChannels as channels, type WorkspaceConfirmationRequest } from "../../shared/workspace-confirmation";
import { answerWorkspaceConfirmation, confirmInWorkspace } from "./workspace-confirmation";

const options = { title: "Allow this action?", message: "Selected target only", confirmText: "Allow", cancelText: "Cancel" };
function fixture() {
  const contents = Object.assign(new EventEmitter(), {
    isDestroyed: () => false, mainFrame: { url: "file:///workspace/index.html" }, send: vi.fn(),
  });
  const owner = { isDestroyed: () => false, isVisible: () => true, isMinimized: () => false, webContents: contents };
  const event = (sender = contents, senderFrame = contents.mainFrame) => ({sender, senderFrame}) as unknown as IpcMainInvokeEvent;
  const request = () => contents.send.mock.calls[0]?.[1] as WorkspaceConfirmationRequest;
  return { contents, owner: owner as unknown as BrowserWindow, event, request };
}
afterEach(() => vi.useRealTimers());

it("accepts only its own current main frame and consumes the decision exactly once", async () => {
  const a = fixture(), b = fixture();
  const result = confirmInWorkspace(a.owner, options);
  const prompt = a.request();
  expect(a.contents.send).toHaveBeenCalledWith(channels.request, expect.objectContaining(options));
  expect(answerWorkspaceConfirmation(b.event(), {id:prompt.id,accepted:true})).toBe(false);
  expect(answerWorkspaceConfirmation(a.event(a.contents, { ...a.contents.mainFrame }), {id:prompt.id,accepted:true})).toBe(false);
  expect(answerWorkspaceConfirmation(a.event(), {id:prompt.id,accepted:"true"})).toBe(false);
  expect(answerWorkspaceConfirmation(a.event(), {id:prompt.id,accepted:true})).toBe(true);
  expect(answerWorkspaceConfirmation(a.event(), {id:prompt.id,accepted:true})).toBe(false);
  await expect(result).resolves.toBe(true);
});

it.each(["abort","navigation","closed","timeout","cancel"] as const)("fails closed on %s", async mode => {
  vi.useFakeTimers();
  const a=fixture(), signal=new AbortController();
  const result=confirmInWorkspace(a.owner,options,signal.signal);
  const { id }=a.request();
  if(mode==="abort") signal.abort();
  if(mode==="navigation") a.contents.emit("did-start-navigation");
  if(mode==="closed") a.contents.emit("destroyed");
  if(mode==="timeout") await vi.advanceTimersByTimeAsync(60_000);
  if(mode==="cancel") expect(answerWorkspaceConfirmation(a.event(),{id,accepted:false})).toBe(true);
  await expect(result).resolves.toBe(false);
  expect(answerWorkspaceConfirmation(a.event(),{id,accepted:true})).toBe(false);
  expect(a.contents.send).toHaveBeenLastCalledWith(channels.expired,id);
  expect(a.contents.listenerCount("did-start-navigation")).toBe(0);
});
