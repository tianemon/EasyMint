import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ExecutionContext } from "./permission/execution-context";
import { prepareWindowsProjectDependencies } from "./windows-project-dependencies";

const sandbox = vi.hoisted(() => ({ start: vi.fn() }));
vi.mock("./sandbox/windows-mxc", () => ({ startWindowsMxc: sandbox.start }));

let root: string;
let cwd: string;
let context: ExecutionContext;
const invocations = () => sandbox.start.mock.calls.map(([, target]) => target);
const prepare = (signal = new AbortController().signal) => prepareWindowsProjectDependencies(context, cwd, signal, () => {});
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "em-npm-run-"));
  cwd = path.join(root, "project");
  mkdirSync(cwd);
  vi.stubEnv("EASYMINT_HOME", path.join(root, "state"));
  context = { mode: "standard", workspaceRealPath: cwd, runtimeRoot: path.join(root, "runtime"),
    environment: {}, policyVersion: "2", windowsToolchainRoot: path.join(root, "tools") };
  writeFileSync(path.join(cwd, "package.json"), JSON.stringify({ dependencies: { "test-package": "1.0.0" } }));
  writeFileSync(path.join(cwd, "package-lock.json"), "{}");
});
afterEach(() => {
  vi.unstubAllEnvs();
  sandbox.start.mockReset();
  rmSync(root, { force: true, recursive: true });
});

it("runs only one sandboxed npm ci for simultaneous Run actions in one package", async () => {
  let complete!: (code: number) => void;
  sandbox.start.mockResolvedValue({ wait: () => new Promise(resolve => { complete = resolve; }) });
  const first = prepare();
  const second = prepare();
  await vi.waitFor(() => expect(complete).toBeTypeOf("function"));
  mkdirSync(path.join(cwd, "node_modules"));
  complete(0);
  await Promise.all([first, second]);
  expect(invocations()).toEqual([{ argv: [
    path.join(root, "tools", "node", "node.exe"),
    path.join(root, "tools", "node", "node_modules", "npm", "bin", "npm-cli.js"),
    "ci", "--no-audit", "--no-fund",
  ] }]);
  expect(sandbox.start.mock.calls[0]![0].mode).toBe("standard");
});

it("retries a cancelled install even if npm has created a partial node_modules", async () => {
  const controller = new AbortController();
  const waiting = vi.fn((signal: AbortSignal) => new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  }));
  sandbox.start.mockResolvedValueOnce({ wait: waiting }).mockResolvedValueOnce({ wait: async () => 0 });
  const attempt = prepare(controller.signal);
  const stop = expect(attempt).rejects.toMatchObject({ name: "AbortError" });
  await vi.waitFor(() => expect(waiting).toHaveBeenCalled());
  mkdirSync(path.join(cwd, "node_modules"));
  controller.abort();
  await stop;
  await prepare();
  await prepare();
  expect(sandbox.start).toHaveBeenCalledTimes(2);
});

it("keeps dependencies already installed by the user and skips non-npm projects", async () => {
  const modules = path.join(cwd, "node_modules");
  mkdirSync(modules);
  await prepare();
  rmSync(modules, { recursive: true });
  writeFileSync(path.join(cwd, "package.json"), JSON.stringify({ packageManager: "pnpm@10", dependencies: { x: "1" } }));
  await prepare();
  expect(sandbox.start).not.toHaveBeenCalled();
});
