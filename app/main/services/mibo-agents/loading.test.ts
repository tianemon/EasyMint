import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { compileProject } from "../mibo-packages/build";
import { lists } from "../mibo-packages/examples";
import { contractStamp, PackageRuntime } from "../mibo-packages/runtime";
import type { AgentSession } from "../pi-sdk";
import { DialogueStore } from "./store";
import { PluginLoading } from "./loading";

let home: string, host: PackageRuntime, rooms: DialogueStore, loading: PluginLoading;
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "mibo-loading-"));
  host = new PackageRuntime(home, vi.fn());
  await host.ready;
  const artifact = await compileProject(lists, false, () => {});
  host.store.install(host.store.stage(artifact), 0);
  rooms = new DialogueStore(home, randomUUID());
  loading = new PluginLoading(rooms, [], host);
});
afterEach(async () => {
  await host.close();
  rmSync(home, { recursive: true, force: true });
});

it.each(["catalog", "conversation"])("leaves both loading settings intact on a %s write failure", (failure) => {
  const inspect = () => loading.inspect([], new Map(), new Map());
  const instanceId = randomUUID();
  const generation = rooms.main;
  loading.update({ instanceId, generation, revision: 0, change: { scope: "settings", search: false } }, []);
  const before = inspect();
  const change = () =>
    loading.update(
      {
        instanceId,
        generation,
        revision: before.revision,
        packageRevision: before.packageRevision,
        change: { scope: "plugin", plugin: lists.manifest.id, mode: "deferred" },
      },
      before.groups,
    );
  const catalog = failure === "catalog";
  const db = new DatabaseSync(catalog ? join(host.store.folder, "catalog.sqlite") : rooms.file);
  try {
    const target = catalog ? "active" : "plugin_loading";
    db.exec(`CREATE TRIGGER fail_write BEFORE INSERT ON ${target} BEGIN SELECT RAISE(ABORT, 'cannot persist'); END`);
    expect(change).toThrow("cannot persist");
    expect(inspect()).toEqual(before);
    db.exec("DROP TRIGGER fail_write");
    const observed: boolean[] = [];
    const unsubscribe = host.store.subscribe(() => observed.push(loading.read().search));
    try {
      change();
      expect(observed).toEqual([true]);
      expect(inspect()).toMatchObject({ search: true, revision: before.revision + 1 });
    } finally {
      unsubscribe();
    }
  } finally {
    db.close();
  }
});

it("reads plugin settings at most once per session restore, independent of the number of discovered tools", async () => {
  const config = loading.read();
  const pack = host.store.get(lists.manifest.id)!;
  const tools = pack.manifest.operations
    .filter((o) => o.tool)
    .map((op) => ({
      name: op.tool!.name,
      exposure: "deferred",
      stamp: contractStamp(pack, op, config),
    }));
  expect(tools.length).toBeGreaterThan(1);
  const api = await loading.prepare(new Map(tools.map((t) => [t.name, pack.id])));
  const setActiveToolsByName = vi.fn();
  const restore = () =>
    api.restore({
      getAllTools: () => tools,
      getActiveToolNames: () => ["tool_search"],
      setActiveToolsByName,
      sessionManager: {
        getBranch: () => [
          { type: "message", message: { role: "system", toolsAdded: tools } },
          {
            type: "custom",
            customType: "mibo-loaded-modes",
            data: Object.fromEntries(tools.map((t) => [t.name, t.stamp])),
          },
        ],
      },
    } as unknown as AgentSession);
  const reads = vi.spyOn(loading, "read");
  await restore();
  expect(setActiveToolsByName).toHaveBeenCalledWith(["tool_search", ...tools.map((t) => t.name)]);
  expect(reads.mock.calls.length).toBeLessThanOrEqual(1);
  loading.update(
    { instanceId: randomUUID(), generation: rooms.main, revision: 0, change: { scope: "settings", search: false } },
    [],
  );
  setActiveToolsByName.mockClear();
  await restore();
  expect(setActiveToolsByName).not.toHaveBeenCalled();
});

it("keeps basic operations direct and only moves aggregate reads into an available code mode",async()=>{
  const definitions=["web_search","web_fetch","library_list","library_search","library_save","ledger_add","ledger_query","ledger_summary","ledger_export"];
  function policy(){
    const current=new PluginLoading(rooms,[],host);
    const tools=definitions.map(name=>({name})) as import("../pi-sdk").ToolDefinition[];
    current.applyBuiltins(tools,new Map());
    return tools.map(t=>t.exposure??"direct");
  }
  expect(policy()).toEqual([...Array(6).fill("direct"),"codemode","codemode","deferred"]);
  loading.update({ instanceId:randomUUID(),generation:rooms.main,revision:0,change:{scope:"settings",code:false,search:false}},[]);
  expect(policy()).toEqual(Array(9).fill("direct"));
});
