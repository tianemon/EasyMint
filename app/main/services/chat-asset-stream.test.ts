import { expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
vi.mock("electron", () => ({ protocol: {} }));
import { assetResponse, leaseAsset, leaseProjectPage, releaseAsset } from "./chat-asset-stream";
import { projectPagePreview } from "./project-page-preview";
it("serves media ranges, suffixes and HEAD only while the issuing project still owns the grant", async () => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "em-preview-test-")));
  const file = path.join(dir, "video.mp4");
  await fs.writeFile(file, "0123456789");
  let valid = true;
  const url = leaseAsset({ file, owner: 2, mime: "video/mp4", valid: () => valid });
  const range = (value: string) => assetResponse(new Request(url, { headers: { Range: value } }));
  try {
    const middle = await range("bytes=3-6");
    expect(middle.status).toBe(206);
    expect(middle.headers.get("Content-Range")).toBe("bytes 3-6/10");
    expect(await middle.text()).toBe("3456");
    expect(await (await range("bytes=-2")).text()).toBe("89");
    expect((await range("bytes=10-")).status).toBe(416);
    const head = await assetResponse(new Request(url, { method: "HEAD" }));
    expect(head.headers.get("Content-Length")).toBe("10");
    expect(await head.text()).toBe("");
    releaseAsset(1, url);
    expect((await assetResponse(new Request(url, { method: "HEAD" }))).status).toBe(200);
    valid = false;
    expect((await range("bytes=0-1")).status).toBe(403);
    valid = true;
    releaseAsset(2, url);
    expect((await range("bytes=0-1")).status).toBe(403);
  } finally {
    releaseAsset(2);
    await fs.rm(dir, { recursive: true, force: true });
  }
});

it("serves a static project page and its linked local resources within a temporary preview grant", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "em-project-page-"));
  try {
    await fs.mkdir(path.join(dir, "pages"));
    await fs.mkdir(path.join(dir, "styles"));
    const entry = path.join(dir, "pages", "demo draft.html");
    await fs.writeFile(entry, '<link rel="stylesheet" href="../styles/main.css?v=1"><script src="notes.js"></script><p>Demo</p>');
    await fs.writeFile(path.join(dir, "styles", "main.css"), '@import url("notes theme.css");');
    await fs.writeFile(path.join(dir, "styles", "notes theme.css"), 'p { background-image: url("/mark.png"); }');
    await fs.writeFile(path.join(dir, "mark.png"), "image fixture");
    await fs.writeFile(path.join(dir, "unlinked.png"), "an unrelated fixture");
    let valid = true;
    const url = leaseProjectPage(await projectPagePreview(dir, entry), { owner: 3, valid: () => valid });
    const request = (relative: string) => assetResponse(new Request(new URL(relative, url)));
    const page = await request(url);
    expect(page.status).toBe(200);
    expect(page.headers.get("Content-Security-Policy")).toContain("sandbox; default-src 'none'; script-src 'none'; connect-src 'none'");
    expect(page.headers.get("Cache-Control")).toBe("no-store");
    const html = await page.text();
    expect(html).toContain("../styles/main.css?v=1");
    expect(html).toContain("<p>Demo</p>");
    expect(html).not.toContain("notes.js");
    expect(await (await request("../styles/main.css?v=1")).text()).toBe('@import url("notes theme.css");');
    expect((await request("../styles/notes%20theme.css")).headers.get("Content-Type")).toBe("text/css; charset=utf-8");
    expect(await (await request("/mark.png")).text()).toBe("image fixture");
    expect((await request("/unlinked.png")).status).toBe(403);
    releaseAsset(2, url);
    expect((await request(url)).status).toBe(200);
    valid = false;
    expect((await request(url)).status).toBe(403);
    valid = true;
    releaseAsset(3, url);
    expect((await request(url)).status).toBe(403);
    expect((await request("/mark.png")).status).toBe(403);
  } finally {
    releaseAsset(3);
    await fs.rm(dir, { recursive: true, force: true });
  }
});
