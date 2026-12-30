import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { randomUUID, createHash } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PackageRuntime, type PackageAuthority } from "./runtime";
import { lists, units } from "./examples";
import { loadPackagePage, packageRef, parseGuest } from "../../../shared/mibo-package";

let home: string, host: PackageRuntime, manager: boolean;
const changed = vi.fn();
const auth: PackageAuthority = {
  check() {},
  manage() {
    if (!manager) throw Error("denied");
  },
};
const admin = async (request: object) => (await host.admin(request, auth)) as Record<string, unknown>;
const install = async (bundle: unknown, revision = 0) => {
  const built = await admin({ action: "import", bundle });
  await admin({ action: "install", digest: built.digest, revision });
  return host.store.directory().items.find((p) => p.id === built.id)!;
};
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "mibo-packages-"));
  host = new PackageRuntime(home, changed);
  manager = true;
  changed.mockReset();
});
afterEach(async () => {
  await host.close();
  rmSync(home, { recursive: true, force: true });
});
it("keeps a tool-only plugin manageable without advertising a grid command", async () => {
  const bundle = readFileSync("resources/prompts/mibo-skills/plugin-development/references/text-count.json", "utf8");
  const built = await admin({ action: "import", bundle });
  expect(built).toMatchObject({ featureCommands: [], tools: ["ext_text_count"] });
  expect(await admin({ action: "test", digest: built.digest })).toMatchObject({ passed: 1 });
  expect(await admin({ action: "install", digest: built.digest })).toMatchObject({ enabled: true, featureCommands: [] });
  expect(host.store.directory().items.some(p => p.id === built.id)).toBe(false);
  const group = host.groups({ defaultMode: "direct", search: true, code: true }).find(g => g.id === built.id);
  expect(group?.tools[0]).toMatchObject({ name: "ext_text_count", enabled: true });
  expect(group?.tools[0].effective).not.toBe("hidden");
});

it("can remove just the grid entry while keeping the page in contextual menus", async () => {
  const first = await install(lists);
  const placements = lists.manifest.placements.filter(p => p.slot !== "mibo.features");
  const updated = await install({ ...lists, manifest: { ...lists.manifest, placements } }, first.revision);
  expect(updated.placements.map(p => p.slot)).toEqual(["mibo.composer.actions", "mibo.message.actions"]);
  expect(updated.enabled).toBe(true);
  expect(updated.placements[0].view?.id).toBe("main");
});

it("builds TS and TSX without registering drafts, then installs, validates actions and reopens two independent plugins", async () => {
  const id = "list-kit";
  const draft = await admin({ action: "write", id, ...lists });
  await expect(admin({ action: "write", id, revision: 0, files: {} })).rejects.toThrow();
  const built = await admin({ action: "build", id, revision: draft.revision });
  expect(await admin({ action: "test", digest: built.digest })).toMatchObject({ passed: 1 });
  expect(host.store.all()).toEqual([]);
  expect(built.featureCommands).toEqual(["open"]);
  expect(await admin({ action: "install", digest: built.digest })).toMatchObject({ featureCommands: ["open"] });
  const a = host.store.directory().items[0];
  const b = await install(units);
  expect(changed).toHaveBeenCalledTimes(2);
  const q = {
    action: "invoke",
    command: "open",
    ref: packageRef(a),
    operation: "unique",
    input: { text: "A\nB\nA" },
    requestId: randomUUID(),
  };
  const page = await host.request({ action: "page", command: "open", ref: q.ref }, auth, "paired");
  expect(page).toMatchObject({ html: expect.stringContaining("去重") });
  expect(JSON.stringify(host.store.directory())).not.toMatch(
    /source|ui.html|command.*node:|handlers|test.*expected|SKILL.md/,
  );
  const first = await host.request(q, auth, "device");
  expect(first).toEqual({ text: "A\nB", removed: 1 });
  expect(await host.request(q, auth, "device")).toEqual(first);
  await expect(host.request({ ...q, input: { text: "X" } }, auth, "device")).rejects.toThrow(/不同/);
  await expect(host.request({ ...q, operation: "other" }, auth, "device")).rejects.toThrow();
  await expect(host.request({ ...q, ref: packageRef(b) }, auth, "device")).rejects.toThrow();
  manager = false;
  await expect(host.request({ ...q, requestId: randomUUID() }, auth, "device")).rejects.toThrow("denied");
  await expect(admin({ action: "export", id })).rejects.toThrow("denied");
  expect(await host.request({ action: "directory" }, auth, "device")).toEqual(host.store.directory());
  manager = true;
  await host.close();
  host = new PackageRuntime(home, changed);
  expect(host.store.directory().items).toEqual([a, b]);
  expect(await host.request({ ...q, requestId: randomUUID() }, auth, "device")).toEqual(first);
  expect(await admin({ action: "export", id })).toMatchObject({ files: lists.files });
});
it("keeps version and installation identity independent, rejects invalid replacements and rolls back", async () => {
  const old = await install(lists),
    id = old.id;
  const broken = structuredClone(lists);
  broken.files["host/lines.ts"] = "export const x = ;";
  await expect(install(broken, old.revision)).rejects.toThrow();
  expect(host.store.require(old).version).toBe("1.0.0");
  const copy = structuredClone(lists);
  copy.manifest.version = "2.0.0";
  copy.files["ui/index.tsx"] = 'document.title="Changed"';
  const version = await install(copy, old.revision);
  await expect(admin({ action: "configure", id, revision: old.revision, enabled: false })).rejects.toThrow();
  const rollback = await admin({ action: "rollback", id, revision: version.revision, version: old.revision });
  expect(host.store.get(id)?.digest).toBe(old.digest);
  const off = await admin({ action: "configure", id, revision: rollback.revision, enabled: false });
  expect(() => host.store.require(old)).toThrow();
  await admin({ action: "remove", id, revision: off.revision });
  const current = await install(lists);
  expect(current.installId).not.toBe(old.installId);
  expect(() => host.store.require(old)).toThrow();
  const collision = structuredClone(lists);
  collision.manifest.id = "different";
  await expect(install(collision)).rejects.toThrow(/冲突/);
});
it("runs an installed and a built-in project through the same projection and protects the built-in version", async () => {
  const p = await install(units);
  const other = new PackageRuntime(join(home, "builtin"), changed, [], [units]);
  try {
    await other.ready;
    const v = other.store.directory().items[0];
    expect(v.placements).toEqual(p.placements);
    expect(other.artifact(other.store.require(v)).pages.main).toBe(host.artifact(host.store.require(p)).pages.main);
    await expect(other.admin({ action: "remove", id: v.id, revision: v.revision }, auth)).rejects.toThrow();
  } finally {
    await other.close();
  }
});
it("does not cross plugin or device caches, and never hands a guest an unrestricted RPC", async () => {
  const entry = await install(units),
    launch = { entry, placement: entry.placements[0] };
  const map = new Map<string, string>();
  const cache = {
    async read(k: string) {
      return map.get(k);
    },
    async write(k: string, h: string) {
      map.set(k, h);
    },
    async sha(v: string) {
      return createHash("sha256").update(v).digest("hex");
    },
  };
  const call = vi.fn(async (req: unknown) => host.request(req, auth, "device"));
  const html = await loadPackagePage("device", launch, cache, call as never);
  expect(await loadPackagePage("device", launch, cache)).toEqual(html);
  expect(call).toHaveBeenCalledOnce();
  await expect(loadPackagePage("changed", launch, cache)).rejects.toThrow();
  map.forEach((_, k) => map.set(k, "truncated"));
  await expect(loadPackagePage("device", launch, cache)).rejects.toThrow();
  expect(await loadPackagePage("device", launch, cache, call as never)).toBe(html);
  expect(call).toHaveBeenCalledTimes(2);
  expect(parseGuest({ type: "invoke", operation: "send_file" })).toBeUndefined();
});
it("rejects invalid imports, nested references, unsupported targets and missing capabilities", async () => {
  for (const files of [
    { "../evil.js": "" },
    { "/etc/file": "" },
    { "bad\\\\file.ts": "" },
    { "node_modules/fake.js": "" },
  ]) {
    await expect(install({ ...lists, files })).rejects.toThrow();
  }
  await expect(install({ ...lists, manifest: { ...lists.manifest, targets: ["easymint.project"] } })).rejects.toThrow();
  await expect(install({ ...lists, manifest: { ...lists.manifest, id: "notes" } })).rejects.toThrow();
  await expect(install({ ...lists, manifest: { ...lists.manifest, operations: [] } })).rejects.toThrow(/操作/);
  expect(host.store.all()).toHaveLength(0);
});

it("imports a self-contained release, detects edits, and removes installed code without deleting separate drafts", async () => {
  const a = await install(lists),
    id = a.id;
  const bundle = JSON.stringify(await admin({ action: "export", id }));
  expect(bundle).toContain('"compiled"');
  const modified = JSON.parse(bundle);
  modified.compiled.pages.main += "test";
  await expect(install(modified, a.revision)).rejects.toThrow(/摘要/);
  await admin({ action: "write", id, ...lists });
  await admin({ action: "remove", id, revision: a.revision });
  expect(() => host.store.artifact(a.digest)).toThrow();
  expect(host.store.draft(id).revision).toBe(1);
  const b = await install(bundle);
  expect(b.digest).toBe(a.digest);
  expect(b.installId).not.toBe(a.installId);
  expect(await host.execute(b, "count", { text: "a\nb" }, auth)).toBe(2);
});
it("runs direct commands and CLI contracts, keeping a disabled tool closed for both origins", async () => {
  const item = await install({
    manifest: {
      id: "numbers",
      schema: 1,
      title: "数字",
      version: "1.0.0",
      operations: [
        {
          id: "length",
          input: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
          output: { type: "number" },
          tool: { name: "ext_numbers_length", description: "字符个数" },
          cli: {
            command: process.execPath,
            args: ["-e", "process.stdout.write(String(process.argv[1].length))", "{text}"],
            stdin: "none",
          },
        },
      ],
      commands: [{ id: "run", operation: "length" }],
      placements: [{ command: "run", slot: "mibo.message.actions" }],
    },
    files: {},
  });
  const q = {
    action: "invoke",
    ref: packageRef(item),
    requestId: randomUUID(),
    command: "run",
    input: { text: ";not a shell" },
  };
  expect(await host.request(q, auth, "owner")).toBe(12);
  const off = await admin({
    action: "configure",
    id: item.id,
    revision: item.revision,
    name: "ext_numbers_length",
    enabled: false,
  });
  await expect(
    host.request({ ...q, requestId: randomUUID(), ref: { ...q.ref, revision: off.revision } }, auth, "owner"),
  ).rejects.toThrow(/停用/);
});
it("keeps one persistent worker, reports its health, drains it on disable, and fences incompatible rollbacks", async () => {
  const project = {
    manifest: {
      id: "numbers",
      version: "1.0.0",
      title: "Numbers",
      schema: 1,
      dataFormat: "v1",
      service: "worker.ts",
      operations: [{ id: "add", entry: "worker.ts#add" }],
      commands: [{ id: "run", operation: "add" }],
      placements: [{ command: "run", slot: "mibo.features" }],
    },
    files: {
      "worker.ts":
        'import {appendFileSync} from "node:fs";export function start(){appendFileSync("events","s");return {n:0}} export function health(v){return v.n} export function add(_,ctx){return ++ctx.service.n} export function stop(v){appendFileSync("events","f")}',
    },
  };
  const app = await install(project),
    id = app.id;
  const service = (state: string) => admin({ action: "service", id, revision: app.revision, state });
  expect(await service("health")).toMatchObject({ running: false });
  await Promise.all([service("start"), service("start")]);
  const q = { action: "invoke", ref: packageRef(app), command: "run", input: {}, requestId: randomUUID() };
  expect(await Promise.all([host.request(q, auth, "paired"), host.request(q, auth, "paired")])).toEqual([1, 1]);
  expect(await host.execute(app, "add", {}, auth)).toBe(2);
  expect(await service("health")).toMatchObject({ running: true, status: 2 });
  await service("stop");
  expect(await service("health")).toMatchObject({ running: false });
  await service("start");
  const other = await admin({ action: "configure", id, revision: app.revision, enabled: false });
  await host.pause();
  expect(host.runner.running(app.installId)).toBe(false);
  const { readFileSync } = await import("node:fs");
  expect(readFileSync(join(host.store.folder, "data", app.installId, "events"), "utf-8")).toBe("sfsf");
  const v2 = {
    ...project,
    manifest: { ...project.manifest, version: "2.0.0", dataFormat: "v2", readsDataFormats: ["v1"] },
  };
  const next = await install(v2, Number(other.revision));
  expect(next.enabled).toBe(false);
  await expect(admin({ action: "rollback", id, revision: next.revision, version: app.revision })).rejects.toThrow(
    /格式/,
  );
  expect(host.store.get(id)?.revision).toBe(next.revision);
});
it("refreshes live authority before executing and records failed receipts without rerunning them", async () => {
  const id = "key";
  const perform = vi.fn(async () => {
    throw Error("once only");
  });
  await expect(host.store.once(id, { id }, perform)).rejects.toThrow("once only");
  await expect(host.store.once(id, { id }, perform)).rejects.toThrow("once only");
  expect(perform).toHaveBeenCalledOnce();
  const target = await install(lists);
  const signal = new AbortController();
  signal.abort();
  await expect(host.execute(target, "count", { text: "a" }, { ...auth, signal: signal.signal })).rejects.toThrow();
});

it("preserves the last good built-in when an upgrade has an invalid manifest", async () => {
  const path = join(home, "shipped"),
    good = new PackageRuntime(path, changed, [], [units]);
  await good.ready;
  const prior = good.store.directory();
  await good.close();
  const log = vi.spyOn(console, "warn").mockImplementation(() => {});
  const next = new PackageRuntime(path, changed, [], [{ ...units, manifest: { ...units.manifest, version: "bad" } }]);
  try {
    await next.ready;
    expect(log).toHaveBeenCalled();
    expect(next.store.directory()).toEqual(prior);
  } finally {
    await next.close();
    log.mockRestore();
  }
});
it("copies the released project by digest without resending existing sources, while honoring draft revisions", async () => {
  const item = await install(lists);
  const id = item.id,
    change = { action: "write", id, baseDigest: item.digest, files: { "ui/style.css": "body{padding:4px}" } };
  const result = await admin(change);
  expect(result.revision).toBe(1);
  expect((await admin({ action: "read", id, files: ["host/lines.ts"] })).files).toEqual({
    "host/lines.ts": lists.files["host/lines.ts"],
  });
  await expect(admin(change)).rejects.toThrow(/修订/);
  await expect(admin({ ...change, id: "another-project" })).rejects.toThrow(/属于/);
  expect(host.store.require(item).revision).toBe(item.revision);
});
it("does not cancel a sibling action or drop its running service when one tool is disabled", async () => {
  const project = {
    manifest: {
      schema: 1,
      id: "two",
      title: "two",
      version: "1.0.0",
      service: "ops.ts",
      operations: ["one", "two"].map((id) => ({
        id,
        entry: "ops.ts#work",
        tool: { name: "ext_demo_" + id, description: "run" },
      })),
      commands: [{ id: "run", operation: "two" }],
      placements: [{ slot: "mibo.features", command: "run" }],
    },
    files: {
      "ops.ts":
        "export function start(){return {hits:0}};export async function work(_,ctx){await new Promise(r=>setTimeout(r,25));return ++ctx.service.hits}",
    },
  };
  const a = await install(project);
  expect(await host.execute(a, "two", {}, auth)).toBe(1);
  const pending = host.execute(a, "two", {}, auth);
  const id = a.id;
  const off = await admin({ action: "configure", id, revision: a.revision, name: "ext_demo_one", enabled: false });
  await expect(pending).resolves.toBe(2);
  const fresh = host.store.get(id)!;
  expect(fresh.revision).toBe(off.revision);
  expect(host.runner.running(a.installId)).toBe(true);
  await expect(host.execute(fresh, "one", {}, auth)).rejects.toThrow(/停用/);
  expect(await host.execute(fresh, "two", {}, auth)).toBe(3);
});
it("uses opt-in locked npm dependencies without lifecycle scripts or parent workspace npm policy", async () => {
  vi.stubEnv("npm_config_allow_scripts", "parent-only");
  vi.stubEnv("npm_config_offline", "true");
  const data = {
    manifest: {
      schema: 1,
      id: "version-counter",
      version: "1.0.0",
      title: "包内依赖",
      operations: [{ id: "check", entry: "host.ts#check" }],
      tests: [{ operation: "check", input: {}, expected: 42 }],
    },
    files: {
      "package.json": JSON.stringify({
        name: "fixture",
        private: true,
        scripts: { postinstall: "exit 1" },
        dependencies: { "helper-sample": "file:./vendor/helper" },
      }),
      "vendor/helper/package.json": JSON.stringify({
        name: "helper-sample",
        version: "1.0.0",
        main: "index.js",
        scripts: { postinstall: "exit 1" },
      }),
      "vendor/helper/index.js": "exports.identity=n=>n",
      "host.ts": 'import {identity} from "helper-sample"; export function check(){return identity(42)}',
    },
  };
  try {
    await expect(admin({ action: "import", bundle: data })).rejects.toThrow(/dependencies/);
    const built = await admin({ action: "import", bundle: data, dependencies: true });
    expect(await admin({ action: "test", digest: built.digest })).toMatchObject({ passed: 1 });
    const source = host.store.artifact(String(built.digest)).source;
    expect(source.files["package-lock.json"]).toContain("helper-sample");
    const again = await admin({ action: "import", bundle: source, dependencies: true });
    expect(await admin({ action: "test", digest: again.digest })).toMatchObject({ passed: 1 });
  } finally {
    vi.unstubAllEnvs();
  }
}, 15000);

it("keeps the page identity across individual changes and invalidates it on whole-package reactivation", async () => {
  const base = await install({ ...lists, manifest: { ...lists.manifest, version: "1.0.0+build.3" } });
  const id = base.id;
  expect(base.version).toBe("1.0.0+build.3");
  const query = { action: "page", command: "open", ref: packageRef(base) };
  const single = await admin({
    action: "configure",
    id,
    revision: base.revision,
    name: "ext_list_kit_unique",
    enabled: false,
  });
  expect(await host.request(query, auth, "owner")).toMatchObject({ digest: base.placements[0].view?.digest });
  const off = await admin({ action: "configure", id, revision: single.revision, enabled: false });
  await admin({ action: "configure", id, revision: off.revision, enabled: true });
  await expect(host.request(query, auth, "owner")).rejects.toThrow();
});

it("stopping a resident service leaves an independent CLI running, but disabling the package cancels it", async () => {
  const { existsSync, writeFileSync } = await import("node:fs");
  const pack = await install({
    manifest: {
      schema: 1,
      id: "mixed",
      title: "Mixed",
      version: "1.0.0",
      service: "service.ts",
      operations: [
        {
          id: "convert",
          cli: {
            command: "node",
            stdin: "none",
            args: [
              "-e",
              `
        const fs = require("node:fs");
        fs.writeFileSync("started","1");
        const timer = setInterval(() => {
          if(fs.existsSync("release")) { clearInterval(timer); process.stdout.write("done"); }
        }, 10);
      `,
            ],
          },
        },
      ],
      commands: [{ id: "run", operation: "convert" }],
      placements: [{ slot: "mibo.features", command: "run" }],
    },
    files: { "service.ts": "export function start(){ return {} }" },
  });
  const dir = join(host.store.folder, "data", pack.installId);
  const started = join(dir, "started"),
    release = join(dir, "release");
  const service = (state: string) => admin({ action: "service", state, id: pack.id, revision: pack.revision });
  const run = () => host.execute(pack, "convert", {}, auth).catch((e) => e);
  await service("start");
  const first = run();
  try {
    await vi.waitFor(() => expect(existsSync(started)).toBe(true));
    await service("stop");
    expect(await service("health")).toEqual({ running: false });
    writeFileSync(release, "1");
    expect(await first).toMatchObject({ ok: true, stdout: "done" });
    rmSync(started);
    rmSync(release);
    const second = run();
    await vi.waitFor(() => expect(existsSync(started)).toBe(true));
    await admin({ action: "configure", id: pack.id, revision: pack.revision, enabled: false });
    expect(await second).toBeInstanceOf(Error);
  } finally {
    writeFileSync(release, "1");
    await first;
  }
});

async function serviceFixture(program: string) {
  const item = await install({
    manifest: {
      schema: 1,
      id: "service-test",
      title: "Service",
      version: "1.0.0",
      service: "main.ts",
      operations: [{ id: "message", entry: "main.ts#message" }],
      commands: [{ id: "run", operation: "message" }],
      placements: [{ slot: "mibo.features", command: "run" }],
    },
    files: { "main.ts": program + "\nexport function message(){return 42}" },
  });
  return {
    item,
    control: (state: string) => admin({ action: "service", id: item.id, revision: item.revision, state }),
  };
}

it("does not resurrect a service when a stop overtakes startup", async () => {
  const { item, control } = await serviceFixture("export function start(){return {}}");
  const [, stop] = await Promise.allSettled([control("start"), control("stop")]);
  expect(stop).toMatchObject({ status: "fulfilled", value: { running: false } });
  expect(host.runner.running(item.installId)).toBe(false);
  expect(await control("health")).toEqual({ running: false });
  await control("start");
  const [, , last] = await Promise.allSettled([control("stop"), control("start"), control("stop")]);
  expect(last).toMatchObject({ status: "fulfilled", value: { running: false } });
  expect(host.runner.running(item.installId)).toBe(false);
  await host.pause();
});

it("reports failed initialization as stopped and never retries startup on a health read", async () => {
  const { item, control } = await serviceFixture(`
    import {existsSync,writeFileSync} from "node:fs";
    export function start(){
      if (!existsSync("attempt")){writeFileSync("attempt","1");throw Error("service fixture failed")}
      return {};
    }
  `);
  await expect(control("start")).rejects.toThrow("service fixture failed");
  expect(await control("health")).toEqual({ running: false });
  expect(host.runner.running(item.installId)).toBe(false);
  await expect(control("start")).resolves.toMatchObject({ running: true });
  await host.pause();
});

it("waits for an independent CLI to exit before finishing runtime shutdown", async () => {
  const { existsSync } = await import("node:fs");
  const item = await install({
    manifest: {
      schema: 1,
      id: "cli-shutdown",
      title: "CLI",
      version: "1.0.0",
      operations: [
        {
          id: "work",
          cli: {
            command: "node",
            stdin: "none",
            args: [
              "-e",
              `
        require("node:fs").writeFileSync("started",String(process.pid));
        setInterval(()=>{},1000)
      `,
            ],
          },
        },
      ],
      commands: [{ id: "run", operation: "work" }],
      placements: [{ slot: "mibo.features", command: "run" }],
    },
    files: {},
  });
  const file = join(host.store.folder, "data", item.installId, "started");
  let settled = false;
  const pending = host.execute(item, "work", {}, auth).catch((e) => {
    settled = true;
    return e;
  });
  await vi.waitFor(() => expect(existsSync(file)).toBe(true));
  await host.close();
  const waited = settled;
  expect(await pending).toBeInstanceOf(Error);
  expect(waited).toBe(true);
});
