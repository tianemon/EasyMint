import { it, expect } from "vitest";
import { imageInput, imageOptions } from "./image-options";

function options(size?: string | number, aspect_ratio?: string, provider = "openai", model = "gpt-image-2.6-flare") {
  return imageOptions(
    imageInput.parse({ prompt: "画一张壁纸", size, aspect_ratio }),
    provider === "openai",
    model,
    false,
    provider,
  );
}
it.each([
  ["720p", undefined, "1280x720"],
  ["1080p", undefined, "1920x1088"],
  [1080, undefined, "1920x1088"],
  ["1920 × 1080", "16:9", "1920x1088"],
  ["1080P", "9:16", "1088x1920"],
  ["1080*1920", undefined, "1088x1920"],
  ["1920x1088", undefined, "1920x1088"],
  ["1080p", "1:1", "1088x1088"],
  ["1440p", undefined, "2560x1440"],
  ["4K", undefined, "3840x2160"],
  ["4K", "9:16", "2160x3840"],
  [undefined, "16:9", "1536x864"],
  [undefined, undefined, "auto"],
] as const)("maps %s %s into a valid canvas", (size, ratio, expected) => {
  expect(options(size, ratio).metadata?.openaiImages.size).toBe(expected);
});
it("uses fixed canvases, resolution tiers and provider-specific aspect options", () => {
  expect(options("1080p", undefined, "openai", "gpt-image-1.5").metadata?.openaiImages.size).toBe("1536x1024");
  expect(options("1080p", "9:16", "google")).toEqual({ size: "2K", aspectRatio: "9:16" });
  expect(options("1920x1080", undefined, "ark")).toEqual({ aspectRatio: "16:9" });
  expect(options("1328x1328", undefined, "siliconflow")).toEqual({ size: "1328x1328" });
  expect(options("1080p", undefined, "siliconflow", "Qwen/Qwen-Image-Edit-2509")).toEqual({});
  expect(() => options("96x64")).toThrow();
  expect(() => options("1080p", "1:0")).toThrow();
});

it("keeps small extreme ratios inside the minimum area and 3:1 bounds", () => {
  expect(options("1K", "3:1").metadata?.openaiImages.size).toBe("1408x480");
  expect(options("1K", "1:3").metadata?.openaiImages.size).toBe("480x1408");
});
it("rejects conflicting orientations before routing, allowing rounded dimensions", () => {
  expect(options("1920x1088", "16:9").metadata?.openaiImages.size).toBe("1920x1088");
  expect(imageOptions({ prompt: "画一张图", size: "auto" }, false, "custom", true)).toEqual({});
  for (const provider of ["google", "openai", "ark"]) {
    expect(() => options("1920x1080", "9:16", provider)).toThrow("conflicts");
    expect(() => options("1366x768", "16:9", provider)).not.toThrow();
  }
});
it("only forwards advanced settings to suitable models", () => {
  const run = (model: string, extra: object) =>
    imageOptions(imageInput.parse({ prompt: "改成夜景", ...extra }), true, model, false);
  for (const quality of ["max", "xhigh"]) {
    expect(run("gpt-image-2.5-sunburst", { quality }).metadata?.openaiImages.quality).toBe(quality);
    expect(() => run("gpt-image-2", { quality })).toThrow("quality");
  }
  expect(() => run("gpt-image-1.5", { complexity: "high" })).toThrow("Complexity");
  expect(() => run("gpt-image-1", { format: "gif" })).toThrow("GIF");
  expect(() => run("gpt-image-1", { reference_paths: ["a.png"], markup_path: "b.png" })).toThrow("Markup");
  expect(run("gpt-image-1.5", { background: "transparent" }).metadata?.openaiImages.background).toBe("transparent");
});
