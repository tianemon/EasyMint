import { expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
vi.mock("electron", () => ({ protocol: {} }));
import { assetResponse, leaseAsset, releaseAsset } from "./chat-asset-stream";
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
