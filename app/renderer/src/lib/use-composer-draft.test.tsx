// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useComposerDraft } from "./use-composer-draft";

let host: HTMLDivElement;
let root: Root;
let setText: ReturnType<typeof useComposerDraft>[1];
let oldApi: typeof window.electronAPI;

function Editor({ owner, newOwner }: { owner: string; newOwner?: string }) {
  const [text, update] = useComposerDraft(owner, newOwner);
  setText = update;
  return <span>{text}</span>;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  oldApi = window.electronAPI;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  Object.assign(window, { electronAPI: oldApi });
  vi.unstubAllGlobals();
});

it("writes at edit time and keeps a slow restore from overwriting newly entered text", async () => {
  let finish!: (text: string) => void;
  const read = vi.fn(() => new Promise<string>(resolve => { finish = resolve; }));
  const save = vi.fn(async (_key: string, _text: string) => {});
  Object.assign(window, { electronAPI: { composerDrafts: { read, save } } });
  await act(async () => root.render(<Editor owner="mibo" />));
  await act(async () => {
    setText("当前正在输入");
    expect(save).toHaveBeenCalledWith("mibo", "当前正在输入");
  });
  await act(async () => finish("旧稿"));
  expect(host.textContent).toBe("当前正在输入");
  await act(async () => setText(""));
  expect(save).toHaveBeenLastCalledWith("mibo", "");
});

it("moves the active new-conversation draft on session binding without publishing it in another composer", async () => {
  const read = vi.fn(async (key: string) => key === "mibo" ? "MiBo text" : "");
  const save = vi.fn(async (_key: string, _text: string) => {});
  let finishMove!: (text: string) => void;
  const move = vi.fn(() => new Promise<string>(resolve => { finishMove = resolve; }));
  Object.assign(window, { electronAPI: { composerDrafts: { read, save, move } } });
  await act(async () => root.render(<Editor owner="project:one" newOwner="project:one" />));
  await act(async () => setText("后续还没发送"));
  await act(async () => root.render(<Editor owner="session:one" newOwner="project:one" />));
  expect(move).toHaveBeenCalledWith("project:one", "session:one");
  expect(host.textContent).toBe("后续还没发送");
  await act(async () => root.render(<Editor owner="mibo" />));
  await act(async () => finishMove("迟到的开发草稿"));
  expect(host.textContent).toBe("MiBo text");
});
