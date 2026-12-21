import { mkdtempSync, rmSync } from "node:fs";
import { isIPv4 } from "node:net";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { miBoLanTls } from "./mibo-lan";
import { parseMiBoAddress } from "./mibo-link";
import type { MiBoDeploymentBundle, sshTargetSchema } from "./mibo-ssh";

type WindowsTarget = Pick<z.infer<typeof sshTargetSchema>, "url" | "deploymentMode">;
type Ssh = {
  command(script: string, timeout?: number): Promise<string>;
  copy(file: string, destination: string): Promise<void>;
};
const windowsReply = z.object({
  url: z.string(), certificate: z.string().min(1),
}).strict();

function powershell(script: string) {
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  return "powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand " + encoded;
}

function quotePowerShell(value: string) {
  return "'" + value.replaceAll("'", "''") + "'";
}

export async function deployWindowsMiBo(ssh: Ssh, target: WindowsTarget, version: string, bundle: MiBoDeploymentBundle,launcherRefresh?:{instanceId:string;currentVersion:string}) {
  const output = await ssh.command(powershell(String.raw`
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new()
$node=Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if (!$node) { throw 'Install Node.js with npm for this Windows account first.' }
$connection=$env:SSH_CONNECTION -split '\s+'
if ($connection.Length -ne 4) { throw 'The Windows SSH address could not be determined.' }
Write-Output ('MIBO_WINDOWS_ADDRESS='+$connection[2])
`));
  const address = output.split(/\r?\n/u).find(line => line.startsWith("MIBO_WINDOWS_ADDRESS="))?.split("=")[1] ?? "";
  if (!isIPv4(address) || !/^(?:10\.|192\.168\.|172\.(?:1[6-9]|2[0-9]|3[01])\.)/u.test(address)) {
    throw new Error("Windows 自动部署需要通过 SSH 可达的内网 IPv4 地址。");
  }
  const url = parseMiBoAddress(target.url ?? "https://" + address + ":47779");
  if (url.protocol !== "https:" || url.hostname !== address) {
    throw new Error("Windows 部署地址应使用 SSH 所连接的内网 IP 和 HTTPS。");
  }
  const port = Number(url.port || 443);
  const root = mkdtempSync(path.join(os.tmpdir(), "em-mibo-windows-"));
  try {
    const tls = launcherRefresh?undefined:await miBoLanTls(root, address);
    const stageOutput = await ssh.command(powershell([
      "$ErrorActionPreference='Stop'",
      "[Console]::OutputEncoding=[Text.UTF8Encoding]::new()",
      "$stage=Join-Path ([IO.Path]::GetTempPath()) ('em-mibo-ssh-'+[guid]::NewGuid().ToString('N'))",
      "New-Item -ItemType Directory -Path $stage | Out-Null",
      "Write-Output ('MIBO_WINDOWS_STAGE='+$stage)",
    ].join("\n")));
    const remoteStage = stageOutput.split(/\r?\n/u).find(line => line.startsWith("MIBO_WINDOWS_STAGE="))?.slice("MIBO_WINDOWS_STAGE=".length);
    if (!remoteStage || !/^[a-zA-Z]:\\[^\r\n]+\\em-mibo-ssh-[a-f0-9]{32}$/u.test(remoteStage)) {
      throw new Error("Windows 未返回可用的临时安装目录。");
    }
    try {
      const remote = remoteStage.replaceAll("\\", "/");
      await ssh.copy(bundle.file, remote + "/bundle.tar.gz");
      if(tls){await ssh.copy(tls.cert, remote + "/cert.pem");
      await ssh.copy(tls.key, remote + "/key.pem");}
    } catch (error) {
      await ssh.command(powershell("Remove-Item -LiteralPath " + quotePowerShell(remoteStage) + " -Recurse -Force")).catch(() => {});
      throw error;
    }
    // Paths, address and version are derived above. The remote shell only runs this installer.
    const script = [
      "$ErrorActionPreference='Stop'",
      "$ProgressPreference='SilentlyContinue'",
      "[Console]::OutputEncoding=[Text.UTF8Encoding]::new()",
      "$stage=" + quotePowerShell(remoteStage),
      "try {",
      "  $archive=Join-Path $stage 'bundle.tar.gz'",
      "  if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant() -ne '" + bundle.sha256 + "') { throw 'MiBo bundle checksum mismatch.' }",
      "  & tar.exe -xzf $archive -C $stage",
      "  if ($LASTEXITCODE -ne 0) { throw 'MiBo bundle extraction failed.' }",
      "  & (Join-Path $stage 'install-windows.ps1') -Version '" + version + "' -ListenAddress '" + address + "' -Port " + port
        + (launcherRefresh?" -BridgeExisting -ExpectedInstanceId "+quotePowerShell(z.uuid().parse(launcherRefresh.instanceId))+
          " -ExpectedWorkerVersion "+quotePowerShell(launcherRefresh.currentVersion):
          target.deploymentMode ? " -DeploymentMode " + quotePowerShell(target.deploymentMode) : ""),
      "} catch { [Console]::Error.WriteLine('MIBO_WINDOWS_ERROR='+$_.Exception.Message); exit 1 }",
      "finally {",
      "  Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue",
      "  if (Test-Path -LiteralPath $stage) { Write-Output ('MIBO_WINDOWS_CLEANUP_PENDING='+$stage) }",
      "}",
    ].join("\n");
    const stdout = await ssh.command(powershell(script), 300_000);
    const ready = stdout.split(/\r?\n/u).find(line => line.startsWith("MIBO_WINDOWS_READY="));
    if (!ready) throw new Error("Windows 部署未返回服务就绪回执。请先核对服务状态再重试。");
    const deployed = windowsReply.parse(JSON.parse(ready.slice("MIBO_WINDOWS_READY=".length)));
    if (parseMiBoAddress(deployed.url).origin !== url.origin) throw new Error("Windows 部署回执与预期服务地址不符。");
    const cleanup = stdout.split(/\r?\n/u).find(line => line.startsWith("MIBO_WINDOWS_CLEANUP_PENDING="));
    return { ...deployed, platform: "windows" as const, cleanup: cleanup?.slice("MIBO_WINDOWS_CLEANUP_PENDING=".length) };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export async function inviteWindowsMiBo(ssh: Pick<Ssh, "command">, version: string) {
  return ssh.command(powershell([
    "$ErrorActionPreference='Stop'",
    "[Console]::OutputEncoding=[Text.UTF8Encoding]::new()",
    "$task=Get-ScheduledTask -TaskName 'EasyMint-MiBo'",
    "if ($task.State -ne 'Running' -or $task.Actions.Count -ne 1) { throw 'The Windows MiBo service is not running.' }",
    "$runtime=$task.Actions[0].WorkingDirectory",
    "$versions=Join-Path $env:LOCALAPPDATA 'EasyMint\\MiBo\\versions'",
    "if (!$runtime -or (Split-Path -Parent $runtime) -ne $versions) { throw 'The installed MiBo runtime does not match this deployment.' }",
    "$versionDir=Split-Path -Leaf $runtime",
    "if (!$versionDir.StartsWith(" + quotePowerShell(version + "-") + ")) { throw 'The installed MiBo version does not match this deployment.' }",
    "$node=(Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source",
    "& $node (Join-Path $runtime 'mibo-host.cjs') invite --root (Join-Path $env:USERPROFILE '.mibo-host')",
    "exit $LASTEXITCODE",
  ].join("\n")));
}
