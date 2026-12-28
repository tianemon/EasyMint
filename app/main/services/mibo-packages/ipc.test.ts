import { expect, it, vi } from "vitest";
import type { BotHost } from "../mintbot-lifecycle";
import { registerPluginHandlers } from "./ipc";

it("rejects a pending plugin edit before persistence if the host paused and resumed during inspection", async () => {
  let cycle = 1;
  const handlers = new Map<string, Parameters<BotHost["handle"]>[1]>();
  const update = vi.fn(),
    changed = vi.fn();
  registerPluginHandlers(
    {
      handle: (name, handler) => {
        handlers.set(name, handler);
      },
      active: () => true,
      cycle: () => cycle,
    },
    {
      packages: { request: vi.fn() },
      devices: { get: (id) => ({ id, label: "owner", online: true, access: { manage: true, projects: false } }) },
      loading: { update },
      changed,
      quitting: () => false,
      chatClient: () => {},
      inspect: async () => {
        cycle++;
        return { generation: "current", revision: 1, defaultMode: "direct", search: true, code: false, groups: [] };
      },
    },
  );
  const request = handlers.get("mintbot:plugins")!;
  await expect(
    request({ miboClientId: "owner" } as unknown as Electron.IpcMainInvokeEvent, {
      instanceId: "e979108c-b906-453a-9bd4-d22b2239f694",
      change: { scope: "settings", code: true },
    }),
  ).rejects.toThrow(/主机已变化/);
  expect(update).not.toHaveBeenCalled();
  expect(changed).not.toHaveBeenCalled();
});
