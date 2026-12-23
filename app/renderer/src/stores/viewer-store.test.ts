// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { useViewerStore } from "./viewer-store";

it("opens chat images in the global viewer, releases on close and ignores a late preview", async () => {
  const original = window.electronAPI;
  const release = vi.fn();
  const preview = vi.fn(async () => ({ kind: "image", name: "saved.png", url: "em-asset://test/image" }));
  Object.assign(window, { electronAPI: { assets: { preview, release } } });
  const viewer = useViewerStore.getState();
  const open = () => viewer.openAssetImage("/root", { path: "saved.png" }, () => true);
  try {
    await open();
    expect(useViewerStore.getState().image?.src).toBe("em-asset://test/image");
    viewer.closeImage();
    expect(release).toHaveBeenCalledWith("em-asset://test/image");
    const delayed = open();
    viewer.openImage("data:image/png;base64,dGVzdA==");
    await delayed;
    expect(useViewerStore.getState().image?.src).toContain("data:image/png");
    expect(release).toHaveBeenCalledTimes(2);
  } finally {
    viewer.closeImage();
    Object.assign(window, { electronAPI: original });
  }
});
