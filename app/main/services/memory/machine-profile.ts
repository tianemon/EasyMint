/**
 * 本机档案（环境态）：只采集变化慢的项，变化快的（磁盘余量、端口、进程）一律不入档。
 *
 * 依赖外部命令与平台判定，按项目测试纪律必须参数注入，不在模块内裸调 process.platform。
 */
import { createHash } from "node:crypto";

export interface MachineProbe {
  platform: string;
  arch: string;
  env?: Record<string, string | undefined>;
  /** 执行一次只读命令，返回去掉首尾空白的 stdout；失败返回 null。 */
  run(command: string): Promise<string | null> | string | null;
}

export interface MachineProfile {
  cpu?: string;
  cores?: number;
  memoryGb?: number;
  os?: string;
  arch: string;
  shell?: string;
  tools: Record<string, string>;
  fingerprint: string;
}

export const MACHINE_TOOL_COMMANDS: ReadonlyArray<{ name: string; command: string; pattern: RegExp }> = [
  { name: "node", command: "node -v", pattern: /v?\d+\.\d+\.\d+/u },
  { name: "npm", command: "npm -v", pattern: /\d+\.\d+\.\d+/u },
  { name: "pnpm", command: "pnpm -v", pattern: /\d+\.\d+\.\d+/u },
  { name: "git", command: "git --version", pattern: /\d+\.\d+(?:\.\d+)?/u },
];

function number(value: string | null): number | undefined {
  if (!value) return undefined;
  const match = value.match(/\d+(?:\.\d+)?/u);
  return match ? Number(match[0]) : undefined;
}

function bytesToGb(value: string | null): number | undefined {
  const bytes = number(value);
  if (!bytes) return undefined;
  return Math.round(bytes / 1024 ** 3);
}

async function collectDarwin(probe: MachineProbe): Promise<Partial<MachineProfile>> {
  const [name, version, cpu, cores, bytes] = await Promise.all(
    [
      "sw_vers -productName",
      "sw_vers -productVersion",
      "sysctl -n machdep.cpu.brand_string",
      "sysctl -n hw.ncpu",
      "sysctl -n hw.memsize",
    ].map((command) => probe.run(command)),
  );
  return {
    cpu: cpu ?? undefined,
    cores: number(cores),
    memoryGb: bytesToGb(bytes),
    os: name ? `${name} ${version ?? ""}`.trim() : undefined,
  };
}

async function collectLinux(probe: MachineProbe): Promise<Partial<MachineProfile>> {
  const [cpuLine, pretty, memoryKb, cores] = await Promise.all(
    [
      "grep -m1 'model name' /proc/cpuinfo",
      "grep -m1 '^PRETTY_NAME=' /etc/os-release",
      "grep -m1 MemTotal /proc/meminfo",
      "nproc",
    ].map((command) => probe.run(command)),
  );
  const kb = number(memoryKb);
  return {
    cpu: cpuLine?.split(":").slice(1).join(":").trim() || undefined,
    cores: number(cores),
    memoryGb: kb ? Math.round(kb / 1024 ** 2) : undefined,
    os: pretty ? pretty.replace(/^PRETTY_NAME=|^"|"$/gu, "") : ((await probe.run("uname -srm")) ?? undefined),
  };
}

// Bundle the slow Windows queries in one process and emit UTF-8 across UI locales.
const WINDOWS_MACHINE_PROFILE = Buffer.from(
  [
    "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)",
    "$ErrorActionPreference='SilentlyContinue'",
    "[pscustomobject]@{cpu=(Get-CimInstance Win32_Processor | Select-Object -First 1 -ExpandProperty Name); os=(Get-CimInstance Win32_OperatingSystem).Caption; memory=(Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory} | ConvertTo-Json -Compress",
  ].join("; "),
  "utf16le",
).toString("base64");

async function collectWindows(probe: MachineProbe): Promise<Partial<MachineProfile>> {
  const cores = number(probe.env?.NUMBER_OF_PROCESSORS ?? null);
  const raw = await probe.run(
    `powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand ${WINDOWS_MACHINE_PROFILE}`,
  );
  if (!raw) return { cores };
  try {
    const profile = JSON.parse(raw) as { cpu?: string; os?: string; memory?: number } | null;
    return {
      cpu: profile?.cpu || undefined,
      os: profile?.os || undefined,
      memoryGb: profile?.memory ? Math.round(profile.memory / 1024 ** 3) : undefined,
      cores,
    };
  } catch {
    return { cores };
  }
}

async function collectTools(probe: MachineProbe): Promise<Record<string, string>> {
  const tools: Record<string, string> = {};
  const outputs = await Promise.all(MACHINE_TOOL_COMMANDS.map(({ command }) => probe.run(command)));
  for (const [index, { name, pattern }] of MACHINE_TOOL_COMMANDS.entries()) {
    const raw = outputs[index];
    const match = raw?.match(pattern);
    if (match) tools[name] = match[0].replace(/^v/u, "");
  }
  return tools;
}

export function machineFingerprint(profile: Omit<MachineProfile, "fingerprint">): string {
  const parts = [
    profile.cpu ?? "",
    String(profile.cores ?? ""),
    String(profile.memoryGb ?? ""),
    profile.os ?? "",
    profile.arch,
    profile.shell ?? "",
    Object.entries(profile.tools)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => `${key}=${value}`)
      .join(","),
  ];
  return createHash("sha1").update(parts.join("|")).digest("hex").slice(0, 16);
}

export async function collectMachineProfile(probe: MachineProbe): Promise<MachineProfile> {
  const [base, tools] = await Promise.all([
    probe.platform === "darwin"
      ? collectDarwin(probe)
      : probe.platform === "win32"
        ? collectWindows(probe)
        : collectLinux(probe),
    collectTools(probe),
  ]);
  const shell = probe.env?.SHELL ?? probe.env?.ComSpec;
  const partial: Omit<MachineProfile, "fingerprint"> = {
    ...base,
    arch: probe.arch,
    shell: shell || undefined,
    tools,
  };
  return { ...partial, fingerprint: machineFingerprint(partial) };
}

/** 指纹未变即视为无需刷新；这是环境态唯一的失效判据。 */
export function machineChanged(previous: string | undefined, next: MachineProfile): boolean {
  return previous !== next.fingerprint;
}

/** 渲染为带自动块标记的一节正文。 */
export function renderMachineSection(profile: MachineProfile): string {
  const spec = [
    profile.cpu,
    profile.cores ? `${profile.cores} 核` : undefined,
    profile.memoryGb ? `${profile.memoryGb}GB` : undefined,
    profile.os,
    `(${profile.arch})`,
  ].filter(Boolean);
  const lines: string[] = [];
  if (spec.length) lines.push(`- ${spec.join(" · ")}`);
  const tools = Object.entries(profile.tools)
    .map(([key, value]) => `${key} ${value}`)
    .join(" · ");
  if (tools) lines.push(`- 工具链 ${tools}`);
  if (profile.shell) lines.push(`- shell ${profile.shell}`);
  const text = lines.join("\n");
  return text;
}
