// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { TurnFileChangeSummary } from "@shared/turn-file-changes";
import type { ChatMessage } from "./chat-utils";
import type { TurnPresentation } from "./chat-turn-presentation";
import { TurnFileChangesCard, turnFileChangeRows } from "./TurnFileChanges";

const record: TurnFileChangeSummary = {
  id: "run", anchorEntryId: "first", expiresAt: Date.now() + 10_000,
  files: [{ path: "src/notes.txt", added: 2, removed: 1, hasDiff: true, state: "applied" }],
};

it("attaches the record to the final answer only while its source entry remains visible", () => {
  const messages: ChatMessage[] = [
    { id: 1, role: "ai", timestamp: 1, entryId: "first" },
    { id: 2, role: "ai", timestamp: 2, entryId: "last" },
  ];
  const turn: TurnPresentation = { key: "turn", first: 0, last: 1, indices: [0, 1], finalEntries: new Map([[1, []]]) };
  const turns = new Map([[0, turn], [1, turn]]);
  expect(turnFileChangeRows(messages, turns, [record]).get(1)).toEqual([record]);
  turn.active = true;
  expect(turnFileChangeRows(messages, turns, [record]).size).toBe(0);
  expect(turnFileChangeRows([messages[1]!], new Map(), [record]).size).toBe(0);
  const detached = { ...record, source: "delegated" as const, detached: true };
  expect(turnFileChangeRows([messages[1]!], new Map(), [detached]).get(0)).toEqual([detached]);
});

it("opens the diff and invokes undo or reapply according to the saved state", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const apply = vi.fn(async () => {});
  const details = vi.fn(async () => [{ path: "src/notes.txt", diff: "@@ -1 +1,2 @@\r\n-    2025 old\r\n+    2026 new\r\n+second\r\n" }]);
  vi.stubGlobal("electronAPI", { turnFileChanges: { apply, details } });
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<TurnFileChangesCard root="/project" sessionId="session" record={record} busy={false} />));
    expect(host.textContent).toContain("src/notes.txt");
    expect(host.textContent).toContain("+2");
    expect(details).not.toHaveBeenCalled();
    const buttons = [...host.querySelectorAll("button")];
    await act(async () => buttons.find(button => button.textContent === "查看变更")!.click());
    expect(details).toHaveBeenCalledWith("/project", "session", "run");
    const diff = host.querySelector(".turn-file-changes-diff");
    expect(diff?.querySelector(".text-danger")?.parentElement?.textContent).toBe("-     2025 old");
    expect(diff?.querySelector(".text-success")?.parentElement?.textContent).toBe("+     2026 new");
    await act(async () => buttons.find(button => button.textContent === "撤销")!.click());
    expect(apply).toHaveBeenCalledWith("/project", "session", "run", "undo");
    const undone = { ...record, files: record.files.map(file => ({ ...file, state: "reverted" as const })) };
    await act(async () => root.render(<TurnFileChangesCard root="/project" sessionId="session" record={undone} busy={false} />));
    await act(async () => [...host.querySelectorAll("button")].find(button => button.textContent === "重新应用")!.click());
    expect(apply).toHaveBeenLastCalledWith("/project", "session", "run", "redo");
  } finally {
    await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals();
  }
});

it("previews three files and keeps the total for all files when expanding or collapsing the list", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  const files = Array.from({ length: 5 }, (_, i) => ({ ...record.files[0]!, path: `src/file-${i + 1}.txt`, added: i + 1 }));
  const render = async (count: number) => act(async () => {
    root.render(<TurnFileChangesCard root="/project" sessionId="session" record={{ ...record, files: files.slice(0, count) }} busy={false} />);
  });
  const rows = () => [...host.querySelectorAll(".turn-file-changes-path")].map(row => row.textContent);
  const more = () => host.querySelector<HTMLButtonElement>(".turn-file-changes-more");
  try {
    await render(3);
    expect(rows()).toHaveLength(3);
    expect(more()).toBeNull();

    await render(5);
    expect(rows()).toEqual(files.slice(0, 3).map(file => file.path));
    expect(host.textContent).toContain("已编辑 5 个文件");
    expect(host.querySelector(".turn-file-changes-heading .turn-file-changes-count")?.textContent).toBe("+15 -5");
    expect(more()?.textContent).toBe("再显示 2 个文件");

    await act(async () => more()!.click());
    expect(more()?.getAttribute("aria-expanded")).toBe("true");
    expect(rows()).toEqual(files.map(file => file.path));
    await act(async () => more()!.click());
    expect(more()?.getAttribute("aria-expanded")).toBe("false");
    expect(rows()).toHaveLength(3);
  } finally {
    await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals();
  }
});
