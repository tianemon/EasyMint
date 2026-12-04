import { describe, expect, it, vi } from "vitest";
import { IMAGE_PARTIAL_PATH_NOTE, IMAGE_PATH_ONLY_NOTE, encodeAttachedImages } from "@shared/image-context";
import { mapChatHistory, mapSessionMessages, projectUserChatText } from "./chat-utils";

describe("只发送图片路径的历史气泡", () => {
  it("SVG 无法编码为当前内联图片时保留路径提示，普通图片仍能编码", () => {
    const svg = { kind: "image", dataUrl: "data:image/svg+xml;base64,PHN2Zz4=" };
    const png = { kind: "image", dataUrl: "data:image/png;base64,YQ==" };
    expect(encodeAttachedImages([svg])).toEqual({ images: [], imageCount: 1 });
    expect(encodeAttachedImages([svg, png]).images).toEqual([{ type: "image", mimeType: "image/png", data: "YQ==" }]);
    expect(encodeAttachedImages([png], true)).toEqual({ images: [], imageCount: 1 });
  });
  it("重开会话后保留附件预览入口，并标明图片没有直接发送给模型", () => {
    const messages = mapSessionMessages([{
      type: "user",
      uuid: "user-1",
      message: { role: "user", timestamp: 1, content: [{ type: "text", text: `[Image #1: /tmp/diagram.png]\n${IMAGE_PATH_ONLY_NOTE}\n检查布局` }] },
    }]);
    expect(messages[0]).toMatchObject({ text: "检查布局", imagesPathOnly: true, attaches: [{ kind: "image", path: "/tmp/diagram.png" }] });
    expect(messages[0]?.inputImages).toBeUndefined();
  });
  it("混合发送时隐藏路径提示文案，不误标全部图片只传路径", () => {
    const messages = mapSessionMessages([{
      type: "user",
      uuid: "user-2",
      message: { role: "user", timestamp: 1, content: [{ type: "text", text: `[Image #1: /tmp/diagram.svg]\n${IMAGE_PARTIAL_PATH_NOTE}\n检查布局` }] },
    }]);
    expect(messages[0]).toMatchObject({ text: "检查布局", attaches: [{ kind: "image", path: "/tmp/diagram.svg" }] });
    expect(messages[0]?.imagesPathOnly).toBeUndefined();
  });
});

it("prefers original uploads, retains the matching stored image when the cache is gone, and handles Windows paths", async () => {
  const current = String.raw`C:\uploads\screenshot.png`;
  const missing = String.raw`C:\uploads\old-screenshot.png`;
  const readUpload = vi.fn(async (path: string) => path === current ? "data:image/png;base64,b3JpZ2luYWw=" : null);
  vi.stubGlobal("window", { electronAPI: { file: { readUpload } } });
  try {
    const source = `[Image #1: ${current}]\n[Image #2: ${missing}]\n查看截图`;
    const images = [
      { type: "image", data: "YQ==", mimeType: "image/png" },
      { type: "image", data: "Yg==", mimeType: "image/png" },
    ];
    expect(projectUserChatText(source)).toMatchObject({ text: "查看截图", attaches: [{ path: current }, { path: missing }] });
    const [message] = await mapChatHistory([{ type: "user", message: { content: [{ type: "text", text: source }, ...images] } }]);
    expect(message?.attaches).toEqual([
      { kind: "image", path: current, name: "screenshot.png", dataUrl: "data:image/png;base64,b3JpZ2luYWw=" },
      { kind: "image", path: missing, name: "old-screenshot.png", dataUrl: "data:image/png;base64,Yg==" },
    ]);
    expect(readUpload.mock.calls).toEqual([[current], [missing]]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("renders stored image-only messages and does not assign a partial image block to the wrong path", () => {
  const image = { type: "image", data: "YQ==", mimeType: "image/png" };
  const [inline, partial] = mapSessionMessages([
    { type: "user", message: { content: [image] } },
    { type: "user", message: { content: [
      { type: "text", text: "[Image #1: /tmp/a.svg]\n[Image #2: /tmp/b.png]" },
      image,
    ] } },
  ]);
  expect(inline?.attaches).toMatchObject([{ kind: "image", dataUrl: "data:image/png;base64,YQ==" }]);
  expect(partial?.attaches?.map(item => item.dataUrl)).toEqual([undefined, undefined]);
});
