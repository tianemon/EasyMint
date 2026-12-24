// @vitest-environment happy-dom
import { act, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { PackageHost, usePackageSlot } from "./Host";
import { uiI18n } from "../../lib/i18n";
import type { PackageDirectory, PackageRequest } from "@shared/mibo-package";
import { MiBoMore } from "../paper/More";

const link = {
  instanceId: "test",
  deviceId: "device",
  state: "connected" as const,
  access: { manage: true, projects: false, editRole: false },
};
function listing(): PackageDirectory {
  return {
    protocol: 1,
    revision: 1,
    items: [
      {
        id: "count",
        digest: "hash",
        enabled: true,
        installId: "this",
        revision: 1,
        version: "1.0.0",
        builtin: false,
        title: "计数",
        placements: [
          { slot: "mibo.features", icon: "Blocks", title: "计数", command: "go" },
          { slot: "mibo.message.actions", icon: "Blocks", title: "计数", command: "go" },
        ],
      },
    ],
  };
}
const btn = (name: string) =>
  Array.from(document.querySelectorAll("button")).find(
    (b) => b.textContent === name || b.getAttribute("aria-label") === name,
  );
function Message() {
  const actions = usePackageSlot("mibo.message.actions", { messageRef: "one", text: "chosen line" });
  return (
    <div>
      {actions.map((a) => (
        <button key={a.key} onClick={a.click}>
          test-action
        </button>
      ))}
    </div>
  );
}
let root: ReturnType<typeof createRoot>;
const rpc = vi.fn<(q: PackageRequest, instance: string, device: string) => Promise<unknown>>();
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("electronAPI", { mintBot: { pluginRuntime: rpc } });
  await uiI18n.changeLanguage("zh-CN");
  root = createRoot(document.body.appendChild(document.createElement("div")));
  rpc.mockReset();
});
afterEach(async () => {
  await act(() => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});
async function show(directory: PackageDirectory, deviceId = link.deviceId) {
  await act(async () =>
    root.render(
      <StrictMode>
        <PackageHost link={{ ...link, deviceId }} live visible directory={directory}>
          <MiBoMore active state={{ notes: false, journal: false, library: false, ledger: false }} onOpen={() => {}} />
          <Message />
        </PackageHost>
      </StrictMode>,
    ),
  );
}
it("renders registered pages when no native feature is active and never sends a chat message for a manual action", async () => {
  rpc.mockResolvedValue({ count: 2 });
  await show(listing());
  await act(() => btn("更多")!.click());
  expect(btn("计数")).toBeTruthy();
  await act(() => btn("计数")!.click());
  expect(rpc).toHaveBeenCalledOnce();
  expect(rpc).toHaveBeenCalledWith(
    expect.objectContaining({ action: "invoke", command: "go", input: {} }),
    "test",
    "device",
  );
  expect(document.querySelector("dialog")?.textContent).toContain('"count": 2');
  await act(() => btn("关闭插件")!.click());
  await act(() => btn("test-action")!.click());
  expect(rpc).toHaveBeenLastCalledWith(
    expect.objectContaining({ action: "invoke", input: { text: "chosen line", messageRef: "one" } }),
    "test",
    "device",
  );
  const d = listing();
  d.items[0]!.enabled = false;
  d.revision++;
  await show(d);
  expect(btn("test-action")).toBeUndefined();
  expect(document.querySelector("dialog")?.textContent).toContain("停用");
});
it("drops results after switching the paired device", async () => {
  let complete!: (data: string) => void;
  rpc.mockReturnValue(
    new Promise<string>((done) => {
      complete = done;
    }),
  );
  await show(listing());
  await act(() => btn("test-action")!.click());
  await show(listing(), "other");
  await act(async () => complete("old pairing"));
  expect(document.querySelector("dialog")).toBeNull();
  expect(document.body.textContent).not.toContain("old pairing");
});

it("controls packaged built-in features only through the original extension manager", async () => {
  const d = listing();
  d.items[0]!.builtin = true;
  const toggle = vi.fn(async () => {});
  rpc.mockResolvedValue({ enabled: false });
  await act(async () =>
    root.render(
      <PackageHost link={link} live visible directory={d}>
        <MiBoMore
          active
          state={{ notes: true, journal: true, ledger: true, library: true }}
          toggle={toggle}
          onOpen={() => {}}
        />
      </PackageHost>,
    ),
  );
  await act(() => btn("更多")!.click());
  const manage = document.querySelector<HTMLButtonElement>(".mibo-more-grid .mibo-ext-action")!;
  await act(() => manage.click());
  const items = document.querySelectorAll<HTMLButtonElement>(".mibo-more-grid [role=switch]");
  expect(items).toHaveLength(5);
  await act(async () => items[4]!.click());
  expect(toggle).not.toHaveBeenCalled();
  expect(rpc).toHaveBeenCalledExactlyOnceWith(
    { action: "admin", request: { action: "configure", id: "count", revision: 1, enabled: false } },
    "test",
    "device",
  );
});
