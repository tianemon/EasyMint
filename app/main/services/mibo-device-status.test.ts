import { randomUUID } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { type CpuInfo } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { miBoDeviceStatus } from "../../shared/mibo-device-status";
import { deviceCpuUsage, parseDeviceProcesses, readMiBoDeviceStatus, supportsMiBoDeviceStatus } from "./mibo-device-status";

vi.mock("electron", () => ({ app: { isPackaged: false, getPath: () => path.join(process.cwd(), "temp", "mock-user-data") } }));

it("normalizes platform process samples to a small portable list without paths or internal fields", () => {
  const windows = parseDeviceProcesses(JSON.stringify([
    { name: "C:\\private\\EasyMint", cpu: 125, bytes: 1024, pid: 30, commandLine: "private token" },
    { name: "假\u202E名!", cpu: 0, bytes: 512 },
    { name: "unknown", cpu: "0", bytes: 1024 },
    { name: "broken", cpu: 0, bytes: -1 },
    { name: "bad-cpu", cpu: -5, bytes: 0 },
  ]), "win32", 8);
  expect(windows).toEqual([
    { name: "EasyMint", cpuPercent: 15.6, memoryBytes: 1024 },
    { name: "假名", cpuPercent: 0, memoryBytes: 512 },
  ]);
  const mac = parseDeviceProcesses(
    "20.0 10 /Applications/Some Tool.app/Contents/MacOS/Some Tool\n12.0 1 node\n8.0 1 one\n0.0 999 large\n0.0 100 bigger\n0.0 9 small\ngarbage\n",
    "darwin", 4,
  );
  expect(mac).toEqual([
    { name: "Some Tool", cpuPercent: 5, memoryBytes: 10240 },
    { name: "node", cpuPercent: 3, memoryBytes: 1024 },
    { name: "one", cpuPercent: 2, memoryBytes: 1024 },
    { name: "large", cpuPercent: 0, memoryBytes: 999 * 1024 },
    { name: "bigger", cpuPercent: 0, memoryBytes: 102400 },
  ]);
  expect(miBoDeviceStatus.shape.processes.safeParse([...mac, ...mac]).success).toBe(false);
  expect(miBoDeviceStatus.shape.processes.safeParse([{ ...mac[0], pid: 1 }]).success).toBe(false);
});

it("reports measured busy CPU time, not load average or unsupported readings", () => {
  const cpu = (user: number, idle: number): CpuInfo => ({ model: "", speed: 0, times: { user, idle, nice: 0, sys: 0, irq: 0 } });
  expect(deviceCpuUsage([cpu(100, 1000), cpu(0, 2000)], [cpu(140, 1060), cpu(10, 2090)])).toBe(25);
  expect(deviceCpuUsage([cpu(100, 1000)], [cpu(99, 1000)])).toBeNull();
  expect(deviceCpuUsage([cpu(100, 1000)], [cpu(100, 1000)])).toBeNull();
  expect(deviceCpuUsage([cpu(100, 1000)], [])).toBeNull();
});

it("allows exactly an empty object and checks the live grant both before and after sampling", async () => {
  const signal = new AbortController().signal;
  const until = Date.now() + 10_000;
  const compute = vi.fn();
  for (const payload of [undefined, null, [], { command: "Get-Process" }, { project: "anything" }])
    await expect(readMiBoDeviceStatus(payload, until, signal, () => true, compute)).rejects.toThrow();
  await expect(readMiBoDeviceStatus({}, until, signal, () => false, compute)).rejects.toThrow("未获准");
  await expect(readMiBoDeviceStatus({}, Date.now() - 1, signal, () => true, compute)).rejects.toThrow("已过期");
  expect(compute).not.toHaveBeenCalled();
  let grant = true;
  await expect(readMiBoDeviceStatus({}, until, signal, () => grant, async () => {
    grant = false;
    return {} as never;
  })).rejects.toThrow("未获准");
});

it.skipIf(!supportsMiBoDeviceStatus)("reads status of the authenticated paired desktop without creating a project or agent, fails closed offline and on revoked grants", async () => {
  const [{ MiBoLink, watchMiBoDevice }, { miBoDevice }, { Store }, { ProjectService }] = await Promise.all([
    import("./mibo-link"), import("./mibo-device"), import("./store"), import("./project-service"),
  ]);
  const root = mkdtempSync(path.join(process.cwd(), "mibo-status-fixture-"));
  const home = path.join(root, "host");
  mkdirSync(home);
  const host = new MiBoLink(home, undefined, () => ({}), async () => { throw new Error("must not involve host agent"); }, () => {});
  let worker: ReturnType<typeof miBoDevice> | undefined;
  let oldWorker: ReturnType<typeof watchMiBoDevice> | undefined;
  try {
    const url = "http://127.0.0.1:" + await host.listen("127.0.0.1", 0);
    const pc = { ...host.pair("新电脑"), url };
    const legacy = { ...host.pair("旧电脑"), url };
    const store = new Store(path.join(root, "pc"));
    const projects = new ProjectService(store);
    const exec = vi.fn(async () => []);
    oldWorker = watchMiBoDevice(legacy, exec);
    const read = (args: unknown = {}) => host.deviceStatus(pc.deviceId, args);
    await expect(read()).rejects.toThrow("离线");
    await expect(host.deviceStatus(randomUUID(), {})).rejects.toThrow("配对");
    await expect.poll(() => host.device(legacy.deviceId)?.executionOnline).toBe(true);
    await expect(host.deviceStatus(legacy.deviceId, {})).rejects.toThrow("尚不支持");
    expect(exec).not.toHaveBeenCalled();
    await expect(host.request(legacy.deviceId, "projects", {})).resolves.toEqual([]);
    worker = miBoDevice(pc, store, projects, {} as import("./agent-service").AgentService);
    await expect.poll(worker.online).toBe(true);
    await expect(read()).rejects.toThrow("未获准");
    worker.changeDevice(true);
    await expect(read({ command: "anything" })).rejects.toThrow();
    const snapshot = await read();
    expect(snapshot.platform).toBe(process.platform);
    expect(snapshot.sampledAt).toBeLessThanOrEqual(Date.now());
    expect(snapshot.cpu.logicalCores).toBeGreaterThan(0);
    expect(snapshot.memory.totalBytes).toBeGreaterThan(0);
    expect(projects.list()).toEqual([]);
    const interrupted = expect(read()).rejects.toThrow("授权");
    await new Promise(resolve => setTimeout(resolve, 100));
    worker.changeDevice(false);
    worker.changeDevice(true);
    await interrupted;
    worker.close();
    await expect.poll(() => host.device(pc.deviceId)?.executionOnline).toBe(false);
    await expect(read()).rejects.toThrow("离线");
  } finally {
    worker?.close();
    oldWorker?.close();
    await host.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 10_000);
