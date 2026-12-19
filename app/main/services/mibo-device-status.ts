import { execFile } from "node:child_process";
import os, { type CpuInfo } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { miBoDeviceStatus, miBoDeviceStatusInput, type MiBoDeviceStatus } from "../../shared/mibo-device-status";

const run = promisify(execFile);
const platform = miBoDeviceStatus.shape.platform.safeParse(process.platform).data;
export const supportsMiBoDeviceStatus = platform !== undefined;

type StatusProcess = MiBoDeviceStatus["processes"][number];
const sampleMs = 900;
const usage = (value: number) => Math.min(100, Math.max(0, Math.round(value * 10) / 10));

// Use a fixed script, with no caller-supplied values. PowerShell keeps PIDs and start
// times only to correlate two local samples; they never leave the process.
const windowsProbe = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding
$clock = [System.Diagnostics.Stopwatch]::StartNew()
$before = @{}
foreach ($p in (Get-Process)) {
  try {
    if ($p.Id -ne 0 -and $p.Id -ne $PID -and $null -ne $p.CPU -and $null -ne $p.StartTime) {
      $before[$p.Id] = @($p.CPU, $p.StartTime.Ticks)
    }
  } catch {}
}
Start-Sleep -Milliseconds ${sampleMs}
$elapsed = $clock.Elapsed.TotalSeconds
$rows = @(
  foreach ($p in (Get-Process)) {
    try {
      $old = $before[$p.Id]
      if ($null -ne $old -and $null -ne $p.CPU -and $null -ne $p.StartTime -and $old[1] -eq $p.StartTime.Ticks) {
        @{ name = $p.ProcessName; cpu = [math]::Max(0, ($p.CPU - $old[0]) * 100 / $elapsed); bytes = $p.WorkingSet64 }
      }
    } catch {}
  }
)
ConvertTo-Json -InputObject $rows -Compress
`;

function processRow(raw: unknown, cores: number): StatusProcess | undefined {
  if (!raw || typeof raw !== "object" || !("name" in raw) || !("cpu" in raw) || !("bytes" in raw)) return;
  const { name, cpu, bytes } = raw;
  if (typeof name !== "string" || typeof cpu !== "number" || !Number.isFinite(cpu) || cpu < 0 ||
      typeof bytes !== "number" || !Number.isSafeInteger(bytes) || bytes < 0) return;
  const basename = path.win32.basename(path.posix.basename(name.trim()));
  const label = basename.replace(/[^\p{L}\p{M}\p{N} _.+()@#&-]/gu, "").trim().slice(0, 80);
  if (!label) return;
  return { name: label, cpuPercent: usage(cpu / cores), memoryBytes: bytes };
}

export function parseDeviceProcesses(output: string, host: MiBoDeviceStatus["platform"], cores: number): StatusProcess[] {
  let rows: unknown[];
  if (host === "win32") {
    const data: unknown = JSON.parse(output.replace(/^\uFEFF/u, ""));
    if (!Array.isArray(data)) throw new Error("进程占用回执格式有误。");
    rows = data;
  } else {
    rows = output.split(/\r?\n/u).flatMap(line => {
      const match = /^\s*(\d+(?:\.\d+)?)\s+(\d+)\s+(.+?)\s*$/u.exec(line);
      return match ? [{ name: match[3], cpu: Number(match[1]), bytes: Number(match[2]) * 1024 }] : [];
    });
  }
  const processes = rows.map(row => processRow(row, cores)).filter(row => row !== undefined);
  const top = processes.sort((a, b) => b.cpuPercent - a.cpuPercent || b.memoryBytes - a.memoryBytes).slice(0, 3);
  const byMemory = processes.sort((a, b) => b.memoryBytes - a.memoryBytes);
  for (const item of byMemory) {
    if (top.length >= 5) break;
    if (!top.includes(item)) top.push(item);
  }
  return top;
}

export function deviceCpuUsage(before: CpuInfo[], after: CpuInfo[]) {
  if (!before.length || before.length !== after.length) return null;
  let idle = 0, total = 0;
  for (let i = 0; i < before.length; i++) {
    const old = before[i].times, current = after[i].times;
    const deltas = (["user", "nice", "sys", "idle", "irq"] as const).map(key => current[key] - old[key]);
    if (deltas.some(value => value < 0 || !Number.isFinite(value))) return null;
    idle += current.idle - old.idle;
    total += deltas.reduce((a, b) => a + b, 0);
  }
  return total > 0 ? usage(100 * (total - idle) / total) : null;
}

export async function sampleMiBoDeviceStatus(signal: AbortSignal): Promise<MiBoDeviceStatus> {
  if (!platform) throw new Error("目标系统暂不支持设备状态查询。");
  const before = os.cpus();
  const options = { signal, maxBuffer: 512 * 1024, timeout: 8_000, windowsHide: true };
  const sampleProcesses = async () => {
    if (platform === "win32") {
      const systemRoot = process.env.SystemRoot ?? "";
      if (!/^[a-z]:\\/iu.test(systemRoot)) throw new Error("未确认 Windows 系统目录。");
      const shell = path.win32.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
      return run(shell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", windowsProbe], options);
    }
    return run("/bin/ps", ["-A", "-o", "pcpu=", "-o", "rss=", "-o", "comm="], {
      ...options, env: { ...process.env, LC_ALL: "C" },
    });
  };
  const [processes, after] = await Promise.all([
    sampleProcesses().catch(() => undefined),
    delay(sampleMs, undefined, { signal }).then(() => os.cpus()),
  ]);
  signal.throwIfAborted();
  const logicalCores = Math.max(1, Math.min(4096, after.length));
  const totalBytes = os.totalmem();
  let top: StatusProcess[] = [];
  try { if (processes) top = parseDeviceProcesses(processes.stdout, platform, logicalCores); }
  catch { /* A process probe failure must not invent any per-process data. */ }
  const free = Math.min(totalBytes, os.freemem());
  return miBoDeviceStatus.parse({
    platform, sampledAt: Date.now(), cpu: { usagePercent: deviceCpuUsage(before, after), logicalCores },
    // libuv returns free pages on macOS, not all memory that can be reclaimed.
    memory: platform === "darwin" ? { totalBytes, freeBytes: free } : { totalBytes, availableBytes: free },
    // macOS ps decays a rolling average; Linux ps reports a lifetime average.
    processCpuBasis: platform === "win32" ? "recent-sample" : platform === "darwin" ? "weighted-average" : "since-start",
    processes: top,
  });
}

// The live grant belongs to this paired device and is checked again after sampling.
export async function readMiBoDeviceStatus(
  payload: unknown, expiresAt: number, signal: AbortSignal, allowed: () => boolean,
  sample = sampleMiBoDeviceStatus,
) {
  miBoDeviceStatusInput.parse(payload);
  function check() {
    signal.throwIfAborted();
    if (Date.now() >= expiresAt) throw new Error("设备指令已过期。");
    if (!allowed()) throw new Error("未获准操作这台设备。请在这台电脑的 MiBo 设置里核对设备授权。");
  }
  check();
  const result = await sample(signal).catch(error => {
    signal.throwIfAborted();
    throw error;
  });
  check();
  return result;
}
