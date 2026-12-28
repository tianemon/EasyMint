import { fork, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";

// Run package code in a separate process, never in the Electron main or renderer realm.
// As with explicitly enabled CLI tools this is the user's service account, not an OS sandbox.
const boot = `
const pkg=require("./bundle.cjs")
const dataDir=process.cwd()
const jobs=new Map()
let started
process.on("disconnect",()=>process.exit())
process.on("message",async msg=>{
 if(msg.stop){
  for(const c of jobs.values())c.abort()
  try { if(started)await pkg.service?.stop?.(await started) } finally {process.exit()}
 }
 if(msg.cancel){jobs.get(msg.id)?.abort();return}
 const c=new AbortController()
 jobs.set(msg.id,c)
 try {
   if(!started){
     started=Promise.resolve().then(()=>pkg.service?.start?.({dataDir}))
     started.then(
       ()=>process.send({ready:true}),
       e=>process.send({startupError:e instanceof Error?e.message:String(e)})
     )
   }
   let service
   try { service=await started } catch { return }
   c.signal.throwIfAborted()
   const value=msg.control
     ? (msg.control==="health"&&pkg.service?.health?await pkg.service.health(service):{running:true})
     : await pkg.handlers[msg.operation](msg.input,{service,dataDir,projectRoot:process.env.EASYMINT_PLUGIN_PROJECT,progress:value=>process.send?.({id:msg.id,progress:value}),signal:c.signal,callId:msg.id})
   process.send({id:msg.id,ok:true,value:value===undefined?null:value})
 } catch(e){process.send({id:msg.id,ok:false,error:e instanceof Error?e.message:String(e)})}
 finally {jobs.delete(msg.id)}
})
`;
type Pending = { progress?:(value:unknown)=>void; finish: (e?: Error, value?: unknown) => void };
export class PackageWorker {
  private ready = false;
  private startupError?: Error;
  get running() {
    return this.ready && !this.closing && !this.closed;
  }
  private proc: ChildProcess;
  private pending = new Map<string, Pending>();
  private closing = false;
  private closed = false;
  private dir: string;
  private end!: () => void;
  private exited = new Promise<void>((resolve) => {
    this.end = resolve;
  });
  constructor(
    root: string,
    data: string,
    code: string,
    private release: () => void,
    projectRoot?:string,
  ) {
    mkdirSync(root, { recursive: true, mode: 0o700 });
    this.dir = mkdtempSync(path.join(root, "run-"));
    try {
      const file = path.join(this.dir, "worker.cjs");
      writeFileSync(file, boot, { mode: 0o600 });
      writeFileSync(path.join(this.dir, "bundle.cjs"), code, { mode: 0o600 });
      this.proc = fork(file, [], {
        cwd: data,
        silent: true,
        execArgv: [],
        env: { ...process.env, ...(projectRoot?{EASYMINT_PLUGIN_PROJECT:projectRoot}:{}), ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}) },
      });
    } catch (e) {
      rmSync(this.dir, { recursive: true, force: true });
      throw e;
    }
    // Do not retain the entire stderr stream of a long-lived service in RAM.
    this.proc.stderr?.on("data", (v) => process.stderr.write(v));
    this.proc.stdout?.resume();
    this.proc.on("message", (msg) => {
      if (!msg || typeof msg !== "object") return;
      if ("ready" in msg && msg.ready === true) {
        this.ready = true;
        return;
      }
      if ("startupError" in msg && typeof msg.startupError === "string") {
        // Retire the failed process before resolving callers. A health check
        // must never retry start() or observe this worker as ready.
        this.startupError = Error(msg.startupError || "插件服务启动失败。");
        void this.stop();
        return;
      }
      if("progress" in msg&&"id" in msg&&typeof msg.id==="string"){
        this.pending.get(msg.id)?.progress?.(msg.progress);
        return;
      }
      const parsed = z
        .object({ id: z.string(), ok: z.boolean(), error: z.string().optional(), value: z.unknown().optional() })
        .safeParse(msg);
      if (parsed.success) {
        const { id, ok, error, value } = parsed.data;
        this.pending.get(id)?.finish(ok ? undefined : Error(error || "插件运行失败"), value);
      }
    });
    this.proc.on("error", (e) => this.failure(e));
    this.proc.once("exit", (code, signal) => this.failure(Error("插件进程已退出：" + (signal ?? code))));
  }
  private failure(error: Error) {
    if (this.closed) return;
    this.closed = true;
    this.release();
    for (const p of this.pending.values()) p.finish(this.startupError ?? error);
    try {
      rmSync(this.dir, { recursive: true, force: true });
    } catch (e) {
      console.warn("[MiBo] 清理插件进程临时文件失败", String(e));
    }
    this.end();
  }
  stop() {
    if (this.closing || this.closed) return this.exited;
    this.closing = true;
    if (this.proc.connected) this.proc.send({ stop: true }, () => {});
    if (!this.startupError) for (const p of this.pending.values()) p.finish(Error("插件已停止。"));
    const timer = setTimeout(() => {
      if (!this.closed) this.proc.kill("SIGKILL");
    }, 1500);
    timer.unref();
    return this.exited;
  }
  call(op: string, input: object, signal?: AbortSignal, control?: "start" | "health",progress?:(value:unknown)=>void) {
    if (this.closed || this.closing || !this.proc.connected) throw Error("插件进程已停止。");
    const id = randomUUID();
    return new Promise<unknown>((resolve, reject) => {
      const finish = (error?: Error, value?: unknown) => {
        if (!this.pending.delete(id)) return;
        signal?.removeEventListener("abort", abort);
        if (error) reject(error);
        else resolve(value);
      };
      const abort = () => {
        if (this.proc.connected) this.proc.send({ id, cancel: true }, () => {});
        finish(Error("操作已终止，请核实已发生的影响。"));
      };
      this.pending.set(id, { finish,progress });
      if (signal?.aborted) return abort();
      signal?.addEventListener("abort", abort, { once: true });
      try {
        this.proc.send({ id, operation: op, input, control }, (err) => {
          if (err) finish(err);
        });
      } catch (e) {
        finish(e as Error);
      }
    });
  }
}
