/**
 * project-service 单测 —— 打开项目弹窗的「最近打开」排序。
 *
 * 隔离方式：Store 传入临时目录作 baseDir（projects.json / em-settings.json 都落在那里），
 * 不碰用户真实的 ~/.easymint。electron 只用到 shell（delete 路径），本文件用不到但需存在。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import {EventEmitter} from "node:events";
import type {BrowserWindow} from "electron";
import {shell} from "electron";
import {watchProjectWindow} from "./window-manager";
import os from "node:os";
import path from "node:path";

vi.mock("electron", () => ({ app:{isPackaged:false}, BrowserWindow:{},shell: { trashItem: vi.fn() } }));

import { Store } from "./store";
import { ProjectService } from "./project-service";

let tmpDir: string;
let store: Store;
let svc: ProjectService;

function rec(id: string, lastOpenedAt?: string): Record<string, unknown> {
  return {
    id,
    name: id,
    path: path.join(tmpDir, id),
    createdAt: "2026-01-01T00:00:00.000Z",
    ...(lastOpenedAt === undefined ? {} : { lastOpenedAt }),
    status: "setup",
    description: "",
  };
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "em-project-svc-"));
  store = new Store(tmpDir);
  svc = new ProjectService(store, tmpDir);
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
  vi.useRealTimers();
});

describe("ProjectService.list — 最近打开排序", () => {
  it("按 lastOpenedAt 降序返回（最近的在前），与 json 中的存储顺序无关", () => {
    store.saveProjects([
      rec("old", "2026-01-01T00:00:00.000Z"),
      rec("newest", "2026-03-01T00:00:00.000Z"),
      rec("mid", "2026-02-01T00:00:00.000Z"),
    ] as never);

    expect(svc.list().map((p) => p.id)).toEqual(["newest", "mid", "old"]);
  });

  it("lastOpenedAt 缺失或非法时排到最后，且不产生 NaN 乱序", () => {
    store.saveProjects([
      rec("noField"),
      rec("bad", "不是时间"),
      rec("ok", "2026-02-01T00:00:00.000Z"),
    ] as never);

    const ids = svc.list().map((p) => p.id);
    expect(ids[0]).toBe("ok");
    expect(ids.slice(1).sort()).toEqual(["bad", "noField"]);
  });

  it("lastOpenedAt 相同时保持 json 原有顺序（稳定排序，不来回抖）", () => {
    store.saveProjects([
      rec("a", "2026-02-01T00:00:00.000Z"),
      rec("b", "2026-02-01T00:00:00.000Z"),
      rec("c", "2026-02-01T00:00:00.000Z"),
    ] as never);

    expect(svc.list().map((p) => p.id)).toEqual(["a", "b", "c"]);
  });
});

describe("会话目录就绪性 —— 同步入口的兜底与搬迁（回归防护）", () => {
  /**
   * 本组有两个用例会真实导入 SDK（拿它算目录做真值/预热），冷导入实测约 10.5 秒
   * （几乎全是文件 IO），全量套件并行抢 IO 时会明显更久 —— 故给足超时，别按小文件估。
   */
  const SDK_IMPORT_TIMEOUT_MS = 120_000;
  let agentDir: string;
  let prevAgentDir: string | undefined;

  beforeEach(() => {
    // 隔离 agent 目录：会话目录由 PI_CODING_AGENT_DIR 决定，不能碰用户真实 ~/.easymint/agent
    agentDir = path.join(tmpDir, "agent");
    prevAgentDir = process.env.PI_CODING_AGENT_DIR;
    process.env.PI_CODING_AGENT_DIR = agentDir;
  });

  afterEach(async () => {
    // 兜底等待：本组有「未就绪」用例会调 update() → 搬迁被 deferSessionDirRename 挂到预热完成之后
    // （fire-and-forget 的 async IIFE）。若不等它，补偿会在下面 env 还原**之后**才跑 → 用真实
    // agentDir 算路径 → 往用户真实的 ~/.easymint/agent/sessions 里 mkdir 空壳
    // （实测：每跑一次套件多 1~2 个 `--var-folders-...-T-em-project-svc-*--` 目录）。
    // 等待本身也让「延后补偿确实补做」这件事在本组内被真正跑到。
    try {
      const { primeSessionManagerClass } = await import("./pi-session-dir");
      await primeSessionManagerClass();
      for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 0));
    } catch { /* 等待失败不掩盖用例结论 */ }
    if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
  }, SDK_IMPORT_TIMEOUT_MS);

  it("keeps reused paths from a v1.11.1 rename receipt without listing the old project twice", async () => {
    const { canCleanRenamedDirectory } = await import("./project-rename");
    const task = {
      oldDir: path.join(tmpDir, "old"),
      oldSessionDir: path.join(tmpDir, "projects", "old"),
      oldPiSessionDir: path.join(tmpDir, "agent", "sessions", "--old--"),
      timestamp: Date.now(),
    };
    const current = rec("renamed");
    fs.mkdirSync(String(current.path));
    store.saveProjects([current] as never);
    for (const dir of [task.oldDir, task.oldSessionDir, task.oldPiSessionDir]) {
      fs.mkdirSync(dir, { recursive: true });
      expect(canCleanRenamedDirectory(task, dir)).toBe(false);
    }
    expect(svc.list().map(project => project.id)).toEqual(["renamed"]);
  });

  it("publishes renamed project, history, skill choices and workspaces together", async () => {
    const { ensureSessionManagerClass, getPiSessionDir } = await import("./pi-session-dir");
    const { ProjectWorkspaces } = await import("./project-workspaces");
    const { canCleanRenamedDirectory } = await import("./project-rename");
    const { bindProjectDirectory } = await import("./project-directory");
    await ensureSessionManagerClass();
    const home = path.join(tmpDir,"profile");
    const profile = new Store(home);
    const service = new ProjectService(profile,tmpDir);
    const old = fs.realpathSync.native(fs.mkdtempSync(path.join(tmpDir,"desktop-")));
    const mobile = fs.realpathSync.native(fs.mkdtempSync(path.join(tmpDir,"mobile-")));
    const project = service.import_(old);
    const workspaces = new ProjectWorkspaces(home, () => profile.getProjects());
    workspaces.change(project, bindProjectDirectory(old), { add:[mobile] });
    const grant = workspaces.list(project)[0]!;
    const settings = path.join(home,"em-settings.json");
    const key = (root:string) => "imported:"+path.join(root,".codex","skills","sample");
    fs.writeFileSync(settings,JSON.stringify({keep:1,skills:{choices:{[key(old)]:true,[key(mobile)]:false}}}));
    fs.writeFileSync(path.join(getPiSessionDir(old),"old.jsonl"),"kept");
    const renamed = path.join(path.dirname(old),"renamed");
    const history = getPiSessionDir(renamed);
    fs.writeFileSync(path.join(history,"other.jsonl"),"original");
    expect((await service.rename(old,"renamed")).ok).toBe(false);
    expect(fs.readFileSync(path.join(history,"other.jsonl"),"utf8")).toBe("original");
    expect(fs.existsSync(path.join(home,".cleanup-pending.json"))).toBe(false);
    expect(workspaces.paths(old)).toEqual([mobile]);
    fs.unlinkSync(path.join(history,"other.jsonl"));
    expect(await service.rename(old,"renamed")).toEqual({ok:true});
    expect(workspaces.list(service.get(project.id)!)).toEqual([grant]);
    expect(workspaces.paths(old)).toEqual([]);
    expect(fs.readFileSync(path.join(history,"old.jsonl"),"utf8")).toBe("kept");
    expect(JSON.parse(fs.readFileSync(settings,"utf8"))).toEqual({keep:1,skills:{choices:{[key(renamed)]:true,[key(mobile)]:false}}});
    const [task] = JSON.parse(fs.readFileSync(path.join(home,".cleanup-pending.json"),"utf8"));
    expect(canCleanRenamedDirectory(task,old)).toBe(true);
    fs.renameSync(old,old+"-moved");
    fs.mkdirSync(old);
    expect(canCleanRenamedDirectory(task,old)).toBe(false);
  }, SDK_IMPORT_TIMEOUT_MS);

  it("改项目路径：会话目录整体搬到新编码目录（此前被「算路径即 mkdir」挡住，整段静默跳过）", async () => {
    // 回归点：getPiSessionDir(newCwd) 会把新目录建出来 → 调用方自己写的
    // `!fs.existsSync(新目录)` 恒为假 → 搬迁被跳过且不报错（历史会话在新路径下不可见）。
    // 现在搬迁统一走 moveSessionDir，内部按「空壳」判定处置。
    const { getPiSessionDir, primeSessionManagerClass } = await import("./pi-session-dir");
    await primeSessionManagerClass(); // 已就绪状态：走同步搬迁路径

    const oldCwd = path.join(tmpDir, "old-cwd");
    const newCwd = path.join(tmpDir, "new-cwd");
    const oldDir = getPiSessionDir(oldCwd);
    fs.mkdirSync(oldDir, { recursive: true });
    fs.writeFileSync(path.join(oldDir, "s.jsonl"), "{}\n");
    store.saveProjects([{ ...rec("p-move"), path: oldCwd }] as never);

    svc.update("p-move", { path: newCwd });

    expect(fs.existsSync(path.join(getPiSessionDir(newCwd), "s.jsonl"))).toBe(true);
    expect(fs.existsSync(oldDir)).toBe(false);
    expect(store.getProjects().find((p) => p.id === "p-move")!.path).toBe(newCwd);
  }, SDK_IMPORT_TIMEOUT_MS);

  it("重新定位外部移动的项目，重开后仍可按原 ID 读取主会话与子会话", async () => {
    const oldPath = path.join(tmpDir, "初始 项目");
    const newPath = path.join(tmpDir, "移动后 的项目");
    fs.mkdirSync(oldPath);
    fs.writeFileSync(path.join(oldPath, "AGENTS.md"), "项目自己的规则\n");
    const { ensureSessionManagerClass, getPiSessionDir } = await import("./pi-session-dir");
    const SM = await ensureSessionManagerClass();
    const session = SM.create(oldPath);
    const sessionId = session.getSessionId();
    session.appendMessage({ role: "user", content: "移动前的消息", timestamp: Date.now() });
    const oldHistory = getPiSessionDir(oldPath);
    const child = SM.create(oldPath, path.join(oldHistory, sessionId, "subagents"));
    child.appendMessage({ role: "user", content: "子任务来源", timestamp: Date.now() });
    store.saveProjects([{ ...rec("original"), path: oldPath }] as never);
    fs.renameSync(oldPath, newPath);

    expect(svc.list()[0]).toMatchObject({ id: "original", exists: false });
    const guard = vi.fn();
    const canonical = fs.realpathSync(newPath);
    await expect(svc.relocate("original", oldPath, newPath, guard)).resolves.toMatchObject({ id: "original", name: "original", path: canonical, exists: true });
    expect(guard).toHaveBeenNthCalledWith(2, oldPath, canonical);
    const saved = new ProjectService(new Store(tmpDir)).get("original");
    expect(saved?.path).toBe(canonical);
    const newHistory = getPiSessionDir(canonical);
    const [history] = await SM.list(canonical, newHistory);
    expect(history?.id).toBe(sessionId);
    const resumed = SM.open(history!.path, newHistory, canonical);
    expect(resumed.getCwd()).toBe(canonical);
    expect(resumed.getEntries().some(entry => entry.type === "message")).toBe(true);
    const movedChild = path.join(newHistory, sessionId, "subagents", path.basename(child.getSessionFile()!));
    expect(SM.open(movedChild).getSessionId()).toBe(child.getSessionId());
    expect(fs.existsSync(oldHistory)).toBe(false);
    expect(fs.readFileSync(path.join(newPath, "AGENTS.md"), "utf8")).toBe("项目自己的规则\n");
  }, SDK_IMPORT_TIMEOUT_MS);

  it("登记失败时回退会话安装，重试可成功", async () => {
    const oldPath = path.join(tmpDir, "old");
    const newPath = fs.realpathSync(tmpDir);
    const { ensureSessionManagerClass, getPiSessionDir } = await import("./pi-session-dir");
    await ensureSessionManagerClass();
    const oldHistory = getPiSessionDir(oldPath);
    const newHistory = getPiSessionDir(newPath);
    fs.writeFileSync(path.join(oldHistory, "original.jsonl"), "original\n");
    store.saveProjects([{ ...rec("original"), path: oldPath }] as never);
    const save = vi.spyOn(store, "updateProject").mockImplementationOnce(() => { throw new Error("write failed"); });

    await expect(svc.relocate("original", oldPath, newPath, () => {})).rejects.toThrow("write failed");
    expect(store.getProjects()[0]?.path).toBe(oldPath);
    expect(fs.readdirSync(newHistory)).toEqual([]);
    expect(fs.readFileSync(path.join(oldHistory, "original.jsonl"), "utf8")).toBe("original\n");

    save.mockRestore();
    await svc.relocate("original", oldPath, newPath, () => {});
    expect(fs.readdirSync(newHistory)).toEqual(["original.jsonl"]);
  }, SDK_IMPORT_TIMEOUT_MS);

  it("保留已登记目录与既有会话目录，拒绝两次选择覆盖先完成的定位", async () => {
    const oldPath = path.join(tmpDir, "old");
    const newPath = fs.realpathSync(fs.mkdtempSync(path.join(tmpDir, "target-")));
    const otherPath = fs.realpathSync(fs.mkdtempSync(path.join(tmpDir, "other-")));
    const { ensureSessionManagerClass, getPiSessionDir } = await import("./pi-session-dir");
    await ensureSessionManagerClass();
    store.saveProjects([{ ...rec("original"), path: oldPath }, { ...rec("other"), path: otherPath }] as never);
    const history = path.join(getPiSessionDir(newPath), "existing.jsonl");
    fs.writeFileSync(history, "existing\n");
    const guard = vi.fn();

    await expect(svc.relocate("original", oldPath, otherPath, guard)).rejects.toThrow();
    await expect(svc.relocate("original", oldPath, newPath, guard)).rejects.toThrow();
    expect(fs.readFileSync(history, "utf8")).toBe("existing\n");
    expect(store.getProjects()[0]?.path).toBe(oldPath);
    fs.unlinkSync(history);

    const results = await Promise.allSettled([
      svc.relocate("original", oldPath, newPath, guard),
      svc.relocate("original", oldPath, newPath, guard),
    ]);
    expect(results.map(result => result.status)).toEqual(["fulfilled", "rejected"]);
    expect(store.getProjects().map(project => project.path)).toEqual([newPath, otherPath]);
  }, SDK_IMPORT_TIMEOUT_MS);

  it("删除项目：会话目录未就绪（SDK 预热中）时跳过会话侧处理，项目记录照删、不抛错", async () => {
    // 改动前 getPiSessionDir 在未预热时抛「未就绪」→ 整个删除动作连带失败
    vi.resetModules(); // 取一份未预热的新模块实例（模块级缓存是单例）
    const { ProjectService: FreshSvc } = await import("./project-service");
    const fresh = new FreshSvc(store, tmpDir);
    store.saveProjects([{ ...rec("p-del"), path: path.join(tmpDir, "p-del") }] as never);

    await expect(fresh.delete("p-del")).resolves.toBeUndefined();
    expect(store.getProjects().some((p) => p.id === "p-del")).toBe(false);
  });

  it("改项目路径：未就绪时记录照改、不抛错（搬迁挂到预热完成后补做）", async () => {
    vi.resetModules();
    const { ProjectService: FreshSvc } = await import("./project-service");
    const fresh = new FreshSvc(store, tmpDir);
    const oldCwd = path.join(tmpDir, "old-cwd2");
    const newCwd = path.join(tmpDir, "new-cwd2");
    store.saveProjects([{ ...rec("p-move2"), path: oldCwd }] as never);

    expect(() => fresh.update("p-move2", { path: newCwd })).not.toThrow();
    expect(store.getProjects().find((p) => p.id === "p-move2")!.path).toBe(newCwd);
  });

  it("改项目路径：未就绪时挂起的搬迁，在预热完成后确实补做（否则历史会话永久不可见）", async () => {
    vi.resetModules();
    const oldCwd = path.join(tmpDir, "old-cwd3");
    const newCwd = path.join(tmpDir, "new-cwd3");
    // 直接走 SDK 写入旧会话，此时 EM 的 pi-session-dir 尚未预热。
    const { SessionManager } = await import("@earendil-works/pi-coding-agent");
    const session = SessionManager.create(oldCwd);
    const oldDir = session.getSessionDir();
    session.appendMessage({ role: "user", content: "恢复旧对话", timestamp: Date.now() });
    const name = path.basename(session.getSessionFile()!);

    const { ProjectService: FreshSvc } = await import("./project-service");
    store.saveProjects([{ ...rec("p-move3"), path: oldCwd }] as never);
    new FreshSvc(store, tmpDir).update("p-move3", { path: newCwd });

    // 等预热（tryGet 已踢过一次后台预热）完成，再让延后补偿的 .then 跑完
    const dirMod = await import("./pi-session-dir");
    await dirMod.primeSessionManagerClass();
    await new Promise((r) => setTimeout(r, 0));

    expect(fs.existsSync(path.join(dirMod.getPiSessionDir(newCwd), name))).toBe(true);
    expect(fs.existsSync(oldDir)).toBe(false);
  }, SDK_IMPORT_TIMEOUT_MS);
});

describe("Store.setLastProjectId — 打开项目时刷新 lastOpenedAt", () => {
  it("更新目标项目的 lastOpenedAt 并落盘，其它项目不受影响", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-05T10:00:00.000Z"));
    store.saveProjects([
      rec("target", "2026-01-01T00:00:00.000Z"),
      rec("other", "2026-01-02T00:00:00.000Z"),
    ] as never);

    store.setLastProjectId("target");

    const after: Record<string, string> = {};
    for (const p of store.getProjects()) after[p.id] = p.lastOpenedAt;
    expect(after.target).toBe("2026-05-05T10:00:00.000Z");
    expect(after.other).toBe("2026-01-02T00:00:00.000Z");
    // 落盘的成果能被后续读取：重新构造 Store 依然是最新时间
    expect(new Store(tmpDir).getProjects().find((p) => p.id === "target")!.lastOpenedAt)
      .toBe("2026-05-05T10:00:00.000Z");
  });

  it("随后 list() 把刚打开的项目排到最前", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-05T10:00:00.000Z"));
    store.saveProjects([
      rec("first", "2026-03-01T00:00:00.000Z"),
      rec("second", "2026-04-01T00:00:00.000Z"),
    ] as never);

    store.setLastProjectId("first");

    expect(svc.list().map((p) => p.id)).toEqual(["first", "second"]);
  });

  it("id 不在项目列表中时只写 lastProjectId，不弄坏 projects.json", () => {
    store.saveProjects([rec("real", "2026-01-01T00:00:00.000Z")] as never);

    expect(() => store.setLastProjectId("ghost")).not.toThrow();

    expect(store.getLastProjectId()).toBe("ghost");
    expect(store.getProjects().find((p) => p.id === "real")!.lastOpenedAt)
      .toBe("2026-01-01T00:00:00.000Z");
  });
});

describe("project display names and directory names", () => {
  function creationService(): ProjectService {
    const template = path.join(tmpDir, "creation-template");
    fs.mkdirSync(template);
    fs.writeFileSync(path.join(template, "README.md"), "Template");
    return new ProjectService(store, template);
  }

  it("preserves the entered display name while using the translated folder name", () => {
    const service = creationService();
    const project = service.create({ name: "小账本", directoryName: "budget-book", path: path.join(tmpDir, "projects") });
    expect(project.name).toBe("小账本");
    expect(path.basename(project.path)).toBe("budget-book");
    expect(service.get(project.id)).toMatchObject({ name: "小账本", exists: true, path: project.path });
    expect(fs.readFileSync(path.join(project.path, "README.md"), "utf8")).toBe("Template");
  });

  it("keeps callers without a separate folder name compatible", () => {
    const service = creationService();
    const project = service.create({ name: "legacy", path: path.join(tmpDir, "projects") });
    expect(project.name).toBe("legacy");
    expect(path.basename(project.path)).toBe("legacy");
  });

  it.each(["../existing", "nested/folder", "nested\\folder", "", ".", ".."]) ("rejects unsafe folder names: %s", directoryName => {
    const service = creationService();
    expect(() => service.create({ name: "小账本", directoryName, path: path.join(tmpDir, "projects") })).toThrow();
    expect(store.getProjects()).toHaveLength(0);
    expect(fs.existsSync(path.join(tmpDir, "projects"))).toBe(false);
  });

  it("still rejects a populated directory when a separate display name is supplied", () => {
    const service = creationService();
    const root = path.join(tmpDir, "projects");
    service.create({ name: "小账本", directoryName: "budget-book", path: root });
    expect(() => service.create({ name: "另一个账本", directoryName: "budget-book", path: root })).toThrow("已存在且非空");
    expect(store.getProjects()).toHaveLength(1);
  });
});


it("refuses stale-list deletion of a project still open in a hidden workspace before touching files",async()=>{
 store.saveProjects([rec("open")] as never);const project=path.join(tmpDir,"open");fs.mkdirSync(project);fs.writeFileSync(path.join(project,"keep.txt"),"用户文件");
 const contents=Object.assign(new EventEmitter(),{getURL:()=>"file:///index.html#/project/open"});
 const window=Object.assign(new EventEmitter(),{id:901,webContents:contents,isVisible:()=>false});watchProjectWindow(window as unknown as BrowserWindow);
 try {
  const prior=vi.mocked(shell.trashItem).mock.calls.length;
  await expect(svc.delete("open")).rejects.toThrow("open in a window");
  expect(vi.mocked(shell.trashItem).mock.calls).toHaveLength(prior);expect(fs.readFileSync(path.join(project,"keep.txt"),"utf8")).toBe("用户文件");expect(store.getProjects().map(p=>p.id)).toContain("open");
 } finally {window.emit("closed");}
});
