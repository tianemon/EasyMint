import { it, expect } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { htmlDelivery, inlineHtml } from "./chat-html";
it("allows a standalone interactive example and keeps multi-file deliveries as current-file cards", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "em-html-"));
  try {
    const file = path.join(dir, "page.html");
    await fs.writeFile(
      file,
      '<p>示例</p><style>p{background:url("data:image/png;base64,AA==")}</style><button>切换</button><script>document.querySelector("button").onclick=()=>{};</script><a href="https://example.org">说明</a>',
    );
    expect(await htmlDelivery(file, true)).toEqual({});
    await fs.writeFile(
      file,
      '<link rel="stylesheet" href="./layout.css"><div id="app"></div><script src="./app.js"></script>',
    );
    expect(await htmlDelivery(file, false)).toEqual({ currentFile: true });
    await expect(htmlDelivery(file, true)).rejects.toThrow("other files");
    await fs.writeFile(file, "  ");
    await expect(htmlDelivery(file, true)).rejects.toThrow("empty");
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

it("detects responsive and SVG references while keeping inlined srcset data URLs valid", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "em-html-srcset-"));
  const file = path.join(dir, "page.html");
  try {
    const data = "data:image/png;base64,AA==";
    await fs.writeFile(file, `<img srcset="${data} 1x, ${data} 2x">`);
    expect(await htmlDelivery(file, true)).toEqual({});
    for (const source of [
      `<picture><source srcset="./wide.png 2x"><img srcset="${data} 1x"></picture>`,
      `<img srcset="${data} 1x, ./wide.png 2x">`,
      '<link rel="preload" as="image" imagesrcset="./wide.png 2x">',
      '<video poster="./cover.png"></video>',
      '<svg><use href="./symbols.svg#icon"></use></svg>',
    ]) {
      await fs.writeFile(file, source);
      expect(await htmlDelivery(file, false)).toEqual({ currentFile: true });
      await expect(htmlDelivery(file, true)).rejects.toThrow("other files");
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

it("adds sizing and appearance messages only to the inline presentation and respects an authored fixed scheme", () => {
  const page = '<meta name="color-scheme" content="only light"><p>原型</p><script>window.demo=1</script>';
  const inline = inlineHtml(page);
  expect(inline).toContain("window.demo=1");
  expect(inline).toContain("easymint.inline-page.v1");
  expect(inline).not.toContain(":where(html)");
  expect(inline.match(/name="color-scheme"/g)).toHaveLength(1);
  expect(inlineHtml("<p>原型</p>")).toContain(":where(html)");
});
