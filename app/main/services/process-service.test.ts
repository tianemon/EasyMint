/**
 * run.json 读写的守卫测试。
 *
 * 为什么钉这一段：`.easymint/run.json` 是「运行面板」的唯一数据源，Mint 会直接写它。
 * 用户/旧版本可能在同一个文件里放自定义字段，保存时整份覆盖就会静默丢配置；
 * 而文件损坏时若抛错，运行面板会整块不可用。两件事都属于「出错了没人发现」。
 *
 * 只覆盖文件读写与字段合并，不起进程、不碰真实 home。
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ BrowserWindow: { getAllWindows: () => [] } }));
const mxc = vi.hoisted(() => ({ start: vi.fn() }));
vi.mock("./sandbox/windows-mxc", () => ({ startWindowsMxc: mxc.start }));
vi.mock("./permission/execution-context", async importOriginal => ({
  ...await importOriginal<typeof import("./permission/execution-context")>(),
  createExecutionContext: (cwd: string, mode: string, environment: NodeJS.ProcessEnv) => ({ workspaceRealPath: cwd, mode, environment }),
}));

import { detectRunnable, getStatus, saveRunJson, startProcess, stopProcess } from "./process-service";

let project: string;
let runJson: string;

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), "em-runjson-"));
  mkdirSync(join(project, ".easymint"), { recursive: true });
  runJson = join(project, ".easymint", "run.json");
});

afterEach(() => {
  vi.unstubAllGlobals();
  mxc.start.mockReset();
  rmSync(project, { recursive: true, force: true });
});

describe("Windows project execution", () => {
  function windowsCommand() {
    const win = Object.create(process);
    Object.defineProperty(win, "platform", { value: "win32" });
    vi.stubGlobal("process", win);
    const command = "node preview.cjs";
    writeFileSync(runJson, JSON.stringify({ commands: [{ run_command: command, url: "http://localhost:5173" }] }));
    return command;
  }

  it("starts an existing Windows script under MXC and uses its selected localhost port", async () => {
    const command = windowsCommand();
    const child = new EventEmitter();
    const kill = vi.fn(() => { child.emit("close", 0, null); return true; });
    mxc.start.mockResolvedValue(Object.assign(child, { kill }));
    await startProcess(project, command, 5174);
    expect(mxc.start).toHaveBeenCalledWith(expect.objectContaining({ mode: "standard" }),
      { shell: "cmd", command }, expect.objectContaining({ PORT: "5174" }), project, expect.any(String), expect.any(AbortSignal));
    expect(getStatus(command, project)).toMatchObject({ running: true, previewUrl: "http://localhost:5174/" });
    await stopProcess(command, project);
    expect(kill).toHaveBeenCalledOnce();
    expect(getStatus(command, project).running).toBe(false);
  });


  it("cancels during preparation and clears the starting state", async () => {
    const command = windowsCommand();
    const killed = vi.fn();
    mxc.start.mockImplementation((_context, _target, _env, _cwd, _id, signal: AbortSignal) => new Promise((_, reject) => {
      signal.addEventListener("abort", () => { killed(); reject(signal.reason); }, { once: true });
    }));
    const pending = startProcess(project, command);
    expect(getStatus(command, project)).toMatchObject({ starting: true, running: false });
    await stopProcess(command, project);
    await pending;
    expect(killed).toHaveBeenCalledOnce();
    expect(getStatus(command, project)).toMatchObject({ starting: false, running: false });
  });

  it("keeps concurrent projects with the same script independent", async () => {
    const command = windowsCommand();
    const other = join(project, "another");
    mkdirSync(join(other, ".easymint"), { recursive: true });
    writeFileSync(join(other, ".easymint", "run.json"), JSON.stringify({ commands: [{ run_command: command }] }));
    const [first, second] = [1, 2].map(pid => {
      const child = new EventEmitter();
      return Object.assign(child, { pid, kill: vi.fn(() => { child.emit("close", 0, null); return true; }) });
    });
    mxc.start.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    await Promise.all([startProcess(project, command), startProcess(other, command)]);
    try {
      expect(getStatus(command, project).pid).toBe(1);
      expect(getStatus(command, other).pid).toBe(2);
      await stopProcess(command, other);
      expect(second.kill).toHaveBeenCalledOnce();
      expect(first.kill).not.toHaveBeenCalled();
      expect(getStatus(command, project).running).toBe(true);
    } finally {
      await stopProcess(command, project);
    }
  });

  it("propagates an unavailable backend without marking the Windows command as running", async () => {
    const command = windowsCommand();
    mxc.start.mockRejectedValue(new Error("MXC unavailable"));
    await expect(startProcess(project, command)).rejects.toThrow("MXC unavailable");
    expect(getStatus(command, project).running).toBe(false);
  });
});

describe("saveRunJson", () => {
  it("保存时保留文件里已有的自定义字段与命令上的未知字段", () => {
    writeFileSync(runJson, JSON.stringify({
      schemaVersion: 3,
      note: "人工添加",
      commands: [{ run_command: "npm run dev", label: "旧名", customFlag: true }],
    }));

    saveRunJson(project, [
      { id: "npm run dev", platform: "vite", label: "开发服务", run_command: "npm run dev", cwd: "app" },
    ]);

    const saved = JSON.parse(readFileSync(runJson, "utf8"));
    // 文件级未知字段不能丢
    expect(saved.schemaVersion).toBe(3);
    expect(saved.note).toBe("人工添加");
    // 命令级未知字段按 run_command 匹配后保留，已知字段以入参为准
    expect(saved.commands).toHaveLength(1);
    expect(saved.commands[0].customFlag).toBe(true);
    expect(saved.commands[0].label).toBe("开发服务");
    expect(saved.commands[0].cwd).toBe("app");
  });

  it("没有旧文件时直接写出 commands，cwd 缺省补 '.'", () => {
    saveRunJson(project, [
      { id: "npm start", platform: "nodejs", label: "start", run_command: "npm start" },
    ]);

    const saved = JSON.parse(readFileSync(runJson, "utf8"));
    expect(Object.keys(saved)).toEqual(["commands"]);
    expect(saved.commands[0].cwd).toBe(".");
    expect(saved.commands[0].url).toBe("");
  });

  it("旧文件损坏时不抛错，按只有 commands 写出（保留现场留给下次保存）", () => {
    writeFileSync(runJson, "{ 这不是 json");
    expect(() => saveRunJson(project, [
      { id: "node index.js", platform: "nodejs", label: "index", run_command: "node index.js" },
    ])).not.toThrow();

    const saved = JSON.parse(readFileSync(runJson, "utf8"));
    expect(saved.commands).toHaveLength(1);
    expect(saved.commands[0].run_command).toBe("node index.js");
  });
});

describe("detectRunnable", () => {
  it("读回已保存的命令（id 取 run_command，与前端编辑契约一致）", () => {
    writeFileSync(runJson, JSON.stringify({
      commands: [{ run_command: "npm run dev", platform: "vite", label: "开发", url: "http://localhost:5173" }],
    }));

    const list = detectRunnable(project);
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe("npm run dev");
    expect(list[0].url).toBe("http://localhost:5173");
  });

  it("run.json 损坏时返回空列表而不是抛错（运行面板按无脚本展示）", () => {
    writeFileSync(runJson, "not a json at all");
    expect(detectRunnable(project)).toEqual([]);
  });

  it("缺少 run.json 时返回空列表", () => {
    expect(detectRunnable(project)).toEqual([]);
  });
});
