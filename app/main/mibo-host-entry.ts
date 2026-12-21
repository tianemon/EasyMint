import "./services/google-ai-ultra-env";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { miBoBuildVersion,miBoWorkerIpcVersion,miBoGuardVersion,miBoGuardIpcCompatibility } from "./services/mibo-version";
import { miBoDeploymentMode } from "../shared/mibo-runtime";

const [command, ...args] = process.argv.slice(2);
const options = z.object({
  root: z.string().optional(), host: z.string().default(process.env.EASYMINT_MIBO_BIND ?? "127.0.0.1"), port: z.coerce.number().int().min(0).max(65535).default(Number(process.env.EASYMINT_MIBO_PORT ?? "47779")),
  cert: z.string().optional(), key: z.string().optional(), resources: z.string().optional(),
  version: z.string().optional(), bootstrap: z.enum(["true", "false"]).default("false"),
  "update-status-port":z.coerce.number().int().min(1).max(65535).optional(),
  "deployment-mode": miBoDeploymentMode.optional(),
  source: z.string().optional(), output: z.string().optional(),
}).strict();

async function main() {
  if (!command || command === "--help" || command === "help") {
    console.log("mibo-host serve|invite|health|transfer-out|transfer-in [--root PATH] [--host ADDRESS] [--port PORT] [--cert PATH --key PATH] [--deployment-mode cloud|lan|local]");
    console.log("mibo-host client-pair|client-grant [--root EM_DATA_DIR] < input.json");
    console.log("mibo-host claim-owner [--root PATH] < input.json");
    return;
  }
  // An installed runtime must be able to call its lazy MCP tools, not just print help.
  // This check runs before opening any user data, starting listeners or selecting a model.
  if (command === "check-runtime") {
    if(existsSync(path.join(__dirname,"runtime-components.json"))){
      const { installedComponents }=await import("./services/mibo-guard-control");
      const meta=installedComponents(__dirname);
      if(meta.workerVersion!==miBoBuildVersion || meta.guardVersion!==miBoGuardVersion || meta.workerIpc!==miBoWorkerIpcVersion ||
        meta.guardWorkerIpc.some((value,index)=>value!==miBoGuardIpcCompatibility[index]))throw new Error("MiBo 运行件与组件清单不一致。");
    }
    const { checkChannelRuntime } = await import("./services/mibo-channels/check-runtime");
    await checkChannelRuntime();
    await import("./services/mibo-supervisor"); // Includes the next updater / archive reader, without fetching a release.
    console.log("mibo-channel-runtime: ok");
    return;
  }
  const entries: Record<string, string> = {};
  if (process.env.EASYMINT_MIBO_DEPLOYMENT_MODE) entries["deployment-mode"] = process.env.EASYMINT_MIBO_DEPLOYMENT_MODE;
  if (process.env.EASYMINT_MIBO_TLS_CERT) entries.cert = process.env.EASYMINT_MIBO_TLS_CERT;
  if (process.env.EASYMINT_MIBO_TLS_KEY) entries.key = process.env.EASYMINT_MIBO_TLS_KEY;
  const statusPort=Number(process.env.EASYMINT_MIBO_UPDATE_STATUS_PORT);
  if(Number.isInteger(statusPort)&&statusPort>0&&statusPort<=65535)entries["update-status-port"]=String(statusPort);
  for (let i = 0; i < args.length; i += 2) {
    if (!args[i]?.startsWith("--") || !args[i + 1] || args[i + 1].startsWith("--")) throw new Error("无效的 MiBo 启动参数。");
    entries[args[i].slice(2)] = args[i + 1];
  }
  const config = options.parse(entries);
  if (command === "client-pair" || command === "client-grant") {
    const home = path.resolve(config.root ?? (process.env.EASYMINT_HOME?.trim() || path.join(os.homedir(), ".easymint")));
    const input: unknown = JSON.parse(readFileSync(0, "utf8").replace(/^\uFEFF/u, ""));
    const { pairMiBoDesktopClient, grantMiBoDesktopProject } = await import("./services/mibo-client-setup");
    const result = command === "client-pair" ? await pairMiBoDesktopClient(home, input) : await grantMiBoDesktopProject(home, input);
    console.log(JSON.stringify(result));
    return;
  }
  if (config.version !== undefined && config.version !== miBoBuildVersion) {
    throw new Error("MiBo 启动版本与当前运行件不一致，请使用同一构建的部署包。");
  }
  const root = path.resolve(config.root ?? path.join(os.homedir(), ".mibo-host"));
  mkdirSync(root, { recursive: true, mode: 0o700 });
  process.env.EASYMINT_HOME = root;
  process.env.PI_CODING_AGENT_DIR = path.join(root, "agent");
  if (config.resources) process.env.EASYMINT_MIBO_RESOURCES = path.resolve(config.resources);
  process.env.EASYMINT_MIBO_VERSION = miBoBuildVersion;
  if (command === "transfer-out" || command === "transfer-in") {
    const { transferMiBoOut, transferMiBoIn } = await import("./services/mibo-transfer");
    const folder = command === "transfer-out" ? config.output : config.source;
    if (!folder) throw new Error("请指定交接目录，导出使用 --output，接管使用 --source。");
    console.log(JSON.stringify(command === "transfer-out" ? transferMiBoOut(root,path.resolve(folder)) : transferMiBoIn(root,path.resolve(folder))));
    return;
  }
  if (command === "invite") {
    const { makeMiBoInvitation } = await import("./services/mibo-link");
    console.log(makeMiBoInvitation(root));
    return;
  }
  if (command === "claim-owner") {
    const { claimMiBoManagement } = await import("./services/mibo-link");
    console.log(JSON.stringify(claimMiBoManagement(root, JSON.parse(readFileSync(0, "utf8").replace(/^\uFEFF/u, "")))));
    return;
  }
  if (command === "health") {
    const { loopback, rpcRequest } = await import("./services/mibo-link");
    const host = loopback(config.host) ? config.host : config.cert ? config.host : "127.0.0.1";
    const address = process.env.EASYMINT_MIBO_HEALTH_URL ??
      (config.cert ? "https://" : "http://") + (host === "::1" ? "[::1]" : host) + ":" + config.port;
    const cert = config.cert && readFileSync(config.cert, "utf8");
    for (let attempt = 0; ; attempt++) {
      try { await rpcRequest(address, "/health", undefined, undefined, cert, 2000); break; }
      catch (error) { if (attempt >= 9) throw error; await delay(500); }
    }
    return;
  }
  if(command==="mibo-update-guard"&&typeof process.send==="function"){
    const {runMiBoSplitGuard}=await import("./services/mibo-split-guard");
    await runMiBoSplitGuard(root,config.cert,config.key);return;
  }
  if (command === "mibo-guard" && typeof process.send==="function") {
    const {guardLaunch}=await import("./services/mibo-guard-control");
    const launched=guardLaunch.parse(JSON.parse(process.env.EASYMINT_MIBO_GUARD_BOOT??"null"));
    const { superviseMiBo } = await import("./services/mibo-supervisor");
    await superviseMiBo({entry:launched.baseEntry,baseVersion:launched.baseVersion,root,args,bootstrap:config.bootstrap==="true",resources:launched.baseResources,
      status:{businessHost:config.host,businessPort:config.port,port:config["update-status-port"],proxy:process.env.EASYMINT_MIBO_UPDATE_STATUS_PROXY==="1",tlsCert:config.cert,tlsKey:config.key},launched});
    return;
  }
  if (command !== "serve") throw new Error("未知的 MiBo 命令。请使用 --help。");
  if (!(process.env.EASYMINT_MIBO_SUPERVISED === "1" && typeof process.send === "function")) {
    const {runSplitMiBoLauncher}=await import("./services/mibo-split-launcher");
    await runSplitMiBoLauncher({entry:__filename,version:miBoBuildVersion,root,args,bootstrap:config.bootstrap==="true",resources:config.resources,
      host:config.host,port:config.port,cert:config.cert,key:config.key,statusPort:config["update-status-port"],
      proxy:process.env.EASYMINT_MIBO_UPDATE_STATUS_PROXY==="1"});
    return;
  }
  const { startMiBoHost } = await import("./services/mibo-host");
  const host = await startMiBoHost(root, { ...config, deploymentMode: config["deployment-mode"] });
  process.send!({type:"mibo-host/ready",version:miBoBuildVersion,workerIpc:miBoWorkerIpcVersion,address:host.address});
  let stopping = false;
  const close = () => {
    if (stopping) return;
    stopping = true;
    void host.close().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
  };
  process.on("SIGINT", close);
  process.on("SIGTERM", close);
  process.on("message", msg=>{if(msg && typeof msg==="object" && "type" in msg && msg.type==="mibo-host/stop")close();});
  process.once("disconnect",close); // no orphan service if Electron, foreground supervisor, or container entrypoint exits
  if(!process.connected)close();
}

void main().catch(error => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
