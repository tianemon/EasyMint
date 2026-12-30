import { appEventBus } from "../app-event-bus";
import { projectLines, testKit } from "./builtins";
import path from "node:path";
import { existsSync } from "node:fs";
import { resolveHome } from "../../utils/paths";
import { z } from "zod";
import {
  projectSlots,
  type ProjectDirectoryView,
  type ProjectEntry,
  type ToolRow,
} from "../../../shared/project-plugins";
import { packageRef } from "../../../shared/mibo-package";
import { PackageRuntime, toolMode, type PackageAuthority } from "../mibo-packages/runtime";
import { digest, localized, pluginId, relative } from "../mibo-packages/schema";
import { bindProjectDirectory, sameProjectDirectory } from "../project-directory";
import type { Store } from "../store";
import { CardStore, cardRequest } from "./cards";
import { componentId } from "./components";

export const config = { defaultMode: "deferred" as const, search: true, code: true };
type Context = Pick<Store, "getProjects" | "getDataDir">;
const hosts = new Map<string, ProjectPlugins>();
const listeners = new Set<(project: string, uiId?: string) => void>();
export function onProjectPluginsChanged(fn: (project: string, uiId?: string) => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
export async function revokeProjectExecutions(sessions: Iterable<string>) {
  const ids = new Set(sessions);
  await Promise.all([...hosts.values()].map((host) => host.revoke(ids)));
}
export async function closeProjectPlugins() {
  const values = [...hosts.values()];
  hosts.clear();
  await Promise.all(values.map((host) => host.close()));
}
function workspace(store: Context, root: string) {
  const key = path.resolve(resolveHome(root));
  const project = store.getProjects().find((p) => path.resolve(resolveHome(p.path)) === key);
  if (!project) throw Error("项目未登记");
  const target = bindProjectDirectory(key);
  const id = digest(JSON.stringify([project.id, target.cwd, target.directoryId]));
  const base = path.join(store.getDataDir(), "project-plugins", id);
  return { key, project, target, base };
}

// The pinned project menu points at the session card. Only a completed
// deletion retires its state. Closing a tab or archiving a session does not.
export async function forgetProjectChat(store: Context, root: string, sessionId: string) {
  const pathKey = path.resolve(resolveHome(root));
  if (!existsSync(pathKey) || !store.getProjects().some((p) => path.resolve(resolveHome(p.path)) === pathKey))
    return;
  const { base } = workspace(store, root);
  if (
    !hosts.has(base) &&
    !existsSync(path.join(base, "cards.sqlite")) &&
    !existsSync(path.join(base, "plugins", "catalog.sqlite"))
  )
    return;
  const host = projectPlugins(store, root);
  await host.packages.ready;
  await host.revoke(new Set([sessionId]));
  host.check();
  host.cards.deleteSession(sessionId);
  for (const scope of ["ui", "render", "agent"]) host.packages.store.forgetReceipts([scope, sessionId]);
  host.notify();
}

export function projectPlugins(store: Context, root: string) {
  const { key, project, target, base } = workspace(store, root);
  const cached = hosts.get(base);
  if (cached) return cached;
  const host = new ProjectPlugins(
    base,
    key,
    () => {
      if (
        !store.getProjects().some((p) => p.id === project.id && path.resolve(resolveHome(p.path)) === key) ||
        !sameProjectDirectory(target, bindProjectDirectory(key))
      )
        throw Error("项目已切换或工作目录已更换");
    },
    [projectLines, testKit],
  );
  hosts.set(base, host);
  return host;
}
export class ProjectPlugins {
  readonly packages: PackageRuntime;
  readonly cards: CardStore;
  readonly sessions = new Map<string, () => ToolRow[]>();
  private busy = new Set<{ owner?: string; controller: AbortController; finished: Promise<void> }>();
  private closed = false;
  readonly check: () => void;
  constructor(
    base: string,
    readonly root: string,
    guard: () => void,
    builtins: readonly unknown[] = [],
  ) {
    this.check = () => {
      if (this.closed) throw Error("项目插件已关闭");
      guard();
    };
    this.packages = new PackageRuntime(base, () => this.notify(), [], builtins, "easymint.project", root);
    this.cards = new CardStore(base, this.packages, (id, sessionId) => {
      this.notify(id);
      appEventBus.publish("session:card-changed", { sessionId, uiId: id });
    });
  }
  notify(uiId?: string) {
    for (const fn of listeners) fn(this.root, uiId);
  }
  async close() {
    if (this.closed) return;
    this.closed = true;
    await this.revoke();
    this.sessions.clear();
    this.cards.close();
    await this.packages.close();
  }
  async revoke(ids?: ReadonlySet<string>) {
    const pending = [...this.busy].filter((job) => !ids || (job.owner && ids.has(job.owner)));
    for (const job of pending) job.controller.abort();
    await Promise.all([...pending.map((job) => job.finished), this.packages.runner.stopOwned(ids)]);
  }
  async run<T>(owner: string | undefined, auth: PackageAuthority, work: (scope: PackageAuthority) => Promise<T>) {
    const controller = new AbortController();
    const signal = auth.signal ? AbortSignal.any([auth.signal, controller.signal]) : controller.signal;
    const check = () => {
      signal.throwIfAborted();
      this.check();
      auth.check();
    };
    check();
    let finish!: () => void;
    const job = {
      owner,
      controller,
      finished: new Promise<void>((done) => {
        finish = done;
      }),
    };
    this.busy.add(job);
    try {
      const result = await work({
        check,
        manage: () => {
          check();
          auth.manage();
        },
        signal,
        owner,
      });
      check();
      return result;
    } finally {
      this.busy.delete(job);
      finish();
    }
  }
  directory(sessionId?: string, compact = false): ProjectDirectoryView {
    this.check();
    const entries: ProjectEntry[] = this.packages.store.all().map((row) => {
      const m = row.manifest;
      return {
        ...packageRef(row),
        title: localized(m.title),
        version: m.version,
        enabled: row.enabled,
        builtin: row.builtin,
        mode: row.mode ?? m.defaultMode ?? "deferred",
        versions: compact ? [] : this.packages.store.versions(row.id),
        tools: compact
          ? []
          : m.operations.flatMap((op) =>
              op.tool
                ? [
                    {
                      name: op.tool.name,
                      title: op.tool.title ? localized(op.tool.title) : op.tool.name,
                      description: op.tool.description,
                      enabled: row.rules[op.tool.name]?.enabled !== false,
                      mode: row.rules[op.tool.name]?.mode ?? op.tool.mode ?? "inherit",
                      effective: toolMode(row, op, config),
                    },
                  ]
                : [],
            ),
        components: compact ? [] : (m.components?.map((c) => componentId(row.id, c)) ?? []),
        skills: row.skills.map((s) => s.name),
        placements: m.placements.flatMap((p) => {
          const slot = projectSlots.find((v) => v === p.slot);
          const cmd = m.commands.find((c) => c.id === p.command);
          if (!slot || !cmd) return [];
          const op = m.operations.find((o) => o.id === cmd.operation);
          if (op?.tool && row.rules[op.tool.name]?.enabled === false) return [];
          return [
            {
              slot,
              command: p.command,
              title: localized(p.title ?? cmd.title ?? m.title),
              icon: p.icon,
              view: cmd.openView,
            },
          ];
        }),
      };
    });
    const live = sessionId ? this.sessions.get(sessionId) : [...this.sessions.values()].at(-1);
    return { entries, tools: compact ? [] : (live?.() ?? []), pins: this.cards.pins() };
  }
  skill(input: unknown) {
    const q = z
      .strictObject({ id: pluginId.optional(), skill: z.string().optional(), file: relative.optional() })
      .parse(input);
    const rows = this.packages.store.all().filter((r) => r.enabled && (!q.id || q.id === r.id));
    if (!q.skill)
      return rows.flatMap((r) =>
        r.skills.map((s) => ({ plugin: r.id, id: s.id, name: s.name, description: s.description })),
      );
    const r = rows.find((r) => r.id === q.id),
      skill = r?.skills.find((s) => s.id === q.skill);
    if (!skill || !r) throw Error("未找到已启用的插件技能");
    const base = path.posix.dirname(skill.entry) + "/",
      files = this.packages.artifact(r).source.files;
    const file = q.file ? base + q.file : skill.entry;
    if (!Object.hasOwn(files, file)) throw Error("技能文件不存在");
    return {
      file,
      content: files[file],
      files: Object.keys(files)
        .filter((k) => k.startsWith(base))
        .map((k) => k.slice(base.length)),
    };
  }
  async request(raw: unknown, auth: PackageAuthority, sessionId?: string) {
    auth.check();
    this.check();
    const req = z.looseObject({ action: z.string() }).parse(raw);
    await this.packages.ready;
    auth.check();
    this.check();
    if (req.action === "directory") return this.directory(sessionId, req.compact === true);
    if (req.action === "skill") return this.skill(req.input);
    return this.run(sessionId, auth, async (scope) => {
      const card = cardRequest.safeParse(req);
      if (card.success) {
        if (!sessionId) throw Error("请选择原项目会话");
        const result = await this.cards.request(sessionId, card.data, scope);
        if (card.data.action === "pin") this.notify();
        return result;
      }
      return await this.packages.request(req, scope, sessionId ?? "project-window");
    });
  }
  async registerCli(raw: unknown, auth: PackageAuthority) {
    const q = z
      .strictObject({
        id: pluginId,
        title: z.string(),
        description: z.string(),
        cli: z.record(z.string(), z.unknown()),
        revision: z.int().nonnegative().default(0),
        version: z.string().default("1.0.0"),
        mode: z.string().default("direct"),
      })
      .parse(raw);
    const tool = "ext_" + q.id.replaceAll("-", "_");
    const bundle = {
      manifest: {
        schema: 1,
        id: q.id,
        title: q.title,
        version: q.version,
        targets: ["easymint.project"],
        defaultMode: q.mode,
        operations: [{ id: "run", cli: q.cli, tool: { name: tool, title: q.title, description: q.description } }],
      },
      files: {},
    };
    const build = (await this.packages.admin({ action: "import", bundle }, auth)) as { digest: string };
    const result = await this.packages.admin(
      { action: "install", revision: q.revision, digest: build.digest },
      auth,
    );
    return { tool, result };
  }
}
