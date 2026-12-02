// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { uiI18n } from "../../lib/i18n";
import { AssetContext } from "./asset-context";
import { InlineAsset } from "./InlineAsset";
import { AssetReader } from "./AssetReader";

const assetId = "123e4567-e89b-12d3-a456-426614174000";
const source = "flowchart TD\n A[对话] --> B[结果]";
const snapshotUrl = "asset://snapshot/diagram.svg";
const stamp = { assetId, version: 1, title: "已交付流程图", display: "inline" };
const preview = { kind: "diagram", mime: "image/svg+xml", name: "原图.mmd", url: snapshotUrl, diagramSource: source, stamp };
const renderDiagram = vi.fn(async () => ({ svg: "<svg></svg>", summary: "对话 → 结果" }));
const openPreview = vi.fn(async () => preview);
const select = vi.fn();
let container: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  await uiI18n.changeLanguage("zh-CN");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("IntersectionObserver", undefined);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("electronAPI", { assets: { preview: openPreview, release: async () => {}, diagram: renderDiagram } });
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:restyled-diagram");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  renderDiagram.mockReset();
  renderDiagram.mockResolvedValue({ svg: "<svg></svg>", summary: "对话 → 结果" });
  openPreview.mockClear();
  select.mockClear();
});

it("restyles an archived inline diagram while keeping its chat reference action", async () => {
  const workspace = { root: "/project", select } as never;
  await act(async () => {
    root.render(createElement(AssetContext.Provider, { value: workspace },
      createElement(InlineAsset, { content: `${assetId}/1\n旧标题` })));
  });
  expect(renderDiagram).toHaveBeenCalledWith(source);
  expect(container.querySelector("figure img")?.getAttribute("src")).toBe("blob:restyled-diagram");

  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!.click());
  const item = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    .find((button) => button.textContent?.includes("在聊天中引用"));
  expect(item).toBeDefined();
  await act(async () => item!.click());
  expect(select).toHaveBeenCalledWith(expect.objectContaining({ name: "已交付流程图", stamp }), { focusComposer: true });
});

it("falls back to the saved diagram if restyling an archived preview fails", async () => {
  renderDiagram.mockRejectedValueOnce(new Error("render failed"));
  const workspace = { root: "/project", select } as never;
  await act(async () => {
    root.render(createElement(AssetContext.Provider, { value: workspace },
      createElement(InlineAsset, { content: `${assetId}/1\n旧标题` })));
  });
  expect(container.querySelector("figure img")?.getAttribute("src")).toBe(snapshotUrl);
  expect(container.querySelectorAll("figure button")).toHaveLength(2);
});

it("restyles an archived diagram in the file reader", async () => {
  await act(async () => {
    root.render(createElement(AssetReader, { root: "/project", item: { target: { assetId, version: 1 }, name: "旧标题" } }));
  });
  expect(renderDiagram).toHaveBeenCalledWith(source);
  expect(container.querySelector("img[data-diagram-preview]")?.getAttribute("src")).toBe("blob:restyled-diagram");
  expect(container.querySelector(".em-visual-actions")).toBeNull();
});
