import { projectSlots } from "../../../shared/project-plugins";
import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { packageSlots, packageIcons, type PackageRef } from "../../../shared/mibo-package";
import type { PluginSettings, LoadingMode } from "../../../shared/mibo-plugins";
import { compileProject, environment, portable } from "./build";
import {
  project,
  pluginId,
  filesSchema,
  manifest,
  localized,
  relative,
  pluginMode,
  inputs,
  type Artifact, checkTarget, type PackageTarget,
  type Operation,
} from "./schema";
import { PackageRunner } from "./runner";
import { PackageStore, enabledOp, operationMode, type Installation, projection } from "./store";
import { packedBuiltins } from "./builtin.generated";

export interface PackageAuthority {
  owner?:string;
  progress?:(value:unknown)=>void;
  check(): void;
  manage(): void;
  signal?: AbortSignal;
}
export interface Modes {
  defaultMode: LoadingMode;
  search: boolean;
  code: boolean;
}
const rev = z.int().nonnegative(),
  ref = z.strictObject({ id: pluginId, installId: z.uuid(), digest: z.string(), revision: rev });
export const packageRequest = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("directory") }),
  z.strictObject({ action: z.literal("admin"), request: z.record(z.string(), z.unknown()) }),
  z.strictObject({ action: z.literal("page"), ref, command: z.string() }),
  z.strictObject({
    action: z.literal("invoke"),
    ref,
    command: z.string(),
    operation: z.string().optional(),
    requestId: z.uuid(),
    input: z.record(z.string(), z.unknown()),
  }),
]);
const keyed = { id: pluginId };
const commands = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("environment") }),
  z.strictObject({ action: z.literal("slots") }),
  z.strictObject({ action: z.literal("list"), query: z.string().optional() }),
  z.strictObject({ action: z.literal("inspect"), ...keyed }),
  z.strictObject({
    action: z.literal("read"),
    ...keyed,
    files: z.array(relative).optional(),
    installed: z.boolean().optional(),
  }),
  z.strictObject({
    action: z.literal("write"),
    ...keyed,
    revision: rev.default(0),
    baseDigest: z.string().optional(),
    manifest: manifest.optional(),
    files: filesSchema.optional(),
    remove: z.array(relative).optional(),
  }),
  z.strictObject({ action: z.literal("build"), ...keyed, revision: rev, dependencies: z.boolean().default(false) }),
  z.strictObject({ action: z.literal("test"), digest: z.string() }),
  z.strictObject({
    action: z.literal("install"),
    digest: z.string(),
    revision: rev.default(0),
    enabled: z.boolean().optional(),
  }),
  z.strictObject({
    action: z.literal("import"),
    bundle: z.union([z.string(), z.record(z.string(), z.unknown())]),
    dependencies: z.boolean().default(false),
  }),
  z.strictObject({ action: z.literal("export"), ...keyed }),
  z.strictObject({
    action: z.literal("configure"),
    ...keyed,
    revision: rev,
    enabled: z.boolean().optional(),
    mode: pluginMode.optional(),
    name: z.string().min(1).optional(),
  }),
  z.strictObject({ action: z.literal("rollback"), ...keyed, revision: rev, version: rev }),
  z.strictObject({ action: z.literal("remove"), ...keyed, revision: rev }),
  z.strictObject({ action: z.literal("service"), ...keyed, revision: rev, state: z.enum(["start", "health", "stop"]) }),
  z.strictObject({ action: z.literal("logs"), ...keyed, offset: rev.optional(), limit: z.int().positive().optional() }),
]);
export function toolMode(item: Installation, op: Operation, c: Modes) {
  const mode = operationMode(item, op, c.defaultMode);
  return !enabledOp(item, op) || (mode === "deferred" && !c.search) || (mode === "codemode" && !c.code)
    ? ("hidden" as const)
    : mode;
}
export function contractStamp(row: Installation, op: Operation, c: Modes) {
  return JSON.stringify([
    row.installId,
    row.generation,
    op.tool && row.rules[op.tool.name]?.epoch,
    toolMode(row, op, c),
  ]);
}
function describe(item: Installation) {
  return {
    id: item.id,
    title: localized(item.manifest.title),
    version: item.version,
    revision: item.revision,
    enabled: item.enabled,
    builtin: item.builtin,
  };
}
function candidate(pkg: Artifact, hash: string) {
  const m = pkg.manifest;
  return {
    id: m.id,
    version: m.version,
    title: localized(m.title),
    digest: hash,
    tools: m.operations.flatMap((o) => (o.tool ? [o.tool.name] : [])),
    views: m.views.map((v) => v.id),
    skills: m.skills.map((s) => s.id),
    tests: m.tests.length,
    executesOnHost: !!(m.operations.length || m.service),
  };
}
export class PackageRuntime {
  readonly store: PackageStore;
  readonly runner: PackageRunner;
  readonly ready: Promise<void>;
  private closed = false;
  // Retain identity to stop live services. Large source files and page
  // resources can be collected when no operation is holding the artifact.
  private loaded = new Map<string, { id: string; digest: string; artifact: WeakRef<Artifact> }>();
  constructor(
    base: string,
    private changed: () => void,
    reserved: readonly string[] = [],
    builtins: readonly unknown[] = packedBuiltins,
    readonly target:PackageTarget="mibo.personal",
    projectRoot?:string,
  ) {
    this.store = new PackageStore(base, new Set(reserved));
    this.runner = new PackageRunner(this.store.folder,projectRoot);
    this.store.subscribe((id) => {
      const item = this.store.get(id);
      for (const [key, cached] of this.loaded) {
        if (cached.id !== id) continue;
        if (item?.enabled && item.installId === key && item.digest === cached.digest) {
          const permitted = new Set(item.manifest.operations.filter((op) => enabledOp(item, op)).map((op) => op.id));
          this.runner.retainOperations(key, permitted);
        } else {
          void this.runner.stop(key);
          this.loaded.delete(key);
        }
      }
      this.changed();
    });
    this.ready = builtins.length || this.store.all().some((r) => r.builtin) ? this.setup(builtins) : Promise.resolve();
  }
  private async setup(builtins: readonly unknown[]) {
    const seen = new Set<string>();
    let complete = true;
    for (const bundle of builtins) {
      try {
        const {
          manifest: { id },
        } = z.object({ manifest: z.object({ id: pluginId }) }).parse(bundle);
        if (seen.has(id)) throw Error("重复的内置包：" + id);
        seen.add(id);
        const prev = this.store.get(id);
        if (
          prev?.builtin &&
          bundle &&
          typeof bundle === "object" &&
          !("compiled" in bundle) &&
          isDeepStrictEqual(project.parse(bundle), this.store.artifact(prev.digest).source)
        )
          continue;
        const a = await compileProject(bundle, false, () => this.active(),undefined,this.target);
        const hash = this.store.stage(a);
        if (hash !== prev?.digest || !prev.builtin) this.store.install(hash, prev?.revision ?? 0, undefined, true);
      } catch (e) {
        complete = false;
        console.warn("[MiBo] 内置插件加载失败", String(e));
      }
    }
    // An incomplete index does not prove that a previously installed package
    // was deliberately removed from the product.
    if (this.closed || !complete) return;
    for (const old of this.store.all())
      if (old.builtin && !seen.has(old.id)) this.store.remove(old.id, old.revision, true);
  }
  active() {
    if (this.closed) throw Error("原插件主机已关闭。");
  }
  async pause() {
    await this.runner.stopAll();
  }
  close() {
    this.closed = true;
    const stopped = this.pause();
    this.loaded.clear();
    this.store.close();
    return stopped;
  }
  artifact(item: Installation) {
    this.active();
    const cached = this.loaded.get(item.installId);
    const active = cached?.digest === item.digest ? cached.artifact.deref() : undefined;
    if (active) return active;
    const artifact = this.store.artifact(item.digest);
    this.loaded.set(item.installId, { id: item.id, artifact: new WeakRef(artifact), digest: item.digest });
    return artifact;
  }
  // Only an operation registered for this exact page can enter the host. No arbitrary RPC forwarding.
  async request(raw: unknown, auth: PackageAuthority, caller: string) {
    await this.ready;
    this.active();
    auth.check();
    const q = packageRequest.parse(raw);
    if (q.action === "directory") return this.store.directory();
    if (q.action === "admin") return this.admin(q.request, auth);
    const entry = this.store.require(q.ref);
    const m = entry.manifest,
      cmd = m.commands.find((c) => c.id === q.command);
    if (!cmd || !m.placements.some((p) => p.command === q.command && p.slot.startsWith("em.")===(this.target==="easymint.project"))) throw Error("未公开的插件入口。");
    const view = m.views.find((v) => v.id === cmd.openView);
    if (q.action === "page") {
      if (!view) throw Error("此命令没有页面。");
      return { html: this.artifact(entry).pages[view.id], digest: entry.assets[view.id] };
    }
    const op = view ? q.operation : cmd.operation;
    if (!op || (view && !view.operations.includes(op)) || (!view && q.operation)) throw Error("当前页面没有此操作。");
    auth.manage();
    // Even a cached receipt must not be retrievable by a disabled button.
    const operation = m.operations.find((o) => o.id === op);
    if (!operation || !enabledOp(entry, operation)) throw Error("操作停用或不存在。");
    return this.store.once(JSON.stringify(["page", caller, entry.installId, q.requestId]), q, () =>
      this.execute(q.ref, op, q.input, auth),
    );
  }
  async execute(target: PackageRef, id: string, args: unknown, auth: PackageAuthority) {
    const check = () => {
      this.active();
      auth.signal?.throwIfAborted();
      auth.check();
      auth.manage();
      const current = this.store.require(target);
      const op = current.manifest.operations.find((op) => op.id === id);
      if (!op || !enabledOp(current, op)) throw Error("操作停用或不存在。");
      return current;
    };
    const entry = check();
    const artifact = this.artifact(entry);
    const op = artifact.manifest.operations.find((op) => op.id === id)!;
    try {
      const value = await this.runner.run(entry.installId, artifact, op, args, check, auth.signal,auth.progress,auth.owner);
      this.store.record(entry.id, "executed", op.id);
      return value;
    } catch (e) {
      if (!this.closed) this.store.record(entry.id, "failed", op.id + " " + String(e));
      throw e;
    }
  }
  groups(c: Modes): PluginSettings["groups"] {
    return this.store.all().map((item) => ({
      id: item.id,
      source: item.builtin ? ("builtin" as const) : ("package" as const),
      title: localized(item.manifest.title),
      available: true,
      enabled: item.enabled,
      mode: item.mode ?? item.manifest.defaultMode ?? "deferred",
      pack: {
        revision: item.revision,
        installId: item.installId,
        version: item.version,
        versions: this.store.versions(item.id),
        running: this.runner.running(item.installId),
        views: item.manifest.views.length,
      },
      tools: item.manifest.operations.flatMap((op) =>
        op.tool
          ? [
              {
                name: op.tool.name,
                title: op.tool.title ? localized(op.tool.title) : op.tool.name,
                parameters: inputs(op),
                description: op.tool.description,
                enabled: item.rules[op.tool.name]?.enabled !== false,
                mode: item.rules[op.tool.name]?.mode ?? op.tool.mode ?? "inherit",
                effective: this.store.hostOwns(op.tool.name) ? "hidden" : toolMode(item, op, c),
              },
            ]
          : [],
      ),
    }));
  }
  private featureEntries(manifest: Artifact["manifest"]) {
    if (this.target !== "mibo.personal") return {};
    return { featureCommands: manifest.placements.filter(p => p.slot === "mibo.features").map(p => p.command) };
  }
  private async build(project: unknown, dependencies: boolean, guard: () => void, signal?: AbortSignal) {
    try {
      const built = await compileProject(project, dependencies, guard, signal,this.target);
      guard();
      const hash = this.store.stage(built);
      this.store.record(built.manifest.id, "build", hash);
      return { ...candidate(built, hash), ...this.featureEntries(built.manifest) };
    } catch (error) {
      const parsed = z.object({ manifest: z.object({ id: pluginId }) }).safeParse(project);
      if (!this.closed && parsed.success) this.store.record(parsed.data.manifest.id, "build-error", String(error));
      throw error;
    }
  }
  private async test(hash: string, guard: () => void, signal?: AbortSignal) {
    const a = this.store.artifact(hash);
    const results: unknown[] = [];
    const id = randomUUID();
    try {
      for (const test of a.manifest.tests) {
        const op = a.manifest.operations.find((o) => o.id === test.operation)!;
        const actual = await this.runner.run(id, a, op, test.input, guard, signal);
        if (!isDeepStrictEqual(actual, test.expected))
          throw Error("样例不一致：" + JSON.stringify({ operation: op.id, actual, expected: test.expected }));
        results.push(op.id);
      }
      guard();
      this.store.record(a.manifest.id, "test", JSON.stringify(results));
      return { passed: results.length, operations: results, digest: hash };
    } catch (error) {
      if (!this.closed) this.store.record(a.manifest.id, "test-error", String(error));
      throw error;
    } finally {
      await this.runner.stop(id);
      await rm(path.join(this.store.folder, "data", id), { recursive: true, force: true });
    }
  }
  async admin(raw: unknown, auth: PackageAuthority) {
    const guard = () => {
      this.active();
      auth.signal?.throwIfAborted();
      auth.check();
      auth.manage();
    };
    await this.ready;
    guard();
    const q = commands.parse(raw);
    const get = (id: string) => {
      const item = this.store.get(id);
      if (!item) throw Error("找不到插件：" + id);
      return item;
    };
    switch (q.action) {
      case "environment":
        return environment();
      case "slots":
        return {
          protocol: 1,
          slots: this.target==="easymint.project"?projectSlots:packageSlots,
          icons: packageIcons,
          bridge: [
            "ready",
            "context",
            "online",
            "locale",
            "dark",
            "call",
            "onChange",
            "onBack",
            "close",
            "ui.el",
            "ui.mount",
          ],
        };
      case "list":
        return this.store
          .all()
          .map(describe)
          .filter((v) => !q.query || [v.id, v.title].some((s) => s.toLowerCase().includes(q.query!.toLowerCase())));
      case "inspect": {
        const item = get(q.id);
        return {
          ...projection(item),
          service: !!item.manifest.service,
          dataFormat: item.dataFormat,
          operations: item.manifest.operations.map((o) => o.id),
          tools: item.manifest.operations.flatMap((op) =>
            op.tool
              ? [
                  {
                    name: op.tool.name,
                    operation: op.id,
                    enabled: item.rules[op.tool.name]?.enabled !== false,
                    mode: item.rules[op.tool.name]?.mode ?? op.tool.mode ?? "inherit",
                  },
                ]
              : [],
          ),
          mode: item.mode ?? item.manifest.defaultMode ?? "deferred",
          versions: this.store.versions(q.id),
          skills: item.skills.map((s) => s.id),
          running: this.runner.running(item.installId),
        };
      }
      case "service": {
        const item = get(q.id);
        const check = () => {
          guard();
          if (q.revision !== item.revision) throw Error("插件修订已变化。");
          this.store.require(item);
        };
        check();
        const status = await this.runner.service(item.installId, this.artifact(item), q.state, check, auth.signal,auth.owner);
        check();
        this.store.record(item.id, "service", q.state);
        return status;
      }
      case "logs":
        return this.store.logs(q.id, q.limit, q.offset);
      case "read": {
        const d = q.installed
          ? { revision: get(q.id).revision, project: this.artifact(get(q.id)).source }
          : this.store.draft(q.id);
        return {
          id: q.id,
          revision: d.revision,
          manifest: d.project.manifest,
          paths: Object.keys(d.project.files),
          files:
            q.files &&
            Object.fromEntries(
              q.files.map((name) => {
                if (!Object.hasOwn(d.project.files, name)) throw Error("文件不存在：" + name);
                return [name, d.project.files[name]];
              }),
            ),
        };
      }
      case "write": {
        const base = q.baseDigest
          ? this.store.artifact(q.baseDigest).source
          : q.revision
            ? this.store.draft(q.id).project
            : undefined;
        if (base && base.manifest.id !== q.id) throw Error("项目引用不属于这个插件。");
        const m = q.manifest ?? base?.manifest;
        if (!m || m.id !== q.id) throw Error("新项目需要相同 id 的 manifest。");
        checkTarget(m,this.target);
        const files = { ...base?.files, ...q.files };
        for (const rel of q.remove ?? []) delete files[rel];
        return this.store.writeDraft({ manifest: m, files }, q.revision);
      }
      case "build": {
        const draft = this.store.draft(q.id);
        if (draft.revision !== q.revision) throw Error("草稿已更新，请重新读取。");
        return this.build(draft.project, q.dependencies, guard, auth.signal);
      }
      case "test":
        return this.test(q.digest, guard, auth.signal);
      case "import": {
        const unpacked = typeof q.bundle === "string" ? JSON.parse(q.bundle) : q.bundle;
        return this.build(unpacked, q.dependencies, guard, auth.signal);
      }
      case "export":
        return portable(this.artifact(get(q.id)));
      case "install": {
        const item = this.store.install(q.digest, q.revision, q.enabled);
        return { ...describe(item), digest: item.digest, ...this.featureEntries(item.manifest) };
      }
      case "rollback":
        return describe(this.store.rollback(q.id, q.revision, q.version));
      case "remove":
        return this.store.remove(q.id, q.revision);
      case "configure":
        return describe(this.store.edit(q.id, q.revision, q));
    }
  }
}
