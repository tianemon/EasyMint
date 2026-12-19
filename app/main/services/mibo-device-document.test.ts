import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { miBoDeviceGrants } from "./mibo-device-grants";
import { saveDeviceDocument } from "./mibo-device-document";

const fixture = vi.hoisted(() => ({ root: "", documents: "" }));
vi.mock("electron", () => ({ app: { isPackaged: false, getPath: (kind: string) =>
  kind === "documents" ? fixture.documents : path.join(process.cwd(), "temp", "mock-user-data") } }));

const input = () => ({ operationId: randomUUID(), name: "简报.md", content: "标题\nHello 👋" });
const grants = () => miBoDeviceGrants(path.join(fixture.root, "pc"), randomUUID(), randomUUID());
const output = () => path.join(fixture.documents, "MiBo");
beforeEach(() => {
  fixture.root = mkdtempSync(path.join(process.cwd(), "mibo-write-fixture-"));
  fixture.documents = path.join(fixture.root, "本机文档");
  mkdirSync(fixture.documents);
});
afterEach(() => rmSync(fixture.root, { recursive: true, force: true }));

it("allows only a single bounded document and no other paths, scripts, controls or expired requests", async () => {
  const grant = grants();
  grant.changeDevice(true);
  const run = (payload: unknown, ttl = 15000) => saveDeviceDocument(grant.directory, grant.documentGrant, payload,
    Date.now() + ttl, new AbortController().signal);
  for (const name of ["../a.md", "C:\\tmp\\a.md", "a/b.md", "a.jpg", "run.sh", ".a.md", "LPT1.txt", "x:stream.txt", "a\u202E.txt", "a\u0000.md"]) {
    await expect(run({ ...input(), name })).rejects.toThrow();
  }
  await expect(run({ ...input(), path: "elsewhere" })).rejects.toThrow();
  await expect(run({ ...input(), content: "数".repeat(21846) })).rejects.toThrow();
  await expect(run({ ...input(), content: "\u0000" })).rejects.toThrow();
  await expect(run(input(), -1)).rejects.toThrow("过期");
  expect(readdirSync(fixture.documents)).toEqual([]);
  await expect(run({ ...input(), content: "a".repeat(65536) })).resolves.toMatchObject({ size: 65536 });
});

it("rejects linked folders and names without disclosing a local path or reading existing content", async () => {
  const grant = grants();
  grant.changeDevice(true);
  const req = input();
  const save = () => saveDeviceDocument(grant.directory, grant.documentGrant, req, Date.now() + 15000, new AbortController().signal);
  const outside = path.join(fixture.root, "outside");
  mkdirSync(outside);
  symlinkSync(outside, output(), "junction");
  await expect(save()).rejects.toThrow("核对");
  expect(readdirSync(outside)).toEqual([]);
  renameSync(output(), path.join(fixture.documents, "old"));
  mkdirSync(output());
  const existing = path.join(outside, req.name);
  writeFileSync(existing, "original");
  symlinkSync(existing, path.join(output(), req.name));
  await expect(save()).rejects.not.toThrow(fixture.root);
  expect(readFileSync(existing, "utf8")).toBe("original");
});

it("saves to the paired PC over the live link, verifies retries, and enforces the local grant on every request", async () => {
  const [{ MiBoLink }, { miBoDevice }, { Store }, { ProjectService }] = await Promise.all([
    import("./mibo-link"), import("./mibo-device"), import("./store"), import("./project-service")]);
  const home = path.join(fixture.root, "host");
  mkdirSync(home);
  const host = new MiBoLink(home, undefined, () => ({}), async () => ({}), () => {});
  const store = new Store(path.join(fixture.root, "pc"));
  let worker: ReturnType<typeof miBoDevice> | undefined;
  try {
    const url = "http://127.0.0.1:" + await host.listen("127.0.0.1", 0);
    const pc = { ...host.pair("PC"), url };
    const deviceGrant = miBoDeviceGrants(store.getDataDir(), pc.instanceId, pc.deviceId);
    deviceGrant.change(true);

    worker = miBoDevice(pc, store, new ProjectService(store), {} as import("./agent-service").AgentService);
    const saved = () => host.device(pc.deviceId)?.writeDocuments;
    await expect.poll(saved).toBe(false);
    const req = input();
    const send = (payload = req) => host.request(pc.deviceId, "ordinary-file-write", payload);
    await expect(send()).rejects.toThrow("操作电脑");
    worker.changeDevice(true);
    await expect.poll(saved).toBe(true);
    expect(miBoDeviceGrants(store.getDataDir(), pc.instanceId, randomUUID()).documentGrant()).toBeUndefined();
    const result = { name: req.name, stored: true, size: Buffer.byteLength(req.content),
      sha256: createHash("sha256").update(req.content).digest("hex") };
    await expect(Promise.all([send(), send()])).resolves.toEqual([result, result]);
    const file = path.join(output(), req.name);
    expect(readFileSync(file, "utf8")).toBe(req.content);
    expect(readFileSync(path.join(deviceGrant.directory, "document-receipts.json"), "utf8")).not.toContain("Hello");
    await expect(send({ ...req, name: "变更.txt" })).rejects.toThrow("已改变");
    await expect(send({ ...req, content: "变更" })).rejects.toThrow("已改变");
    await expect(send(input())).rejects.toThrow("已存在");
    writeFileSync(file, req.content.replace("Hello", "HELLO"));
    await expect(send()).rejects.toThrow("核对");
    expect(readdirSync(output())).toEqual([req.name]);
    deviceGrant.changeDevice(false); // Peer still advertises true. Enforcement must be on the device.
    await expect(send({ ...input(), name: "new.txt" })).rejects.toThrow("操作电脑");
    worker.changeDevice(false);
    await expect.poll(saved).toBe(false);
    expect(deviceGrant.readFiles()).toBe(false);
    expect(readdirSync(output())).toEqual([req.name]);
    worker.changeDevice(true);
    await expect.poll(saved).toBe(true);
    await expect(send()).rejects.toThrow("已存在"); // A fresh grant must not confer replay access to earlier files.
    await expect(send({ ...input(), name: "new.txt" })).resolves.toMatchObject({ stored: true, name: "new.txt" });
  } finally {
    worker?.close();
    await host.close();
  }
});

it("keeps legacy peers usable without sending them unrecognized document commands", async () => {
  const { MiBoLink, watchMiBoDevice } = await import("./mibo-link");
  const host = new MiBoLink(fixture.root, undefined, () => ({}), async () => ({}), () => {});
  let legacy: ReturnType<typeof watchMiBoDevice> | undefined;
  try {
    const url = "http://127.0.0.1:" + await host.listen("127.0.0.1", 0);
    const pc = { ...host.pair("旧电脑"), url };
    const execute = vi.fn(async () => []);
    legacy = watchMiBoDevice(pc, execute, true);
    await expect.poll(() => host.device(pc.deviceId)?.executionOnline).toBe(true);
    expect(host.device(pc.deviceId)?.writeDocuments).toBeUndefined();
    await expect(host.request(pc.deviceId, "ordinary-file-write", input())).rejects.toThrow("不支持");
    expect(execute).not.toHaveBeenCalled();
    await expect(host.request(pc.deviceId, "projects", {})).resolves.toEqual([]);
  } finally {
    legacy?.close();
    await host.close();
  }
});
