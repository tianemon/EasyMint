import { mkdirSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { runCli } from "../mibo-agents/cli";
import { inputs, validateInput, validateOutput, type Artifact, type Operation } from "./schema";
import { PackageWorker } from "./worker";

// A control request (no operation) also participates in service shutdown:
// a queued start waiting for an old process must not outlive a newer stop.
interface Flight {
  controller: AbortController;
  op?: Operation;
  done: Promise<void>;
}

export class PackageRunner {
  private live = new Map<string, PackageWorker>();
  private owners=new Map<string,string>();
  async stopOwned(ids?:ReadonlySet<string>){
    const owned=[...this.owners].filter(([,owner])=>!ids||ids.has(owner));
    await Promise.all(owned.map(([id])=>this.stopWorker(id)));
  }
  private active = new Map<string, Set<Flight>>();
  private stopping = new Map<string, Promise<void>>();
  constructor(private root: string,private projectRoot?:string) {}
  running(id: string) {
    return this.live.get(id)?.running ?? false;
  }
  retainOperations(id: string, allowed: ReadonlySet<string>) {
    for (const { controller, op } of this.active.get(id) ?? []) if (op && !allowed.has(op.id)) controller.abort();
  }

  private async track<T>(
    id: string,
    op: Operation | undefined,
    signal: AbortSignal | undefined,
    guard: () => void,
    run: (active: AbortSignal, check: () => void) => Promise<T>,
  ): Promise<T> {
    const controller = new AbortController();
    const active = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal;
    const check = () => {
      active.throwIfAborted();
      guard();
    };
    check();
    const calls = this.active.get(id) ?? new Set<Flight>();
    let end!: () => void;
    const flight = {
      controller,
      op,
      done: new Promise<void>((resolve) => {
        end = resolve;
      }),
    };
    calls.add(flight);
    this.active.set(id, calls);
    try {
      return await run(active, check);
    } finally {
      calls.delete(flight);
      if (!calls.size) this.active.delete(id);
      end();
    }
  }

  stop(id: string) {
    return this.drain(id, "package");
  }

  private async drain(id: string, scope: "package" | "service") {
    const pending: Promise<void>[] = [];
    for (const { controller, op, done } of this.active.get(id) ?? []) {
      if (scope === "service" && op?.cli) continue;
      pending.push(done);
      controller.abort();
    }
    await Promise.all([this.stopWorker(id), ...pending]);
  }

  private stopWorker(id: string) {
    const worker = this.live.get(id);
    if (!worker) return this.stopping.get(id) ?? Promise.resolve();
    this.live.delete(id);
    this.owners.delete(id);
    const done = worker.stop().finally(() => {
      if (this.stopping.get(id) === done) this.stopping.delete(id);
    });
    this.stopping.set(id, done);
    return done;
  }
  stopAll() {
    return Promise.all(
      [...new Set([...this.active.keys(), ...this.live.keys(), ...this.stopping.keys()])].map((id) => this.stop(id)),
    );
  }
  private worker(id: string, data: string, a: Artifact,owner?:string) {
    const current = this.live.get(id);
    if (current) return current;
    if (!a.program) throw Error("该插件的执行文件缺失。");
    const worker = new PackageWorker(path.join(this.root, "processes"), data, a.program, () => {
      if (this.live.get(id) === worker){this.live.delete(id);this.owners.delete(id);}
    },this.projectRoot);
    if (a.manifest.service) {this.live.set(id, worker);if(owner)this.owners.set(id,owner);}
    return worker;
  }
  async service(id: string, a: Artifact, action: "start" | "health" | "stop", check: () => void, signal?: AbortSignal,owner?:string) {
    if (!a.manifest.service) throw Error("该插件未声明常驻服务。");
    check();
    if (action === "stop") {
      await this.drain(id, "service");
      return { running: false };
    }
    if (action === "health" && !this.running(id)) return { running: false };
    return this.track(id, undefined, signal, check, async (active, verify) => {
      const stopping = this.stopping.get(id);
      if (stopping) await stopping;
      verify();
      const data = path.join(this.root, "data", z.uuid().parse(id));
      mkdirSync(data, { recursive: true, mode: 0o700 });
      const worker = this.worker(id, data, a,owner);
      const status = await worker.call("", {}, active, action);
      verify();
      return { running: worker.running, status };
    });
  }
  async run(
    installId: string,
    artifact: Artifact,
    op: Operation,
    raw: unknown,
    guard: () => void,
    signal?: AbortSignal,
    progress?:(value:unknown)=>void,
    owner?:string,
  ) {
    const input = validateInput(op, raw);
    return this.track(installId, op, signal, guard, async (active, check) => {
      const data = path.join(this.root, "data", z.uuid().parse(installId));
      mkdirSync(data, { recursive: true, mode: 0o700 });
      if (op.cli) {
        const result = await runCli(
          this.root,
          installId,
          { ...op.cli, cwd: op.cli.cwd ?? this.projectRoot ?? data, parameters: inputs(op) },
          input,
          check,
          active,
        );
        check();
        if (op.output) {
          if (!result.ok) throw Error(result.stderr || "CLI 退出码 " + result.exitCode);
          return validateOutput(op, JSON.parse(result.stdout));
        }
        return result;
      }
      const stopping = this.stopping.get(installId);
      if (stopping) await stopping;
      check();
      const worker = this.worker(installId, data, artifact,owner);
      const persistent = !!artifact.manifest.service;
      try {
        const result = await worker.call(op.id, input, active,undefined,progress);
        check();
        return validateOutput(op, result);
      } finally {
        if (!persistent) await worker.stop();
      }
    });
  }
}
