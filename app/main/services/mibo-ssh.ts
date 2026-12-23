import { createHash } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { isIP } from "node:net";
import { promisify } from "node:util";
import { z } from "zod";
import { miBoDeploymentMode } from "../../shared/mibo-runtime";
import { parseMiBoAddress } from "./mibo-link";
import { linuxMiBoSshStage } from "./mibo-ssh-stage";
import { deployWindowsMiBo, inviteWindowsMiBo } from "./mibo-ssh-windows";

const exec = promisify(execFile);
export const sshTargetSchema = z.object({
  host: z.string().min(1).max(253).refine(host => isIP(host) > 0 || /^(?!-)[\w.-]+$/u.test(host)),
  user: z.string().max(64).regex(/^[a-zA-Z_][\w.-]*$/u).optional(),
  port: z.number().int().min(1).max(65535).optional(),
  platform: z.enum(["windows", "linux"]).default("linux"),
  url: z.string().optional(), certificate: z.string().optional(),
  deploymentMode: miBoDeploymentMode.optional(),
  connectAfterInstall: z.boolean().optional(),
}).strict();

export const miBoSshHostSchema = sshTargetSchema.pick({ host: true, user: true, port: true, platform: true });
export type MiBoSshHost = z.infer<typeof miBoSshHostSchema>;
export type MiBoDeploymentBundle = { file: string; sha256: string };

type InstallProgress=(step:import("../../shared/mibo-runtime").MiBoUpdateStep)=>void;
function sshFor(target: MiBoSshHost) {
  const options = ["-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", "ConnectTimeout=12", "-o", "ForwardAgent=no", "-o", "LogLevel=ERROR"];
  const destination = target.user ? target.user + "@" + target.host : target.host;
  const base = ["-T", ...options, ...(target.port ? ["-p", String(target.port)] : []), destination];
  const command = async (snippet: string, timeout = 70_000) => {
    try { return (await exec("ssh", [...base, snippet], { timeout, maxBuffer: 1024 * 1024, windowsHide: true })).stdout.trim(); }
    catch (error) {
      const result = error as { stderr?: string; message?: string; killed?: boolean };
      if (result.killed) throw new Error("等待 MiBo 部署超时。请先核对目标设备上的服务状态。");
      const reason = result.stderr?.split(/\r?\n/u).find(line => line.startsWith("MIBO_WINDOWS_ERROR="));
      throw new Error((reason?.slice("MIBO_WINDOWS_ERROR=".length) || result.stderr || result.message || "SSH 安装失败。").trim().slice(-1800),{cause:error});
    }
  };
  const upload = (script: string, payload: Buffer, budget: number, progress?:InstallProgress) => new Promise<{stdout:string;stderr:string}>((resolve, reject) => {
    const child = spawn("ssh", [...base, script], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    let timedOut = false;
    const timeout = setTimeout(() => { timedOut = true; child.kill(); }, budget);
    let stdout = "", stderr = "";
    child.stdout.on("data", data => { stdout = (stdout + data).slice(-16_000); });
    let pending="";
    child.stderr.on("data", data => {
      stderr = (stderr + data).slice(-2400);
      if(!progress)return;
      const lines=(pending+data).split(/\r?\n/);
      pending=lines.pop()!.slice(-128);
      for(const line of lines){
        const step=line.replace(/^MIBO_STAGE=/,"");
        if(line.startsWith("MIBO_STAGE=")&&(step==="receiving"||step==="unpacking"||step==="installing"||step==="restarting"))progress(step);
      }
    });
    child.stdin.on("error", () => {});
    child.once("error", error => { clearTimeout(timeout); reject(error); });
    child.once("close", code => {
      clearTimeout(timeout);
      if (timedOut) reject(new Error("等待 MiBo 部署超时。请先核对目标设备上的服务状态。"));
      else if (code !== 0) reject(new Error(stderr.trim() || "SSH 安装失败。"));
      else resolve({ stdout, stderr });
    });
    child.stdin.end(payload);
  });
  const copy = async (file: string, remotePath: string) => {
    await exec("scp", ["-s", "-q", ...options, ...(target.port ? ["-P", String(target.port)] : []),
      file, destination + ":" + remotePath], { timeout: 60_000, windowsHide: true });
  };
  return { command, upload, copy };
}

function requireVersion(version: string) {
  if (!/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/u.test(version)) throw new Error("无法确认 MiBo 部署包的版本。");
}

export async function testMiBoSsh(target:Omit<MiBoSshHost,"platform">&{platform?:MiBoSshHost["platform"]}){
  const server=miBoSshHostSchema.parse(target);
  const ssh=sshFor(server);
  const last=(result:string)=>result.split(/\r?\n/u).at(-1)?.trim();
  let unix:string|undefined;
  try{unix=last(await ssh.command("uname -s",15_000));}
  catch(error){
    // A missing uname on Windows is a command failure. An SSH handshake/login failure is not an OS probe result.
    const failure=error instanceof Error?error.cause as {code?:number|string}|undefined:undefined;
    if(failure?.code===255||typeof failure?.code==="string")throw error;
  }
  if(unix==="Linux")return {tested:true as const,platform:"linux" as const};
  if(unix&&!/^(MINGW|MSYS|CYGWIN|Windows)/iu.test(unix))throw new Error("SSH 已连接，但目标系统不是受支持的 Linux 或 Windows。");
  // Read the actual OS, not a constant echo that can also succeed on Unix with PowerShell.
  const windows=await ssh.command('powershell.exe -NoProfile -NonInteractive -Command "[Environment]::OSVersion.Platform.ToString()"',15_000);
  if(last(windows)==="Win32NT")return {tested:true as const,platform:"windows" as const};
  throw new Error("SSH 已连接，但未能确认目标为 Linux 或 Windows。");
}

export async function deployMiBoBySsh(target: z.infer<typeof sshTargetSchema>, version: string, bundleFile: string, expectedSha256?: string, launcherRefresh?:{instanceId:string;currentVersion:string}, progress?:InstallProgress) {
  const mode = miBoDeploymentMode.optional().parse(target.deploymentMode);
  if (target.url) parseMiBoAddress(target.url);
  requireVersion(version);
  const bytes = await readFile(bundleFile).catch(error => {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    throw new Error("当前 EM 缺少 MiBo 通用部署包，请重新构建或安装 EasyMint。");
  });
  const bundle = { file: bundleFile, sha256: createHash("sha256").update(bytes).digest("hex") };
  if (expectedSha256 !== undefined && expectedSha256!==bundle.sha256) throw new Error("MiBo 更新包校验失败，未连接或改动目标主机。");
  const ssh = sshFor(target);
  if (target.platform === "windows") return deployWindowsMiBo(ssh, target, version, bundle,launcherRefresh);
  const platform = (await ssh.command("uname -s")).split(/\r?\n/u).at(-1)?.trim();
  if (platform !== "Linux") throw new Error("SSH 目标系统与所选的 Linux 安装方式不符。");
  // Only fixed installer fragments are forwarded; the validated bundle is streamed once.
  const install = linuxMiBoSshStage + "echo MIBO_STAGE=receiving >&2; cat > bundle.tar.gz; " +
    "echo '" + bundle.sha256 + "  bundle.tar.gz' | sha256sum -c - >&2; " +
    "echo MIBO_STAGE=unpacking >&2; tar -xzf bundle.tar.gz; echo MIBO_STAGE=installing >&2; " + (expectedSha256 ? "EASYMINT_MIBO_UPDATE_ONLY=1 " : "") + "./install.sh '" + version + "'" + (mode ? " '" + mode + "'" : "") + " >&2";
  progress?.("sending");
  const { stderr } = await ssh.upload(install, bytes, 300_000, progress);
  return { lingering: stderr.includes("MIBO_USER_LINGER=yes"), platform: "linux" as const };
}

export async function inviteMiBoBySsh(target: MiBoSshHost, version: string) {
  requireVersion(version);
  const ssh = sshFor(target);
  const output = target.platform === "windows" ? await inviteWindowsMiBo(ssh, version) : await ssh.command(
    'set -eu; runtime="$HOME/.local/share/easymint-mibo/current"; ' +
    'test "$(cat "$runtime/version")" = \'' + version + "' || { echo '目标机当前运行的 MiBo 版本与该次部署不符。' >&2; exit 1; }; " +
    "systemctl --user is-active --quiet easymint-mibo.service || { echo '目标机 MiBo 服务未运行。' >&2; exit 1; }; " +
    '"$runtime/mibo" invite',
  );
  const invite = output.split(/\r?\n/u).at(-1)?.trim() ?? "";
  if (!/^[A-Za-z0-9_-]{43}$/u.test(invite)) throw new Error("目标机未返回有效的 MiBo 配对邀请。");
  return invite;
}

// Only standard Linux user-service installations are eligible. Verify the instance in
// its existing read-only identity DB and the live process entry, not just a saved receipt.
export async function currentLinuxMiBoVersion(target: MiBoSshHost, instanceId: string) {
  if (target.platform !== "linux") throw new Error("不是 Linux 部署。");
  const id=z.uuid().parse(instanceId);
  const identity=[
    'const fs=require("node:fs"),path=require("node:path"),{DatabaseSync}=require("node:sqlite");',
    'const argv=fs.readFileSync("/proc/"+process.argv[1]+"/cmdline","utf8").split("\\0");',
    'const base=fs.realpathSync(process.env.HOME+"/.local/share/easymint-mibo/current"),root=process.env.HOME+"/.mibo-host";',
    'if(fs.realpathSync(argv[1])!==base+"/mibo-host.cjs"||argv[2]!=="serve"||argv.includes("--root")&&path.resolve(argv[argv.indexOf("--root")+1])!==root)process.exit(1);',
    'const db=new DatabaseSync(root+"/mibo-links.sqlite",{readOnly:true});process.stdout.write(db.prepare("SELECT id FROM instance LIMIT 1").get().id);db.close()',
  ].join("");
  const script = 'set -eu; runtime="$HOME/.local/share/easymint-mibo/current"; systemctl --user is-active --quiet easymint-mibo.service; '+
    'pid=$(systemctl --user show easymint-mibo.service -p MainPID --value); test "$pid" -gt 0; '+
    'test "$("$(cat "$runtime/node-path")" --no-warnings -e \''+identity+'\' "$pid")" = "'+id+'"; cat "$runtime/version"';
  const version=await sshFor(target).command(script);
  requireVersion(version);
  return version;
}
