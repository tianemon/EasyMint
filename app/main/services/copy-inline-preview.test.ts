import { expect, it, vi } from "vitest";
vi.mock("electron", () => ({ clipboard: {}, protocol: {} }));
import { captureBounds } from "./copy-inline-preview";
import { ownsHtmlLease, leaseAsset, releaseAsset } from "./chat-asset-stream";
it("copies only fully visible frame pixels in Electron coordinates", () => {
  const rect = { x: 10.1, y: 20, width: 40, height: 50, viewportWidth: 100, viewportHeight: 100 };
  expect(captureBounds(rect, 1.5)).toEqual({ x: 16, y: 30, width: 59, height: 75 });
  expect(() => captureBounds({ ...rect, y: 75 }, 1)).toThrow();
  expect(() => captureBounds({ ...rect, width: NaN }, 1)).toThrow();
  expect(() => captureBounds(null, 1)).toThrow();
});
it("requires the live HTML lease belonging to the requesting window", () => {
  let valid = true;
  const html = leaseAsset({ file: "page.html", mime: "text/html", owner: 2, valid: () => valid });
  const video = leaseAsset({ file: "video.mp4", mime: "video/mp4", owner: 2, valid: () => true });
  try {
    expect(ownsHtmlLease(2, html)).toBe(true);
    expect(ownsHtmlLease(1, html)).toBe(false);
    expect(ownsHtmlLease(2, video)).toBe(false);
    valid = false;
    expect(ownsHtmlLease(2, html)).toBe(false);
  } finally {
    releaseAsset(2);
  }
  expect(ownsHtmlLease(2, html)).toBe(false);
});
