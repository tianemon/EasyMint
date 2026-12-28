import { describe, afterEach, it, expect, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, symlinkSync, mkdirSync, renameSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { forgetProjectChat, projectPlugins, ProjectPlugins, closeProjectPlugins } from "./host";
import { ScheduledTasks } from "../schedule/service";
import { manageProject, projectCommand } from "./management";
import { projectLines, testKit } from "./builtins";
import { packageRef } from "../../../shared/mibo-package";
import type { ProjectCard } from "../../../shared/project-plugins";
import { compileProject } from "../mibo-packages/build";
import { PackageRuntime } from "../mibo-packages/runtime";
vi.mock("electron", () => ({ app: { isPackaged: false, getPath: () => os.tmpdir() } }));
const roots: string[] = [],
  hosts: ProjectPlugins[] = [];
const auth = { check() {}, manage() {} };
async function fixture(builtins: unknown[] = []) {
  const home = mkdtempSync(path.join(os.tmpdir(), "em-project-plugin-"));
  roots.push(home);
  const root = path.join(home, "project");
  mkdirSync(root);
  const base = path.join(home, "data");
  const host = new ProjectPlugins(base, root, () => {}, builtins);
  hosts.push(host);
  await host.packages.ready;
  const install = async (bundle: unknown, revision = 0) => {
    const staged = (await host.packages.admin({ action: "import", bundle }, auth)) as {
      id: string;
      digest: string;
    };
    await host.packages.admin({ action: "install", digest: staged.digest, revision }, auth);
    return host.packages.store.get(staged.id)!;
  };
  return { host, root, base, install };
}
afterEach(async () => {
  await closeProjectPlugins();
  for (const h of hosts.splice(0)) await h.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("project-bound plugin contributions", () => {
  it("does not publish a package or placement into the wrong product", async () => {
    const { host, install, base } = await fixture();
    await expect(compileProject(projectLines, false, () => {})).rejects.toThrow("宿主");
    await expect(
      install({ ...projectLines, manifest: { ...projectLines.manifest, targets: ["mibo.personal"] } }),
    ).rejects.toThrow();
    const both = {
      ...projectLines,
      manifest: {
        ...projectLines.manifest,
        targets: ["mibo.personal", "easymint.project"],
        placements: [...projectLines.manifest.placements, { slot: "mibo.features", command: "open" }],
      },
    };
    await install(both);
    expect(host.directory().entries[0]?.placements.every((p) => p.slot.startsWith("em."))).toBe(true);
    const mibo = new PackageRuntime(path.join(base, "personal"), () => {});
    try {
      const built = (await mibo.admin({ action: "import", bundle: both }, auth)) as { digest: string };
      await mibo.admin({ action: "install", digest: built.digest }, auth);
      expect(mibo.store.directory().items[0]?.placements.map((p) => p.slot)).toEqual(["mibo.features"]);
    } finally {
      await mibo.close();
    }
  });
  it("installs the same bundle as built-in or imported, checks page operations and preserves action scope", async () => {
    const native = await fixture([projectLines]),
      dynamic = await fixture();
    await dynamic.install(projectLines);
    for (const { host } of [native, dynamic]) {
      const store = host.packages.store;
      const old = store.get("list-kit")!;
      expect(old.enabled).toBe(false);
      const row = store.edit(old.id, old.revision, { enabled: true });
      const ref = packageRef(row);
      const result = (await host.request({ action: "page", ref, command: "open" }, auth)) as { html: string };
      expect(result.html).toContain("window,'em'");
      const q = {
        action: "invoke",
        ref,
        requestId: randomUUID(),
        command: "open",
        operation: "unique",
        input: { text: "apple\napple" },
      };
      expect(await host.request(q, auth)).toEqual({ text: "apple", removed: 1 });
      await expect(host.request({ ...q, operation: "other" }, auth)).rejects.toThrow();
      expect(host.skill({ id: row.id, skill: "lines" })).toHaveProperty("content");
      store.edit(row.id, row.revision, { enabled: false });
      await expect(host.request(q, auth)).rejects.toThrow();
      expect(host.skill({})).toEqual([]);
    }
  });
  it("uses real Vitest receipts, runs only the selected case once, and blocks a stale batch", async () => {
    const { host, root } = await fixture([testKit]);
    symlinkSync(path.resolve("node_modules"), path.join(root, "node_modules"), "junction");
    const file = path.join(root, "example.test.js");
    writeFileSync(
      file,
      `import {it} from 'vitest';import fs from 'node:fs';
    it("case (1)",()=>fs.appendFileSync("runs.txt","one"));
    it("case 2",()=>fs.appendFileSync("runs.txt","two"));`,
    );
    const report = path.join(root, "vitest-results.json");
    writeFileSync(
      report,
      JSON.stringify({
        testResults: [
          {
            name: file,
            assertionResults: ["case (1)", "case 2"].map((fullName) => ({ fullName, status: "failed" })),
          },
        ],
      }),
    );
    const store = host.packages.store;
    const old = store.get("test-kit")!;
    const row = store.edit(old.id, old.revision, { enabled: true });
    const data = await host.packages.execute(row, "failures", {}, auth);
    const sid = randomUUID(),
      ref = host.cards.dataset(sid, packageRef(row), data);
    expect(ref.count).toBe(2);
    expect(() => host.cards.readData("other", ref.ref)).toThrow();
    const rootNode = { type: "test-kit/failures@1", bind: { items: { ref: ref.ref } } };
    const card = host.cards.render(sid, { root: rootNode, fallback: "failed tests" });
    const { uiId, revision } = card;
    const view = host.cards.read(sid, card);
    expect(view.root.children![0].items).toHaveLength(2);
    const pick = (caseId: string, version: number) =>
      host.request({ action: "select", uiId, revision, values: { caseIds: [caseId] }, version }, auth, sid);
    await expect(pick("fake", 0)).rejects.toThrow();
    const selected = view.root.children![0].items![0].id;
    await pick(selected, 0);
    const button = view.root.children![1].children![0].action;
    const invoke = { action: "act", uiId, revision, version: 1, button };
    await expect(
      host.request(
        invoke,
        {
          check() {},
          manage() {
            throw Error("denied");
          },
        },
        sid,
      ),
    ).rejects.toThrow("denied");
    const updates = vi.spyOn(host, "notify");
    const [a, b] = (await Promise.all([
      host.request(invoke, auth, sid),
      host.request(invoke, auth, sid),
    ])) as ProjectCard[];
    expect(a.receipt).toContain("passed");
    expect(a.receipt).toBe(b.receipt);
    expect(updates.mock.calls.length).toBeGreaterThan(1);
    expect(readFileSync(path.join(root, "runs.txt"), "utf8")).toBe("one");
    writeFileSync(report, "{}");
    await pick(selected, 1);
    await expect(host.request({ ...invoke, version: 2 }, auth, sid)).rejects.toThrow();
    expect(readFileSync(path.join(root, "runs.txt"), "utf8")).toBe("one");
  }, 20000);
  it("validates selection, versions, archived snapshots, missing components and install identity", async () => {
    const { host, install, base, root } = await fixture();
    const bundle = { ...testKit, manifest: { ...testKit.manifest, defaultEnabled: true } };
    const a = await install(bundle);
    const data = host.cards.dataset("s", packageRef(a), [{ id: "case", label: "a" }]);
    const raw = { root: { type: "test-kit/failures@1", bind: { items: { ref: data.ref } } }, fallback: "one" };
    const q = host.cards.render("s", raw);
    const { uiId, revision } = q;
    await host.request({ action: "pin", uiId, revision, title: "keep" }, auth, "s");
    await host.request({ action: "select", uiId, revision, values: { caseIds: ["case"] }, version: 0 }, auth, "s");
    expect(() => host.cards.render("s", { ...raw, uiId, expectedRevision: 0 })).toThrow();
    await expect(host.request({ action: "card", uiId, revision }, auth, "other")).rejects.toThrow();
    const cyclic = { ...bundle, files: { ...bundle.files, "picker.json": JSON.stringify({ type: "failures" }) } };
    await expect(install(cyclic, a.revision)).rejects.toThrow(/循环/);
    expect(host.packages.store.get(a.id)?.revision).toBe(a.revision);
    await host.close();
    hosts.splice(hosts.indexOf(host), 1);
    const again = new ProjectPlugins(base, root, () => {});
    hosts.push(again);
    expect(again.directory().pins[0].title).toBe("keep");
    expect(again.cards.read("s", q).values.caseIds).toEqual(["case"]);
    again.packages.store.remove(a.id, a.revision);
    const candidate = (await again.packages.admin({ action: "import", bundle }, auth)) as { digest: string };
    await again.packages.admin({ action: "install", digest: candidate.digest }, auth);
    expect(again.cards.read("s", q).stale).toBe(true);
    await expect(
      again.request({ action: "act", uiId, revision, button: "anything", version: 1 }, auth, "s"),
    ).rejects.toThrow();
  });
  it("revokes only the owning session's in-flight call and service, without reopening a closed store", async () => {
    const { host, install } = await fixture();
    const bundle = (id: string) => ({
      manifest: {
        schema: 1,
        id,
        title: id,
        version: "1.0.0",
        targets: ["easymint.project"],
        service: "worker.js",
        operations: [{ id: "work", entry: "worker.js#work", tool: { name: "ext_" + id, description: "test" } }],
      },
      files: { "worker.js": "export function start(){return {}} export function work(){return 1}" },
    });
    const one = await install(bundle("first")),
      two = await install(bundle("second"));
    const run = (id: string, row: typeof one) =>
      host.run(id, auth, (scope) => host.packages.execute(row, "work", {}, scope));
    await Promise.all([run("s1", one), run("s2", two)]);
    const active = host.run(
      "s1",
      auth,
      (scope) =>
        new Promise((_done, fail) => scope.signal!.addEventListener("abort", () => fail(Error("revoked")))),
    );
    const check = expect(active).rejects.toThrow("revoked");
    await host.revoke(new Set(["s1"]));
    await check;
    expect(host.packages.runner.running(one.installId)).toBe(false);
    expect(host.packages.runner.running(two.installId)).toBe(true);
    expect(await run("s2", two)).toBe(1);
    await host.close();
    expect(() => host.cards.pins()).toThrow("已关闭");
    expect(() => host.directory()).toThrow("已关闭");
  });
  it("manages only this project’s existing desktop schedules and keeps their session fixed", async () => {
    const { host, root, base } = await fixture();
    const service = new ScheduledTasks({
      file: path.join(base, "local.sqlite"),
      owner: "desktop",
      notify() {},
      changed() {},
      workspace: () => ({ cwd: root, directoryId: "fixture" }),
      async execute() {
        throw Error("unexpected execution");
      },
    });
    try {
      const input = {
        title: "Check",
        instructions: "inspect",
        kind: "agent",
        schedule: { repeat: "daily", time: "09:00", timeZone: "Asia/Shanghai" },
      };
      const target = { kind: "development" as const, projectId: "here", sessionId: "original", cwd: root };
      const local = service.save(input, undefined, target);
      const other = service.save({ ...input, projectId: "there" });
      const manage = (command: unknown) =>
        manageProject(host, "here", projectCommand.parse(command), auth.check, service);
      await expect(manage({ action: "schedules" })).resolves.toMatchObject([{ id: local.id }]);
      const pause = { action: "schedule", id: local.id, state: "pause", revision: local.revision };
      await expect(manage({ ...pause, id: other.id })).rejects.toThrow("此项目");
      expect(() => manage({ ...pause, sessionId: "replacement" })).toThrow();
      await expect(manage(pause)).resolves.toMatchObject({ state: "paused" });
      await expect(manage(pause)).rejects.toThrow();
      expect(service.list().find((r) => r.task.id === local.id)?.task.sessionTarget).toEqual(target);
    } finally {
      await service.close();
    }
  });
  it("retains compatible drafts on refresh and drops removed selections and changed bindings",async()=>{
    const {host}=await fixture();
    const tree=(title:string,items:string[])=>({root:{type:"column",title,children:[
      {type:"input",id:"note"},
      {type:"checklist",id:"files",items:items.map(id=>({id,label:id}))},
      {type:"checklist",id:"turn",bind:{items:{ref:"changes"}}}
    ]},fallback:title});
    const turn=(turnId:string)=>()=>({turnId,items:[{id:"file",label:"file"}]});
    const q=host.cards.render("s",tree("old",["a","b"]),turn("first"));
    await host.request({action:"select",uiId:q.uiId,revision:q.revision,version:0,
      values:{note:"保留这个草稿",files:["a","b"],turn:["file"]}},auth,"s");
    const next=host.cards.render("s",{...tree("new",["b","c"]),uiId:q.uiId,expectedRevision:q.revision},turn("second"));
    expect(host.cards.read("s", next).values).toEqual({note:"保留这个草稿",files:["b"]});
    expect(()=>host.cards.read("s",q)).toThrow("新版本");
    expect(()=>host.cards.catalog({surface:"page"})).toThrow();
  });

  it("resolves a named turn, keeps its reference and validates catalog examples", async () => {
    const { host } = await fixture();
    const stored = host.cards.render(
      "s",
      { root: { type: "core/changes@1", props: { turnId: "first" } }, fallback: "changes" },
      (id) => {
        expect(id).toBe("first");
        return { turnId: id!, items: [{ id: "src/test.ts", label: "src/test.ts" }] };
      },
    );
    const card = host.cards.read("s", stored);
    expect(card.root.children![0].dataRef).toBe("changes/first");
    const core = host.cards.catalog({ plugin: "core", detail: "example", limit: 100 });
    for (const match of core.matches)
      if (!match.id.includes("/"))
        expect(host.cards.render("s", { root: match.example, fallback: "example" })).toHaveProperty("uiId");
    expect(host.cards.catalog({ ids: ["core/changes@2", "not-installed"] }).issues?.map((i) => i.reason)).toEqual([
      "version",
      "missing",
    ]);
  });
  it("removes pins and data for a deleted chat only, even after reopening the project", async () => {
    const { root, base } = await fixture();
    const store = { getProjects: () => [{ path: root, id: "project" }], getDataDir: () => base } as never;
    const host = projectPlugins(store, root);
    await host.packages.ready;
    const item = host.packages.store.get("list-kit")!;
    const row = host.packages.store.edit(item.id, item.revision, { enabled: true });
    const add = async (session: string) => {
      const ref = host.cards.dataset(session, packageRef(row), [{ id: "a", label: "a" }]);
      const { uiId, revision } = host.cards.render(session, {
        root: { type: "text", text: session },
        fallback: session,
      });
      await host.request({ action: "pin", uiId, revision, title: session }, auth, session);
      await host.packages.store.once(JSON.stringify(["ui", session, "click"]), {}, async () => session);
      return { uiId, revision, ref: ref.ref };
    };
    const one = await add("one"),
      two = await add("one-extra");
    await closeProjectPlugins();
    await forgetProjectChat(store, root, "one");
    const reopened = projectPlugins(store, root);
    expect(reopened.cards.pins().map((p) => p.title)).toEqual(["one-extra"]);
    expect(() => reopened.cards.read("one", one)).toThrow();
    expect(() => reopened.cards.readData("one", one.ref)).toThrow();
    expect(reopened.cards.readData("one-extra", two.ref)).toHaveLength(1);
    expect(reopened.cards.read("one-extra", two)).toMatchObject({ pinned: true });
    const receipt = (id: string) =>
      reopened.packages.store.once(JSON.stringify(["ui", id, "click"]), {}, async () => "fresh");
    expect(await receipt("one")).toBe("fresh");
    expect(await receipt("one-extra")).toBe("one-extra");
  });
  it("scopes a module to the registered workspace and refuses a replaced directory", async () => {
    const { root, base } = await fixture();
    const store = { getProjects: () => [{ path: root, id: "project" }], getDataDir: () => base } as never;
    const original = projectPlugins(store, root);
    await original.packages.ready;
    renameSync(root, root + "-previous");
    mkdirSync(root);
    expect(() => original.directory()).toThrow();
    const next = projectPlugins(store, root);
    expect(next).not.toBe(original);
    await next.packages.ready;
  });
});
