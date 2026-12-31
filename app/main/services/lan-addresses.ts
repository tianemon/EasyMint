import * as os from "node:os";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { promisify } from "node:util";

const exec = promisify(execFile);
const virtualAdapter = /(?:^utun\d|^tun\d|^tap\d|vpn|wireguard|wintun|tailscale|zerotier|hyper-v|vethernet|wsl|vmware|virtualbox|vbox|docker|^br-|^veth|^bridge|^ppp)/i;
const physicalAdapterName = /^(?:en\d+|eth\d+|wlan\d+|wi-?fi|ethernet|以太网|有线连接|无线局域网)/i;

/** Keep every private IPv4 as a fallback, but put likely physical adapters first. */
export function orderedLanAddresses(interfaces: ReturnType<typeof os.networkInterfaces>, excludeVirtual = false): string[] {
  const found: Array<{ address: string; rank: number; order: number }> = [];
  for (const [name, entries] of Object.entries(interfaces)) {
    const virtual = virtualAdapter.test(name);
    if (excludeVirtual && virtual) continue;
    const physical = physicalAdapterName.test(name);
    for (const entry of entries ?? []) {
      if (entry.family !== "IPv4" || entry.internal) continue;
      const [a, b] = entry.address.split(".").map(Number);
      if (a !== 10 && !(a === 172 && b >= 16 && b <= 31) && !(a === 192 && b === 168)) continue;
      found.push({ address: entry.address, rank: virtual ? 2 : physical ? 0 : 1, order: found.length });
    }
  }
  found.sort((a, b) => a.rank - b.rank || a.order - b.order);
  return [...new Set(found.map(item => item.address))];
}

export function selectPhysicalLanAddresses(interfaces: ReturnType<typeof os.networkInterfaces>, adapterNames: readonly string[]): string[] {
  const names = new Set(adapterNames.map(name => name.toLowerCase()));
  return orderedLanAddresses(Object.fromEntries(Object.entries(interfaces).filter(([name]) => names.has(name.toLowerCase()))));
}

/** Pairing UI uses actual hardware adapters. The HTTP policy still accepts existing LAN connections. */
export async function physicalLanAddresses(): Promise<string[]> {
  const interfaces = os.networkInterfaces();
  let names: string[];
  try {
    if (process.platform === "win32") {
      const { stdout } = await exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
        "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new(); ConvertTo-Json -Compress -InputObject @((Get-NetAdapter -Physical | Where-Object Status -eq 'Up').Name)"],
      { windowsHide: true, timeout: 8000 });
      const parsed: unknown = JSON.parse(stdout);
      if (!Array.isArray(parsed) || parsed.some(name => typeof name !== "string")) throw new Error("Unable to read physical network adapters");
      names = parsed;
    } else if (process.platform === "darwin") {
      const { stdout } = await exec("/usr/sbin/networksetup", ["-listallhardwareports"], { timeout: 5000 });
      names = [...stdout.matchAll(/^Device:\s*(\S+)\s*$/gm)].map(match => match[1]!).filter(name => !virtualAdapter.test(name));
    } else if (process.platform === "linux") {
      names = Object.keys(interfaces).filter(name => existsSync(`/sys/class/net/${name}/device`));
    } else {
      names = Object.keys(interfaces).filter(name => physicalAdapterName.test(name) && !virtualAdapter.test(name));
    }
  } catch {
    // If the OS inventory is unavailable, show only recognizable hardware interface names.
    names = Object.keys(interfaces).filter(name => physicalAdapterName.test(name) && !virtualAdapter.test(name));
  }
  return selectPhysicalLanAddresses(os.networkInterfaces(), names);
}
