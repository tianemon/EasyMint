import { describe, expect, it } from "vitest";
import { inlineImages, inlineImageSrc } from "./inline-images";

describe("encoded image blocks", () => {
  it("only extracts image blocks with data and a usable image MIME type", () => {
    const png = { type: "image", mimeType: "image/png", data: "YWJj" };
    const jpeg = { type: "image", mimeType: "image/jpeg", data: "ZGVm" };
    expect(inlineImages([{ type: "text", text: "/tmp/screenshot.png" }, png,
      { type: "image", mimeType: "text/html", data: "bad" }, { type: "image", mimeType: "image/png", data: "" }, jpeg]))
      .toEqual([png, jpeg]);
    expect(inlineImages("/tmp/screenshot.png")).toEqual([]);
    expect(inlineImageSrc(png as Parameters<typeof inlineImageSrc>[0])).toBe("data:image/png;base64,YWJj");
  });
});
