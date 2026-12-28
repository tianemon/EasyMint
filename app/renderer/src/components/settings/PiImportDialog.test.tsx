// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { PiImportRequest, PiImportSummary } from "@shared/pi-config-import";
import { PiImportDialog } from "./PiImportDialog";
const load = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../../stores/settings-store", () => ({ useSettingsStore: { getState: () => ({ loadFromElectron: load }) } }));

async function fixture() {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const close = vi.fn();
  const api = vi.fn(
    async (input: PiImportRequest): Promise<PiImportSummary> => ({
      sourceDir: "/demo/pi",
      revision: input.decisions ? "reviewed" : "initial",
      found: true,
      providers: 1,
      projects: 0,
      sessions: 0,
      mcpServers: 0,
      conflicts: 0,
      duplicates: 0,
      providerConflictSessions: 0,
      invalidSessions: 0,
      skippedSettings: [],
      skippedMcpServers: [],
      mcpOAuth: false,
      oauth: false,
      entries: [
        {
          group: "provider",
          key: "p",
          label: "Demo",
          action: input.decisions?.p ?? "import",
          status: "new",
          options: ["import", "skip"],
        },
        {
          group: "provider",
          key: "second",
          label: "Existing",
          action: input.decisions?.second ?? "skip",
          status: "conflict",
          options: ["skip", "replace"],
        },
      ],
      ...(input.apply ? { verified: 1, backup: "/demo/backup" } : {}),
    }),
  );
  vi.stubGlobal("electronAPI", { settings: { piImport: api, cancelPiImport: vi.fn() } });
  await act(async () => root.render(<PiImportDialog close={close} />));
  const button = (name: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === name)!;
  const click = async (name: string) => act(async () => button(name).click());
  const cleanup = async () => {
    await act(() => root.unmount());
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  };
  return { api, click, button, close, cleanup };
}
it("binds application to the reviewed selection and shows a real receipt", async () => {
  const { api, click, close, cleanup } = await fixture();
  try {
    await act(() => document.querySelector<HTMLButtonElement>('[aria-label="Demo"]')!.click());
    await click("覆盖");
    await click("核对导入计划");
    expect(api.mock.calls.at(-1)?.[0].decisions).toEqual({ p: "skip", second: "replace" });
    expect(api.mock.calls.some(([req]) => req.apply)).toBe(false);
    await click("确认导入");
    expect(api.mock.calls.at(-1)?.[0]).toMatchObject({
      sourceDir: "/demo/pi",
      revision: "reviewed",
      apply: true,
      decisions: { p: "skip", second: "replace" },
    });
    expect(document.body.textContent).toContain("/demo/backup");
    expect(load).toHaveBeenCalledOnce();
    await click("完成");
    expect(close).toHaveBeenCalledWith(expect.objectContaining({ verified: 1 }));
  } finally {
    await cleanup();
  }
});
it("returns to selection on stale review and never retries the write on cancel", async () => {
  const { api, click, close, cleanup } = await fixture();
  try {
    await click("核对导入计划");
    api.mockRejectedValueOnce(new Error("需要重新预览"));
    await click("确认导入");
    expect(document.body.textContent).toContain("需要重新预览");
    await click("取消");
    expect(close).toHaveBeenCalledOnce();
    expect(api.mock.calls.filter(([req]) => req.apply)).toHaveLength(1);
    expect(load).not.toHaveBeenCalled();
  } finally {
    await cleanup();
  }
});
