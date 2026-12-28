import { afterEach, expect, it, vi } from "vitest";
import { setImmediate } from "node:timers/promises";
import { MachineEnvironment } from "./machine-environment";
import { MACHINE_CACHE_MS, readDevelopLog } from "./memory-source";

vi.mock("electron", () => ({ app: { isPackaged: false }, BrowserWindow: { getAllWindows: () => [] } }));
const active: MachineEnvironment[] = [];
afterEach(() => active.splice(0).forEach((environment) => environment.reset()));

it("does not wait for a slow package manager and shares one refresh per environment", async () => {
  let key = "first";
  let finish!: (value: string) => void;
  const slow = new Promise<string>((resolve) => {
    finish = resolve;
  });
  const run = vi.fn((command: string) => (command === "pnpm -v" ? slow : null));
  const environment = new MachineEnvironment(
    () => ({ platform: "darwin", arch: "arm64", run }),
    () => key,
  );
  active.push(environment);
  const initial = environment.read(1);
  expect(initial.section).toBe(initial.basic);
  expect(initial.section).not.toContain("pnpm");
  expect(environment.read(2).pending).toBe(initial.pending);
  await setImmediate();
  expect(run.mock.calls.filter(([name]) => name === "pnpm -v")).toHaveLength(1);
  finish("12.3.4");
  await initial.pending;
  expect(environment.read(3).section).toContain("pnpm 12.3.4");
  expect(environment.read(MACHINE_CACHE_MS).pending).toBeUndefined();
  const refresh = environment.read(MACHINE_CACHE_MS + 1);
  expect(refresh.section).toBe(initial.basic);
  expect(refresh.pending).toBeDefined();
  await refresh.pending;
  key = "different-path";
  expect(environment.read(MACHINE_CACHE_MS + 2).section).toBe(initial.basic);
});

it("cancels outstanding probes and doesn't let an obsolete result overwrite a replacement", async () => {
  const signals: AbortSignal[] = [];
  let resume!: () => void;
  const slow = new Promise<string>((resolve) => {
    resume = () => resolve("1.0.0");
  });
  const environment = new MachineEnvironment((signal) => {
    signals.push(signal);
    return {
      platform: "darwin",
      arch: "arm64",
      run: (command) => (command !== "node -v" ? null : signals.length === 1 ? slow : "2.0.0"),
    };
  });
  active.push(environment);
  const first = environment.read();
  await setImmediate();
  environment.reset();
  expect(signals[0].aborted).toBe(true);
  await environment.read().pending;
  resume();
  expect(await first.pending).toBeUndefined();
  expect(environment.read().section).toContain("node 2.0.0");
});

it("reads a selected project log once, including an empty file", async () => {
  const readFile = vi.fn(async (file: string) => (file.endsWith("/private_docs/开发记录.md") ? "" : null));
  expect(await readDevelopLog("/project", { readFile })).toBe("");
  expect(readFile).toHaveBeenCalledTimes(2);
});

it("retains the initial reference while a project survey is in flight and recovers either verified version", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "em-environment-reference-"));
  vi.stubEnv("EASYMINT_HOME", home);
  const projectPath = path.join(home, "workspace");
  fs.mkdirSync(projectPath);
  const { Store } = await import("../store");
  const { MemoryService } = await import("./service");
  const { hashText } = await import("./codec");
  const evidence = await import("./project-evidence");
  let finish!: (value: Awaited<ReturnType<typeof evidence.collectEvidence>>) => void;
  const gate = new Promise<Awaited<ReturnType<typeof evidence.collectEvidence>>>((r) => {
    finish = r;
  });
  const collect = vi.spyOn(evidence, "collectEvidence").mockReturnValue(gate);
  const environment = new MachineEnvironment(() => ({ platform: "linux", arch: "x64", run: () => null }));
  const memory = new MemoryService(new Store(home), {
    environment,
    owner: "desktop",
    busy: () => false,
    getBackend: async () => {
      throw Error("not used");
    },
  });
  const ctx = { sessionId: "exercise", projectPath, entries: [] };
  try {
    await environment.read().pending;
    memory.prepareWorkspace(ctx.sessionId, projectPath);
    const cold = await memory.reference(ctx, "");
    expect(cold).toContain("## 本机");
    expect(cold).not.toContain("仓库现状");
    finish({ signal: "sample", hasContent: true, files: { count: 31, topDirs: [], latestMtime: 0 } });
    await setImmediate();
    const warm = await memory.reference(ctx, "");
    expect(warm).toContain("31 个");
    expect(collect).toHaveBeenCalledOnce();
    expect(await memory.reference(ctx, "", hashText(cold!))).toBe(cold);
    expect(await memory.reference(ctx, "", hashText(warm!))).toBe(warm);
    expect(await memory.reference(ctx, "", "wrong-revision")).toBeUndefined();
    fs.writeFileSync(
      path.join(projectPath, "开发记录.md"),
      "# 项目\n\n## 当前进度快照\n\n**2026-11-15 新版逻辑**：本轮必须保留的开发记录。\n",
    );
    expect(await memory.reference(ctx, "")).toContain("本轮必须保留的开发记录");
    expect(await memory.reference(ctx, "", hashText(cold!))).toBeUndefined();
    await memory.configure({ enabled: false });
    expect(await memory.reference(ctx, "")).toBeUndefined();
  } finally {
    collect.mockRestore();
    await memory.close();
    vi.unstubAllEnvs();
    fs.rmSync(home, { force: true, recursive: true });
  }
});
