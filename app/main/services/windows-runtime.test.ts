import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import source from "../../shared/windows-runtime.json";
import { WindowsRuntimeService, windowsRuntimeEnvironment } from "./windows-runtime";
vi.mock("electron", () => ({ app: { isPackaged: false } }));
let root: string;
let service: WindowsRuntimeService;
let sourceManifest: typeof source;
type RuntimeRunner = ConstructorParameters<typeof WindowsRuntimeService>[0]["run"];
let run: Mock<RuntimeRunner>;
let failBash: boolean;
let leavePostInstall: boolean;
let postInstallError: Error | undefined;
let log: Mock<(line: string) => void>;
let extracting: (() => Promise<void>) | undefined;
let download: Mock<(url: string, file: string, signal: AbortSignal) => Promise<void>>;
const digest = (bytes: string) => createHash("sha256").update(bytes).digest("hex");
beforeEach(() => {
  root = path.join(process.cwd(), "temp/tests", `windows-runtime-${randomUUID()}`);
  const resources = path.join(root, "resources"); fs.mkdirSync(resources, { recursive: true });
  sourceManifest = structuredClone(source);
  sourceManifest.archives.x64.sha256 = digest("verified archive");
  sourceManifest.extractor.archives.x64.sha256 = digest("verified extractor");
  fs.writeFileSync(path.join(resources, "7za.exe"), "verified extractor");
  download = vi.fn(async (_url, file) => { fs.writeFileSync(file, "verified archive"); });
  log = vi.fn<(line: string) => void>();
  failBash = false; leavePostInstall = false; postInstallError = undefined; extracting = undefined;
  run = vi.fn(async (file: string, args: string[], options: { cwd: string; signal?: AbortSignal }) => {
    if (args[0] === "x" || file.endsWith(".7z.exe")) {
      const stage = args.find(value => value.startsWith("-o"))!.slice(2);
      for (const rel of ["cmd/git.exe", "bin/bash.exe", "git-bash.exe", "usr/bin/sed.exe", "usr/bin/awk.exe", "usr/bin/find.exe", "post-install.bat"]) {
        fs.mkdirSync(path.dirname(path.join(stage, rel)), { recursive: true }); fs.writeFileSync(path.join(stage, rel), "fixture");
      }
      fs.mkdirSync(path.join(stage, "etc/post-install"), { recursive: true });
      if (extracting) await extracting();
      options.signal?.throwIfAborted();
      return "";
    }
    if (path.basename(file) === "git-bash.exe") {
      // 真实行为：post-install.bat 末行自删，cmd 之后读不到文件 → 退出码 1。这里能复现。
      if (!leavePostInstall) { fs.unlinkSync(path.join(options.cwd, "post-install.bat")); fs.rmSync(path.join(options.cwd, "etc/post-install"), { recursive: true }); }
      if (postInstallError) throw postInstallError;
      return "";
    }
    if (file.endsWith("git.exe")) return `git version ${sourceManifest.releaseTag.slice(1)}\n`;
    return failBash ? "not a valid runtime" : "git version fixture.windows.1\n__EM_RUNTIME_OK__";
  });
  service = new WindowsRuntimeService({ arch: "x64", dataRoot: path.join(root, "owned"), resources, manifest: sourceManifest, run, log, download });
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const oldRuntime = () => { const paths = service.paths(); fs.mkdirSync(paths.root, { recursive: true }); fs.writeFileSync(path.join(paths.root, "old-copy"), "preserve"); return paths; };
const assertNoStage = () => expect(fs.readdirSync(path.join(root, "owned/git")).some(name => name.includes(".staging-"))).toBe(false);

describe("bundled Windows runtime lifecycle", () => {
  it("publishes the same verified tree after a transient Windows rename error", async () => {
    const rename = fs.promises.rename.bind(fs.promises);
    let blocked = false;
    const spy = vi.spyOn(fs.promises, "rename").mockImplementation(async (from, to) => {
      if (!blocked && String(from).includes(".staging-") && to === service.paths().root) {
        blocked = true;
        throw Object.assign(new Error("directory is still open"), { code: "EPERM" });
      }
      await rename(from, to);
    });
    try {
      await expect(service.ensure()).resolves.toEqual(service.paths());
      expect(blocked).toBe(true);
      expect(run.mock.calls.filter(([, args]) => args[0] === "x")).toHaveLength(1);
      assertNoStage();
    } finally { spy.mockRestore(); }
  });
  it("prepares, runs official initialization, verifies actual execution and reuses a ready version", async () => {
    expect((await service.probe()).status).toBe("missing");
    expect(download).not.toHaveBeenCalled();
    const paths = await service.ensure();
    expect((await service.probe()).status).toBe("ready");
    expect(fs.existsSync(paths.git)).toBe(true);
    expect(run.mock.calls[0]![0]).toBe(path.join(root, "resources/7za.exe"));
    expect(run.mock.calls[0]![1]).toContain("-bd");
    expect(run.mock.calls.some(call => call[0].endsWith(".7z.exe"))).toBe(false);
    expect(run.mock.calls.some(call => call[1].includes("--command=post-install.bat"))).toBe(true);
    const count = run.mock.calls.length;
    await service.ensure(); expect(run).toHaveBeenCalledTimes(count);
    expect(download).toHaveBeenCalledExactlyOnceWith(sourceManifest.archives.x64.url, expect.any(String), expect.any(AbortSignal));
    assertNoStage();
  });
  it("rejects an altered download before launching anything and preserves the prior copy", async () => {
    const old = oldRuntime();
    download.mockImplementationOnce(async (_url, file) => { fs.writeFileSync(file, "tampered"); });
    await expect(service.ensure()).rejects.toThrow(/checksum/);
    expect(run).not.toHaveBeenCalled();
    expect(fs.readFileSync(path.join(old.root, "old-copy"), "utf8")).toBe("preserve");
  });
  it("rejects an altered extractor before running either executable", async () => {
    fs.writeFileSync(path.join(root, "resources/7za.exe"), "tampered-extractor");
    await expect(service.ensure()).rejects.toThrow(/checksum/);
    expect(run).not.toHaveBeenCalled();
  });
  it("does not accept a runnable but unexpected Git version", async () => {
    const original = run.getMockImplementation()!;
    run.mockImplementation((file, args, options) => file.endsWith("git.exe") ? Promise.resolve("git version 0.1.windows.1\n") : original(file, args, options));
    await expect(service.ensure()).rejects.toThrow("Git runtime verification failed"); assertNoStage();
  });
  it("does not publish an unverified replacement and cleans its own stage", async () => {
    const old = oldRuntime(); failBash = true;
    await expect(service.ensure()).rejects.toThrow("Bash runtime verification failed");
    expect(fs.readFileSync(path.join(old.root, "old-copy"), "utf8")).toBe("preserve");
    expect(fs.existsSync(path.join(old.root, ".em-ready.json"))).toBe(false); assertNoStage();
  });
  it("rejects incomplete post-install instead of treating extracted files as ready", async () => {
    oldRuntime(); leavePostInstall = true;
    await expect(service.ensure()).rejects.toThrow("initialization did not finish"); assertNoStage();
  });
  it("accepts a non-zero post-install exit once the script and its marker are gone", async () => {
    // 真实现场（2026-11-15）：`post-install.bat` 末行自删，cmd 随后报「找不到批处理文件。」并返回 1。
    // 旧实现只看退出码，于是把已经装好的运行环境判成失败，用户永远装不上、面板永远显示未安装。
    postInstallError = new Error("git-bash.exe exited 1: The batch file cannot be found.");
    const paths = await service.ensure();
    expect(fs.existsSync(paths.git)).toBe(true);
    expect((await service.probe()).status).toBe("ready");
    expect(log.mock.calls.some(call => String(call[0]).includes("post-install"))).toBe(true);
    assertNoStage();
  });
  it("still fails when post-install exits non-zero and leaves its markers behind", async () => {
    oldRuntime(); leavePostInstall = true;
    postInstallError = new Error("git-bash.exe exited 1");
    await expect(service.ensure()).rejects.toThrow(/exited 1/); assertNoStage();
  });
  it("reports an interrupted preparation instead of a plain missing runtime", async () => {
    const paths = service.paths();
    fs.mkdirSync(`${paths.root}.staging-dead`, { recursive: true });
    const report = await service.probe();
    expect(report.status).toBe("broken");
    expect(report.detail).toContain("中断");
  });
  it("sweeps leftovers from an interrupted preparation before preparing again", async () => {
    const stale = `${service.paths().root}.staging-dead`;
    fs.mkdirSync(stale, { recursive: true }); fs.writeFileSync(path.join(stale, "half-extracted"), "partial");
    await service.ensure();
    expect(fs.existsSync(stale)).toBe(false);
    expect((await service.probe()).status).toBe("ready");
  });
  it("repairs missing executables from the pinned bundle after recheck", async () => {
    const paths = await service.ensure(); fs.unlinkSync(paths.bash); service.reset();
    expect((await service.probe()).status).toBe("broken");
    await service.ensure(); expect(fs.existsSync(paths.bash)).toBe(true); assertNoStage();
  });
  it("treats a partially moved runtime as not ready even while the cache says ready", async () => {
    // 用户把运行时目录搬走一半（或杀软隔离了其中的文件）时，git.exe/bash.exe 可能都还在：
    // 旧实现据此认为"就绪"，于是每条命令都去 spawn 一个残残缺的 Bash，工具调用直接卡住。
    const paths = await service.ensure();
    fs.unlinkSync(path.join(paths.root, "usr/bin/sed.exe"));
    expect(service.prepared()).toBeUndefined();
    await service.ensure();
    expect(fs.existsSync(path.join(paths.root, "usr/bin/sed.exe"))).toBe(true);
    expect((await service.probe()).status).toBe("ready");
  });
  it("drops readiness when the marker disappears", async () => {
    const paths = await service.ensure();
    fs.unlinkSync(path.join(paths.root, ".em-ready.json"));
    expect(service.prepared()).toBeUndefined();
  });
  it("join never starts a preparation and only attaches to an in-flight one", async () => {
    // 命令链路专用：缺运行时立刻返回 undefined（调用方据此报"请到设置修复"），
    // 绝不在一条普通消息背后拉起 400MB 解压——那是"发消息即未响应"的成因。
    expect(await service.join({}, 0)).toBeUndefined();
    expect(run).not.toHaveBeenCalled();

    let release!: () => void;
    extracting = () => new Promise<void>(resolve => { release = resolve; });
    const running = service.ensure();                       // 显式入口（启动/设置页）才会启动
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    const joined = service.join();                           // 正在装 → 搭车等待
    expect(joined).toBeDefined();
    release();
    await expect(joined!).resolves.toEqual(service.paths());
    await running;
  });
  it("shares a read-only check of an existing installation on the first commands after restart", async () => {
    await service.ensure();
    run.mockClear();
    const restarted = new WindowsRuntimeService({
      arch: "x64", dataRoot: path.join(root, "owned"), resources: path.join(root, "resources"), manifest: sourceManifest, run, log,
    });
    const [first, second] = await Promise.all([restarted.join(), restarted.join()]);
    expect(first).toEqual(service.paths());
    expect(second).toEqual(first);
    expect(run.mock.calls.map(([file]) => path.basename(file))).toEqual(["git.exe", "bash.exe"]);
  });
  it("lets a Bash call time out while the installer continues and can serve a retry", async () => {
    let release!: () => void;
    extracting = () => new Promise<void>(resolve => { release = resolve; });
    const installation = service.ensure();
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    const report = vi.fn();
    try {
      await expect(service.join({ onProgress: report }, 25)).rejects.toThrow("Git Bash 仍在后台准备");
      expect(report).toHaveBeenCalledWith("正在等待 Git Bash 就绪…");
      expect(service.prepared()).toBeUndefined();
    } finally {
      release();
      await installation;
    }
    await expect(service.join()).resolves.toEqual(service.paths());
    expect(run.mock.calls.filter(([, args]) => args[0] === "x")).toHaveLength(1);
  });
  it("cancels a Bash waiter without interrupting the shared installer", async () => {
    let release!: () => void;
    extracting = () => new Promise<void>(resolve => { release = resolve; });
    const installation = service.ensure();
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    const controller = new AbortController();
    const command = service.join({ signal: controller.signal });
    controller.abort();
    try {
      await expect(command).rejects.toMatchObject({ name: "AbortError" });
    } finally {
      release();
      await installation;
    }
    await expect(service.join()).resolves.toEqual(service.paths());
  });
  it("allows the installer owner to cancel even while Bash is waiting", async () => {
    let release!: () => void;
    extracting = () => new Promise<void>(resolve => { release = resolve; });
    const controller = new AbortController();
    const installation = service.ensure({ signal: controller.signal });
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    const command = service.join();
    const commandEnds = expect(command).rejects.toThrow("Git Bash 准备已取消");
    controller.abort();
    try {
      await expect(installation).rejects.toMatchObject({ name: "AbortError" });
      const extraction = run.mock.calls.find(([, args]) => args[0] === "x");
      expect(extraction?.[2].signal?.aborted).toBe(true);
    } finally {
      release();
      await commandEnds;
    }
    expect(service.prepared()).toBeUndefined();
  });
  it("coalesces callers and lets one cancel without aborting another's preparation", async () => {
    let release!: () => void;
    extracting = () => new Promise<void>(resolve => { release = resolve; });
    const controller = new AbortController();
    const first = service.ensure({ signal: controller.signal }).catch(error => error);
    const second = service.ensure();
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    controller.abort(); expect((await first).name).toBe("AbortError");
    release(); expect((await second).git).toBe(service.paths().git);
    expect(run.mock.calls.filter(call => call[0].endsWith(".7z.exe") || call[1][0] === "x")).toHaveLength(1);
  });
  it("all callers cancelling prevents a partial stage from becoming the current runtime", async () => {
    oldRuntime(); let release!: () => void;
    extracting = () => new Promise<void>(resolve => { release = resolve; });
    const controller = new AbortController();
    const result = service.ensure({ signal: controller.signal }).catch(error => error);
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    controller.abort(); expect((await result).name).toBe("AbortError");
    release(); await vi.waitFor(() => assertNoStage());
    expect(fs.readFileSync(path.join(service.paths().root, "old-copy"), "utf8")).toBe("preserve");
  });
  it("serializes preparation across instances sharing a runtime directory", async () => {
    const other = new WindowsRuntimeService({ arch: "x64", dataRoot: path.join(root, "owned"), resources: path.join(root, "resources"), manifest: sourceManifest, run, log, download });
    const [first, second] = await Promise.all([service.ensure(), other.ensure()]);
    expect(first).toEqual(second);
    expect(run.mock.calls.filter(call => call[0].endsWith(".7z.exe") || call[1][0] === "x")).toHaveLength(1);
  });
  it("an immediate retry waits for cancelled cleanup and starts a fresh preparation", async () => {
    let release!: () => void, calls = 0;
    extracting = async () => { if (++calls === 1) await new Promise<void>(resolve => { release = resolve; }); };
    const controller = new AbortController();
    const first = service.ensure({ signal: controller.signal }).catch(error => error);
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    controller.abort(); expect((await first).name).toBe("AbortError");
    const second = service.ensure(); release();
    expect((await second).git).toBe(service.paths().git); expect(calls).toBe(2);
  });
  it("rejects an unsupported target architecture before preparing files", async () => {
    const invalid = new WindowsRuntimeService({ arch: "ia32", dataRoot: root, resources: root, manifest: sourceManifest, run, log });
    await expect(invalid.ensure()).rejects.toThrow("Unsupported"); expect(run).not.toHaveBeenCalled();
  });
  it("only adjusts child PATH and preserves Windows case-insensitive environment semantics", () => {
    const original = { Path: "C:\\original", KEEP: "yes", GIT_EXEC_PATH: "C:\\other\\git\\libexec\\git-core" };
    const env = windowsRuntimeEnvironment(original, service.paths());
    expect(original).toEqual({ Path: "C:\\original", KEEP: "yes", GIT_EXEC_PATH: "C:\\other\\git\\libexec\\git-core" });
    expect(env.Path).toBeUndefined(); expect(env.PATH).toContain("C:\\original");
    expect(env.PATH!.startsWith(path.join(service.paths().root, "cmd") + ";")).toBe(true);
    expect(env.KEEP).toBe("yes");
    // 用户设的 GIT_EXEC_PATH 指向另一份 Git：留着会让自带 git 去调系统的辅助程序，必须剔除
    expect(env.GIT_EXEC_PATH).toBeUndefined();
  });
});
