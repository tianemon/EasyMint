import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { expect, it, vi } from "vitest";
import { miboConnectionMethods } from "../../../shared/mibo-runtime";
import { MiBoLink } from "../mibo-link";

const fixture = vi.hoisted(() => ({ dispatch: vi.fn<(input: unknown, output: unknown) => void>() }));
vi.mock("node:http", async original => ({
  ...await original<typeof import("node:http")>(),
  createServer: (handler: typeof fixture.dispatch) => {
    fixture.dispatch.mockImplementation(handler);
    return { on: vi.fn(), address: () => ({ address: "127.0.0.1" }), close: (done: () => void) => done() };
  },
}));

// Request envelope only. No network socket, MiBo host, provider, or real pairing.
function send(method: string, token?: string, forwarded = false) {
  return new Promise<{ status: number; text: string }>(resolve => {
    const headers = { authorization: token && "Bearer " + token, "x-forwarded-proto": forwarded ? "http" : undefined };
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify({ method, args: [] }))]), {
      url: "/chat", method: "POST", headers, socket: { remoteAddress: "127.0.0.1" },
    });
    let status = 0;
    fixture.dispatch(req, {
      writeHead(code: number) { status = code; },
      end(text: string) { resolve({ status, text }); },
    });
  });
}

it("gates every channel RPC including QR reads on secure transport and personal client pairing", async () => {
  const root = mkdtempSync(join(tmpdir(), "mibo-channel-protocol-"));
  const invoke = vi.fn(() => "fixture");
  const link = new MiBoLink(root, undefined, invoke, async () => ({}), () => {});
  try {
    const manager = link.pair("owner");
    const mobile = link.pair("phone");
    for (const method of miboConnectionMethods) {
      invoke.mockClear();
      expect((await send(method)).status).toBe(401);
      expect((await send(method, manager.deviceCredential)).status).toBe(401);
      expect(await send(method, manager.credential, true)).toMatchObject({ status: 403, text: expect.stringContaining("加密") });
      expect(invoke).not.toHaveBeenCalled();
      expect((await send(method, manager.credential)).status).toBe(200);
      expect(invoke).toHaveBeenCalledExactlyOnceWith(method, [], manager.deviceId);
      expect((await send(method, mobile.credential)).status).toBe(200);
      expect(invoke).toHaveBeenLastCalledWith(method, [], mobile.deviceId);
    }
  } finally {
    await link.close();
    rmSync(root, { recursive: true, force: true });
  }
});
