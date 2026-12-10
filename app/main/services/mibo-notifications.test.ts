import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { describe, expect, it } from "vitest";
import { MiBoLink } from "./mibo-link";

async function fixture(run: (host: MiBoLink, url: string) => Promise<void>) {
  const root = mkdtempSync(path.join(os.tmpdir(), "mibo-notifications-"));
  const host = new MiBoLink(root, undefined, () => ({}), async () => ({}), () => {});
  try {
    const port = await host.listen("127.0.0.1", 0);
    await run(host, `http://127.0.0.1:${port}`);
  } finally {
    await host.close();
    rmSync(root, { force: true, recursive: true });
  }
}

function post(url: string, endpoint: string, credential: string, data: object) {
  return fetch(url + endpoint, {
    method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + credential },
    body: JSON.stringify(data),
  });
}

function connect(url: string, credential: string, endpoint = "/notifications") {
  return new WebSocket(url.replace(/^http/u, "ws") + endpoint, { headers: { authorization: "Bearer " + credential } });
}

describe("MiBo live message notifications", () => {
  it("only sends content-free new messages to authenticated live chat devices; revocation closes the stream", async () => {
    await fixture(async (host, url) => {
      const phone = host.pair("phone");
      await expect(once(connect(url, "invalid"), "open")).rejects.toThrow("401");
      await expect(once(connect(url, phone.deviceCredential), "open")).rejects.toThrow("401");
      host.notifyMessage("previous-only");
      const socket = connect(url, phone.credential);
      const frames: object[] = [];
      socket.on("message", data => frames.push(JSON.parse(data.toString())));
      await once(socket, "open");
      host.emit("mintbot:changed");
      const next = once(socket, "message");
      host.notifyMessage("published-reply-id");
      await next;
      expect(frames).toEqual([{ kind: "message", id: expect.stringMatching(/^[a-f0-9]{64}$/), instanceId: host.instanceId }]);
      const closed = once(socket, "close");
      expect((await post(url, "/revoke", phone.credential, { deviceId: phone.deviceId })).status).toBe(200);
      await closed;
      await expect(once(connect(url, phone.credential), "open")).rejects.toThrow("401");
    });
  });
  it("closes a receive-only connection if the client writes", async () => {
    await fixture(async (host, url) => {
      const phone = host.pair("phone");
      const socket = connect(url, phone.credential);
      await once(socket, "open");
      const close = once(socket, "close");
      socket.send("not allowed");
      expect((await close)[0]).toBe(1008);
    });
  });
});
