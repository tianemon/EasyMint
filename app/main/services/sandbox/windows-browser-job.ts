import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { getResourcesDir } from "../../utils/paths";
import { isWithin } from "../permission/access-policy";

type Handle = object;
type NativeType = object;
interface Koffi {
  load(library: string): { func<T>(signature: string): T };
  struct(fields: Record<string, string | NativeType>): NativeType;
  array(type: string, length: number): NativeType;
  sizeof(type: NativeType): number;
  offsetof(type: NativeType, member: string): number;
}

function loadJobApi() {
  const resources = fs.realpathSync.native(getResourcesDir());
  const sdkRoot = fs.realpathSync.native(path.join(resources, "windows-mxc"));
  const sdk = createRequire(path.join(sdkRoot, "package.json"));
  const moduleFile = fs.realpathSync.native(sdk.resolve("koffi"));
  if (!isWithin(resources, sdkRoot) || !isWithin(sdkRoot, moduleFile)) {
    throw new Error("Windows 浏览器进程组依赖位于 EasyMint 安装资源目录外。");
  }
  const ffi = sdk(moduleFile) as Koffi;
  const kernel = ffi.load("kernel32.dll");
  const basic = ffi.struct({
    perProcessUserTimeLimit: "int64_t", perJobUserTimeLimit: "int64_t", limitFlags: "uint32_t",
    minimumWorkingSetSize: "size_t", maximumWorkingSetSize: "size_t", activeProcessLimit: "uint32_t",
    affinity: "uintptr_t", priorityClass: "uint32_t", schedulingClass: "uint32_t",
  });
  const extended = ffi.struct({
    basic, ioCounters: ffi.array("uint64_t", 6), processMemoryLimit: "size_t", jobMemoryLimit: "size_t",
    peakProcessMemoryUsed: "size_t", peakJobMemoryUsed: "size_t",
  });
  const limits = Buffer.alloc(ffi.sizeof(extended));
  limits.writeUInt32LE(0x2000, ffi.offsetof(extended, "basic") + ffi.offsetof(basic, "limitFlags")); // KILL_ON_JOB_CLOSE
  return {
    limits,
    create: kernel.func<(attributes: null, name: null) => Handle | null>("void * CreateJobObjectW(void *, void *)"),
    setInformation: kernel.func<(job: Handle, kind: number, info: Buffer, length: number) => number>("int SetInformationJobObject(void *, int, void *, uint32_t)"),
    openProcess: kernel.func<(rights: number, inherit: number, pid: number) => Handle | null>("void * OpenProcess(uint32_t, int, uint32_t)"),
    assign: kernel.func<(job: Handle, child: Handle) => number>("int AssignProcessToJobObject(void *, void *)"),
    close: kernel.func<(handle: Handle) => number>("int CloseHandle(void *)"),
    lastError: kernel.func<() => number>("uint32_t GetLastError()"),
  };
}

let jobApi: ReturnType<typeof loadJobApi> | undefined;

export interface WindowsBrowserJob {
  readonly closed: Promise<void>;
  readonly released: boolean;
  close(): void;
  stop(): Promise<void>;
}

export function retryWindowsBrowserJobClose(close: () => void): () => Promise<void> {
  let stopping: Promise<void> | undefined;
  return () => stopping ??= (async () => {
    for (const wait of [75, 250]) {
      try { close(); return; }
      catch { await delay(wait); }
    }
    close();
  })().finally(() => { stopping = undefined; });
}

/** Attach the trusted MCP server before sending it requests that can start Edge.
 * The host owns the sole Job handle, so the OS reaps the browser tree even if
 * either the MCP server or the EasyMint process exits unexpectedly. */
export function attachWindowsBrowserJob(pid: number | undefined): WindowsBrowserJob {
  if (!pid) throw new Error("Playwright MCP 进程未启动。");
  const api = jobApi ??= loadJobApi();
  const job = api.create(null, null);
  const failure = (operation: string) => new Error(`无法管理 Playwright 浏览器进程（${operation}，Win32 ${api.lastError()}）。`);
  if (!job) throw failure("CreateJobObject");
  try {
    if (!api.setInformation(job, 9, api.limits, api.limits.length)) throw failure("SetInformationJobObject");
    const child = api.openProcess(0x0101, 0, pid); // PROCESS_SET_QUOTA | PROCESS_TERMINATE
    if (!child) throw failure("OpenProcess");
    try {
      if (!api.assign(job, child)) throw failure("AssignProcessToJobObject");
    } finally {
      api.close(child);
    }
  } catch (error) {
    api.close(job);
    throw error;
  }
  let released = false;
  let finish!: () => void;
  const closed = new Promise<void>(resolve => { finish = resolve; });
  const close = () => {
    if (released) return;
    if (!api.close(job)) throw failure("CloseHandle");
    released = true;
    finish();
  };
  return {
    closed,
    get released() { return released; },
    close,
    stop: retryWindowsBrowserJobClose(close),
  };
}
