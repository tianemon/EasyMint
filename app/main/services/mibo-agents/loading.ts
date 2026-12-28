import { z } from "zod";
import { contractStamp, type PackageRuntime } from "../mibo-packages/runtime";
import { operationMode, enabledOp } from "../mibo-packages/store";
import type { AgentSession, ToolDefinition } from "../pi-sdk";
import type { DialogueStore } from "./store";
import type { ModeChoice, LoadingMode, PluginSettings, PluginGroup } from "../../../shared/mibo-plugins";
import type { MiBoModule } from "./catalog";
import { cliParameters } from "./cli";
import { localEntries, editLocal, localVersions } from "./registry";
const mode = z.enum(["direct", "model-only", "codemode", "deferred"]);
const choice = z.enum([...mode.options, "inherit"]);
const change = z.union([
  z.strictObject({
    scope: z.literal("settings"),
    defaultMode: mode.optional(),
    search: z.boolean().optional(),
    code: z.boolean().optional(),
  }),
  z.strictObject({
    scope: z.enum(["plugin", "tool"]),
    plugin: z.string().min(1),
    name: z.string().optional(),
    enabled: z.boolean().optional(),
    mode: choice.optional(),
  }),
  z.strictObject({
    scope: z.enum(["remove", "rollback"]),
    name: z.string(),
    revision: z.int().positive(),
    version: z.int().positive().optional(),
  }),
]);
export const pluginRequest = z.strictObject({
  instanceId: z.uuid(),
  generation: z.uuid().optional(),
  revision: z.int().nonnegative().optional(),
  change: change.optional(),
  packageRevision: z.int().nonnegative().optional(),
});
type Rule = { mode?: ModeChoice; enabled?: boolean; epoch?: number };
type Config = {
  revision: number;
  defaultMode: LoadingMode;
  search: boolean;
  searchSet?: boolean;
  code: boolean;
  rules: Record<string, Rule>;
};
// Only the personal conversation has the complete discovery and script
// capabilities. Restricted workers keep their previous defaults.
const initial = (personal = false): Config => ({
  revision: 0,
  defaultMode: "direct",
  search: personal,
  code: personal,
  rules: {},
});
// Read-only collections can be filtered and aggregated inside a single SDK script.
// Keep ordinary file access, writes, web search and fetching directly callable.
const collections = new Set(["ledger_query", "ledger_summary"]);
const onDemand = new Set([
  "em_project",
  "journal_propose",
  "read_proposal",
  "office_workbook",
  "ledger_export",
  "ledger_template",
  "generate_image",
  "list_image_models",
  "validate_tool",
]);
const key = (id: string, name?: string) => JSON.stringify([id, name]);
const config = (
  db: import("node:sqlite").DatabaseSync,
  personal: boolean,
  schema: "main" | "related" = "main",
): Config => {
  const raw = db.prepare(`SELECT data FROM ${schema}.plugin_loading WHERE id=1`).get()?.data;
  return raw ? JSON.parse(String(raw)) : initial(personal);
};
function resolve(c: Config, id: string, name: string, enabled = true) {
  const group = c.rules[key(id)],
    item = c.rules[key(id, name)];
  const selected =
    item?.mode && item.mode !== "inherit"
      ? item.mode
      : group?.mode && group.mode !== "inherit"
        ? group.mode
        : c.defaultMode;
  const on =
    enabled &&
    group?.enabled !== false &&
    item?.enabled !== false &&
    (selected !== "deferred" || c.search) &&
    (selected !== "codemode" || c.code);
  return {
    mode: item?.mode ?? ("inherit" as ModeChoice),
    enabled: enabled && item?.enabled !== false,
    effective: on ? selected : ("hidden" as const),
    stamp: JSON.stringify([
      selected,
      item?.epoch,
      item?.mode && item.mode !== "inherit"
        ? null
        : group?.mode && group.mode !== "inherit"
          ? group.epoch
          : c.rules[key("*")]?.epoch,
    ]),
  };
}
export class PluginLoading {
  private opening?: Config;
  constructor(
    readonly store: DialogueStore,
    readonly extensions: readonly MiBoModule[] = [],
    readonly packages?: PackageRuntime,
  ) {}
  defaults() {
    return initial(!!this.packages);
  }
  // Search is a loading preference, not a feature switch. If the user turns
  // it off, the original built-ins remain directly accessible.
  applyBuiltins(tools: ToolDefinition[], owners: ReadonlyMap<string, string>) {
    const c = (this.opening ??= this.read());
    for (const t of tools) {
      if (t.exposure && t.exposure !== "direct") continue;
      if (this.extensions.some((m) => m.id === owners.get(t.name))) continue;
      if (collections.has(t.name) && c.code) t.exposure = "codemode";
      else if (onDemand.has(t.name) && c.search) t.exposure = "deferred";
    }
  }
  read() {
    const c = this.store.exists() ? this.store.use((db) => config(db, !!this.packages)) : this.defaults();
    // Installed package tools are discoverable on demand unless the user explicitly turns search off.
    if (
      !c.search &&
      !c.searchSet &&
      this.packages?.store
        .all()
        .some((item) =>
          item.manifest.operations.some(
            (op) =>
              op.tool &&
              !this.packages?.store.hostOwns(op.tool.name) &&
              enabledOp(item, op) &&
              operationMode(item, op, c.defaultMode) === "deferred",
          ),
        )
    )
      c.search = true;
    return c;
  }
  // No implicit downgrade to direct exposure. Selecting a mode also installs
  // its native discovery entry. Turning off the entry suspends dependents.
  update(req: z.output<typeof pluginRequest>, groups: PluginGroup[]) {
    const a = req.change;
    if (!a) return;
    if (req.generation !== this.store.main) throw Error("MiBo 对话已切换，请刷新。");
    if ("plugin" in a) {
      const g = groups.find((v) => v.id === a.plugin && v.source === "package");
      if (g?.pack && this.packages) {
        if (req.packageRevision !== this.packages.store.revision() || req.revision !== this.read().revision)
          throw Error("插件设置已更新，请刷新。");
        if (a.scope === "tool" ? !g.tools.some((t) => t.name === a.name) : a.name !== undefined)
          throw Error("需要正确的工具名。");
        const catalog = this.packages.store;
        const revision = g.pack.revision;
        if (a.mode === "deferred" || a.mode === "codemode") {
          // Open through DialogueStore to validate and initialize the correct
          // generation, then commit both files in the catalog transaction.
          this.store.use(() =>
            catalog.edit(a.plugin, revision, a, {
              file: this.store.file,
              write(db) {
                const c = config(db, true, "related");
                if (req.revision !== c.revision) throw Error("插件设置已更新，请刷新。");
                c.revision++;
                if (a.mode === "deferred") c.search = true;
                else c.code = true;
                db.prepare("INSERT OR REPLACE INTO related.plugin_loading VALUES(1,?)").run(JSON.stringify(c));
              },
            }),
          );
        } else catalog.edit(a.plugin, revision, a);
        return;
      }
    }
    this.store.use((db) => {
      const c = config(db, !!this.packages);
      if (req.revision !== c.revision) throw Error("插件设置已更新，请刷新。");
      c.revision++;
      if (a.scope === "settings") {
        if (a.defaultMode && c.defaultMode !== a.defaultMode) {
          c.defaultMode = a.defaultMode;
          c.rules[key("*")] = { epoch: c.revision };
        }
        if (a.search !== undefined) {
          c.search = a.search;
          c.searchSet = true;
        }
        if (a.code !== undefined) c.code = a.code;
      } else if ("plugin" in a) {
        const group = groups.find((g) => g.id === a.plugin && g.source !== "builtin");
        const item = group?.tools.find((t) => t.name === a.name);
        if (!group || (a.scope === "tool" ? !item : a.name !== undefined)) throw Error("找不到可配置的插件或工具。");
        const k = key(a.plugin, a.name);
        const r = (c.rules[k] ??= {});
        if (a.mode !== undefined && a.mode !== (r.mode ?? "inherit")) {
          r.mode = a.mode;
          r.epoch = c.revision;
        }
        if (a.enabled !== undefined) {
          if (group.source === "extension" && !a.name)
            db.prepare("INSERT OR REPLACE INTO module_states VALUES (?,?)").run(a.plugin, Number(a.enabled));
          else if (group.source === "local" && item) editLocal(db, item.name, item.revision!, { enabled: a.enabled });
          else r.enabled = a.enabled;
          r.epoch = c.revision;
        }
      } else {
        editLocal(db, a.name, a.revision, { action: a.scope, version: a.version });
        if (a.scope === "remove") delete c.rules[key("local", a.name)];
      }
      const selected = "mode" in a ? a.mode : a.scope === "settings" ? a.defaultMode : undefined;
      if (selected === "deferred") c.search = true;
      if (selected === "codemode") c.code = true;
      db.prepare("INSERT OR REPLACE INTO plugin_loading VALUES(1,?)").run(JSON.stringify(c));
    }, true);
  }
  inspect(
    tools: ToolDefinition[],
    owners: ReadonlyMap<string, string>,
    extra: Map<string, ToolDefinition[]>,
  ): PluginSettings {
    for (const definitions of extra.values()) this.packages?.store.reserveTools(definitions.map((t) => t.name));
    const c = this.read();
    const group = (id: string, title: string, source: PluginGroup["source"], enabled = true): PluginGroup => ({
      id,
      title,
      source,
      available: true,
      mode: c.rules[key(id)]?.mode ?? "inherit",
      enabled: enabled && c.rules[key(id)]?.enabled !== false,
      tools: [],
    });
    const builtin = group("builtin", "内置工具", "builtin"),
      local = group("local", "MiBo 自建", "local");
    const groups = [
      local,
      ...this.extensions.map((m) => {
        const g = group(m.id, m.title ?? m.id, "extension", this.store.moduleEnabled(m.id, m.defaultEnabled));
        g.available = !m.installed || m.installed();
        for (const t of extra.get(m.id) ?? []) {
          const r = resolve(c, m.id, t.name);
          g.tools.push({
            name: t.name,
            title: t.label,
            description: t.description,
            parameters: t.parameters,
            mode: r.mode,
            enabled: r.enabled,
            effective:
              g.enabled && g.available && t.exposure !== "hidden"
                ? t.exposure === "model-only" && r.effective !== "hidden"
                  ? "model-only"
                  : r.effective
                : "hidden",
          });
        }
        return g;
      }),
    ];
    for (const t of tools) {
      if (groups.some((g) => g.id === owners.get(t.name))) continue;
      builtin.tools.push({
        name: t.name,
        title: t.label,
        description: t.description,
        parameters: t.parameters,
        mode: t.exposure && t.exposure !== "hidden" ? t.exposure : "direct",
        enabled: true,
        effective: t.exposure ?? "direct",
      });
    }
    if (this.store.exists())
      this.store.use((db) => {
        for (const row of localEntries(db)) {
          const d = row.definition,
            r = resolve(c, "local", d.name, row.enabled);
          local.tools.push({
            name: d.name,
            title: d.name,
            description: d.description,
            parameters: d.cli ? cliParameters(d.cli) : { text: "string", steps: d.steps },
            revision: row.revision,
            versions: localVersions(db, d.name),
            mode: r.mode,
            enabled: r.enabled,
            effective: r.effective,
          });
        }
      });
    return {
      generation: this.store.main,
      revision: c.revision,
      defaultMode: c.defaultMode,
      search: c.search,
      code: c.code,
      groups: [...groups, ...(this.packages?.groups(c) ?? []), builtin],
      ...(this.packages
        ? { packageRevision: this.packages.store.revision(), directory: this.packages.store.directory() }
        : {}),
    };
  }
  exposure(id: string, name: string, enabled = true) {
    return resolve((this.opening ??= this.read()), id, name, enabled).effective;
  }
  wrap(id: string, t: ToolDefinition): ToolDefinition {
    const chosen = this.exposure(id, t.name);
    const exposure =
      t.exposure === "hidden" ? "hidden" : t.exposure === "model-only" && chosen !== "hidden" ? "model-only" : chosen;
    return {
      ...t,
      exposure,
      execute: (...args: Parameters<ToolDefinition["execute"]>) => {
        if (exposure === "hidden") throw Error("工具已停用。");
        this.assert(id, t.name, chosen);
        return t.execute(...args);
      },
    };
  }
  assert(id: string, name: string, expected: string) {
    const c = this.read(),
      mode = resolve(c, id, name).effective;
    if (
      mode === "hidden" ||
      mode !== expected ||
      (mode === "deferred" && !c.search) ||
      (mode === "codemode" && !c.code)
    )
      throw Error("插件设置已变化或所需入口已停用。");
  }
  private toggleDiscovery?: (active: boolean) => void;
  updateDiscovery(config: Config) {
    this.toggleDiscovery?.(config.search);
  }
  async prepare(owners: ReadonlyMap<string, string>) {
    const c = (this.opening ??= this.read());
    const factories: import("@earendil-works/pi-coding-agent").ExtensionFactory[] = [];
    const names: string[] = [];
    if (c.search || c.code || this.packages) {
      const sdk = await import("@earendil-works/pi-coding-agent");
      if (c.search || this.packages) {
        names.push("tool_search");
        const search = sdk.createToolSearchExtension();
        factories.push(async (pi) => {
          let registered = c.search;
          if (c.search) await search(pi);
          this.toggleDiscovery = (on) => {
            if (on && !registered) {
              search(pi);
              registered = true;
            }
            const names = pi.getActiveTools();
            if (on && !names.includes("tool_search")) pi.setActiveTools([...names, "tool_search"]);
            if (!on && names.includes("tool_search")) pi.setActiveTools(names.filter((n) => n !== "tool_search"));
          };
        });
      }
      if (c.code) {
        names.push("codemode");
        factories.push(sdk.createCodemodeExtension({ mode: "on", models: false, inlineBudget: 0 }));
      }
    }
    // Use the SDK branch as the source of truth. Only the mode stamps of
    // actual search hits are journal metadata, never model-facing prompt text.
    const marker = "mibo-loaded-modes";
    const remembered: Record<string, string> = Object.create(null);
    // Discovery can change within the session, e.g. after installing a package.
    // Re-read once per search or restore, never once per tool or across actions.
    const stampReader = () => {
      let modes: Config | undefined;
      return (name: string) => {
        const owner = owners.get(name) ?? "local";
        if ((onDemand.has(name) || collections.has(name)) && !this.extensions.some((m) => m.id === owner))
          return "builtin:" + name;
        const item = this.packages?.store.get(owner);
        const op = item?.manifest.operations.find((o) => o.tool?.name === name);
        if (!item || !op) return resolve(c, owner, name).stamp;
        modes ??= { ...c, search: this.read().search };
        return contractStamp(item, op, modes);
      };
    };
    if (factories.length) {
      const bind = factories[0];
      factories[0] = async (pi) => {
        await bind(pi);
        pi.on("tool_result", (event) => {
          if (event.toolName !== "tool_search" || event.isError) return;
          const active = new Set(pi.getActiveTools());
          const next: Record<string, string> = Object.create(null);
          const stamp = stampReader();
          for (const t of pi.getAllTools()) {
            if (active.has(t.name) && (t.exposure === "deferred" || t.exposure === "codemode"))
              next[t.name] = stamp(t.name);
          }
          if (JSON.stringify(next) !== JSON.stringify(remembered)) {
            pi.appendEntry(marker, next);
            for (const name of Object.keys(remembered)) delete remembered[name];
            Object.assign(remembered, next);
          }
        });
        pi.on("tool_call", (event) => {
          if (event.toolName !== "codemode" && event.toolName !== "tool_search") return;
          const live = this.read();
          if (!(event.toolName === "codemode" ? live.code : live.search))
            return { block: true, reason: "该入口已关闭。" };
        });
      };
    }
    return {
      factories,
      names,
      restore: async (s: AgentSession) => {
        if (!s.getAllTools || !s.setActiveToolsByName) return;
        const all = s.getAllTools();
        const delayed = all.filter((t) => t.exposure === "deferred" || t.exposure === "codemode");
        if (!delayed.length) return;
        const branch = s.sessionManager.getBranch();
        const prior = branch.filter((e) => e.type === "custom" && e.customType === marker).at(-1);
        const previous = prior?.type === "custom" ? (prior.data as Record<string, string>) : undefined;
        const delayedNames = new Set(delayed.map((t) => t.name));
        const stamp = stampReader();
        const { getCurrentTools } = await import("@earendil-works/pi-ai");
        const last = getCurrentTools(
          branch.flatMap((e) => (e.type === "message" && e.message.role === "system" ? [e.message] : [])),
        );
        const active = s.getActiveToolNames().filter((n) => !delayedNames.has(n));
        for (const { name } of last) {
          if (!delayedNames.has(name) || !previous?.[name] || previous[name] !== stamp(name)) continue;
          active.push(name);
          remembered[name] = previous[name];
        }
        if (JSON.stringify(active) !== JSON.stringify(s.getActiveToolNames())) s.setActiveToolsByName(active);
      },
    };
  }
}
