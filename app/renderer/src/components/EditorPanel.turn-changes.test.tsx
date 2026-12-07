// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { EditorPanel } from "./EditorPanel";

const editor = vi.hoisted(() => ({ onChange: undefined as undefined | ((value?: string) => void) }));
vi.mock("@monaco-editor/react", () => ({
  default: (props: { value: string; onChange: (value?: string) => void }) => {
    editor.onChange = props.onChange;
    return <textarea aria-label="editor" value={props.value} readOnly />;
  },
  loader: { config: vi.fn() },
}));
vi.mock("monaco-editor", () => ({ editor: { defineTheme: vi.fn(), setTheme: vi.fn() }, languages: {} }));
vi.mock("../lib/markdown-monarch", () => ({ conf: {}, language: {} }));

it("refreshes a clean editor after a recorded change and preserves edits made during the read", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let onChange!: (project: string, session: string, paths?: string[]) => void;
  const readContent = vi.fn().mockResolvedValueOnce({ ok: true, content: "initial", hash: "one" })
    .mockResolvedValueOnce({ ok: true, content: "restored", hash: "two" });
  vi.stubGlobal("electronAPI", {
    platform: "darwin", file: { readContent },
    turnFileChanges: { onChange: (listener: typeof onChange) => { onChange = listener; return () => {}; } },
  });
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<EditorPanel filePath="/project/file.ts" fileName="file.ts" />));
    expect(host.querySelector("textarea")?.value).toBe("initial");
    await act(async () => onChange("/project", "session", ["/project/other.ts"]));
    expect(readContent).toHaveBeenCalledTimes(1);
    await act(async () => onChange("/project", "session", ["/project/file.ts"]));
    expect(host.querySelector("textarea")?.value).toBe("restored");
    let resolve!: (value: { ok: true; content: string; hash: string }) => void;
    readContent.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    await act(async () => onChange("/project", "session", ["/project/file.ts"]));
    await act(async () => editor.onChange?.("unsaved user edit"));
    await act(async () => resolve({ ok: true, content: "stale refresh", hash: "three" }));
    expect(host.querySelector("textarea")?.value).toBe("restored");
    await act(async () => onChange("/project", "session", ["/project/file.ts"]));
    expect(readContent).toHaveBeenCalledTimes(3);
  } finally {
    await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals();
  }
});

it("finishes the initial markdown load when a change refresh overtakes it", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let onChange!: (project: string, session: string, paths?: string[]) => void;
  let release!: (value: { ok: true; content: string; hash: string }) => void;
  const readContent = vi.fn().mockImplementationOnce(() => new Promise(done => { release = done; }))
    .mockResolvedValueOnce({ ok: true, content: "updated", hash: "new" });
  vi.stubGlobal("electronAPI", {
    platform: "darwin", file: { readContent },
    turnFileChanges: { onChange: (listener: typeof onChange) => { onChange = listener; return () => {}; } },
  });
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<EditorPanel filePath="/project/file.md" fileName="file.md" />));
    await act(async () => onChange("/project", "session", ["/project/file.md"]));
    await act(async () => release({ ok: true, content: "old", hash: "old" }));
    expect(host.textContent).toContain("updated");
    expect(host.textContent).not.toContain("加载");
  } finally {
    await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals();
  }
});
