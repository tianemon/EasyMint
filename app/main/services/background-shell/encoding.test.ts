import { expect, it } from "vitest";
import { createCodingAwareDecoder } from "./encoding";

it.each(["darwin", "linux"] as const)("%s: a broken byte sequence never recodes surrounding UTF-8", platform => {
  const bytes = Buffer.concat([Buffer.from("中文输出字").subarray(0, -1), Buffer.from("\n下一段中文🌿")]);
  for (let i = 0; i <= bytes.length; i++) {
    const d = createCodingAwareDecoder(platform);
    expect(d.feed(bytes.subarray(0, i)) + d.feed(bytes.subarray(i)) + d.finish()).toBe("中文输出�\n下一段中文🌿");
  }
});

it("flushes an incomplete terminal character exactly once", () => {
  const d = createCodingAwareDecoder("darwin");
  expect(d.feed(Buffer.from("完成").subarray(0, -1))).toBe("完");
  expect(d.finish()).toBe("�");
  expect(d.finish()).toBe("");
});

it("retains Windows native GBK output", () => {
  const d = createCodingAwareDecoder("win32");
  expect(d.feed(Buffer.from("d6d0cec4", "hex")) + d.finish()).toBe("中文");
});
