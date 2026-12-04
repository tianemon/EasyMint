import path from "node:path";
import { createRequire } from "node:module";
import { finished } from "node:stream/promises";
import { pathToFileURL } from "node:url";
import type { MxcProcessHandle, MxcProbeOutput } from "@anthropic-ai/sandbox-runtime";
import { prepareWindowsMxcPolicy } from "./windows-mxc-policy";
import type { NativeMxcRequest, WindowsMxcReply, WindowsMxcRequest } from "./windows-mxc-protocol";

type NativeSdk = {
  probe(request: NativeMxcRequest): MxcProbeOutput;
  spawn(request: NativeMxcRequest): Promise<MxcProcessHandle>;
};

let sdk: Promise<NativeSdk> | undefined;
let finishedWork = false;
function loadSdk(): Promise<NativeSdk> {
  return sdk ??= (async () => {
    const resolveFromSdk = createRequire(path.join(process.argv[2]!, "package.json"));
    let file: string;
    try { file = resolveFromSdk.resolve("@microsoft/mxc-sdk/v1"); }
    catch { throw new Error("EasyMint 安装包缺少 Windows MXC 组件。"); }
    return await import(pathToFileURL(file).href);
  })();
}

function send(message: WindowsMxcReply): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!process.send || !process.connected) return reject(new Error("Windows 沙箱已停止。"));
    process.send(message, error => { if (error) reject(error); else resolve(); });
  });
}

async function run(request: NativeMxcRequest): Promise<void> {
  const workload = await (await loadSdk()).spawn(request);
  const drains: Promise<void>[] = [];
  let started = false;
  let sawOutput = false;
  const firstOutput = () => {
    if (sawOutput) return;
    sawOutput = true;
    if (started) void send({ type: "first-output" }).catch(() => {});
  };
  for (const [stream, output] of [[workload.standardOutput, process.stdout], [workload.standardError, process.stderr]] as const) {
    if (!stream) continue;
    drains.push(finished(stream, { cleanup: true }));
    if (process.env.EASYMINT_WINDOWS_TRACE) stream.once("data", firstOutput);
    stream.pipe(output, { end: false });
  }
  // wait() closes untaken stdin. Claim it first so interactive commands and MCP can still send input.
  const input = workload.standardInput;
  if (input) {
    input.on("error", () => process.stdin.unpipe(input));
    process.stdin.pipe(input);
  }
  const completion = Promise.all([workload.wait(), ...drains]);
  void completion.catch(() => {});
  try {
    await send({ type: "started", pid: workload.id });
    started = true;
    if (sawOutput) void send({ type: "first-output" }).catch(() => {});
    const [result] = await completion;
    await send({ type: "exited", result });
  } finally {
    if (input) process.stdin.unpipe(input);
    process.stdin.pause();
    // dispose closes the job even when stdout/stderr or the host IPC fails.
    workload.dispose();
  }
}

async function dispatch(message: WindowsMxcRequest): Promise<void> {
  if (message.type === "prepare") {
    await send({ type: "prepared", policy: prepareWindowsMxcPolicy(message.preparation) });
    return;
  }
  if (message.type === "probe") {
    await send({ type: "probed", result: (await loadSdk()).probe(message.request) });
    return;
  }
  await run(message.request);
  finishedWork = true;
  process.disconnect?.();
}

process.on("message", (message: WindowsMxcRequest) => {
  void dispatch(message).catch(async error => {
    await send({ type: "error", message: error instanceof Error ? error.message : String(error) }).catch(() => {});
    finishedWork = true;
    process.exitCode = 1;
    if (process.connected) process.disconnect?.();
  });
});
process.once("disconnect", () => {
  // A launcher whose parent disappeared must release its job handle immediately.
  // On a normal exit there may still be output buffered on stdout, so let it drain.
  if (!finishedWork) process.exit(1);
});
