// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { uiI18n } from "../../lib/i18n";
import { AssetList } from "./AssetList";

vi.mock("./asset-context", () => ({ useAssets: () => ({ root: "/project", session: "current" }) }));

const records = [
  { kind: "document", title: "设计稿" },
  { kind: "image", title: "效果图" },
  { kind: "video", title: "演示视频" },
  { kind: "page", title: "页面原型" },
  { kind: "audio", title: "操作音" },
  { kind: "diagram", title: "架构图" },
].map((item) => ({ ...item, assetId: item.kind, version: 1, sessionId: "current" }));
const list = vi.fn(async (_project: string, sid?: string) =>
  sid
    ? records
    : [...records, { ...records[0]!, assetId: "second-doc", title: "另一会话文档", sessionId: "second" }],
);
let container: HTMLDivElement, root: Root;
const titles = () => Array.from(container.querySelectorAll("li strong"), (el) => el.textContent);

beforeEach(async () => {
  await uiI18n.changeLanguage("zh-CN");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("electronAPI", {
    assets: { list, onChange: () => () => {} },
    conv: { list: async () => [] },
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it.each(["session", "project"] as const)("filters %s outputs with six visible choices", async (scope) => {
  await act(async () => root.render(createElement(AssetList, { scope })));
  expect(list).toHaveBeenCalledWith("/project", scope === "session" ? "current" : undefined);
  const group = container.querySelector<HTMLElement>('[role="group"]')!;
  const buttons = Array.from(group.querySelectorAll("button"));
  expect(buttons.map((b) => b.textContent)).toEqual(["全部", "文档", "图片", "视频", "页面", "其他"]);
  expect(group.textContent).not.toContain("类型");
  expect(group.querySelector("select,[aria-haspopup]")).toBeNull();
  const all = titles();
  expect(buttons[0]!.getAttribute("aria-pressed")).toBe("true");
  for (const [index, expected] of [
    [1, scope === "session" ? ["设计稿"] : ["设计稿", "另一会话文档"]],
    [2, ["效果图"]],
    [3, ["演示视频"]],
    [4, ["页面原型"]],
    [5, ["操作音", "架构图"]],
    [0, all],
  ] as const) {
    const button = buttons[index]!;
    await act(async () => button.click());
    expect(titles()).toEqual(expected);
    expect(group.querySelectorAll('[aria-pressed="true"]')).toHaveLength(1);
    expect(button.getAttribute("aria-pressed")).toBe("true");
  }
});
