import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { isIPv4 } from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { orderedLanAddresses } from "./lan-addresses";
import { atomicWrite } from "./native-config-storage";
import { preparedWindowsRuntime } from "./windows-runtime";

const run = promisify(execFile);

// Hide virtual adapters when a physical LAN is available. Respect an existing selection.
export function miBoLanAddresses(selected?: string) {
  const interfaces = os.networkInterfaces();
  const physical = orderedLanAddresses(interfaces, true);
  const home = physical.filter(address => address.startsWith("192.168."));
  const choices = home.length ? home : physical.length ? physical : orderedLanAddresses(interfaces);
  if (selected && !choices.includes(selected) && orderedLanAddresses(interfaces).includes(selected)) choices.push(selected);
  return choices;
}

export function resolveMiBoLanHost(saved: string): string | undefined {
  const interfaces = os.networkInterfaces();
  if (orderedLanAddresses(interfaces).includes(saved)) return saved;
  // Only follow an unambiguous DHCP change on the same subnet.
  const old = saved.split(".").map(Number);
  const rows = Object.values(interfaces).flatMap(entries => entries ?? []);
  const matches = orderedLanAddresses(interfaces, true).filter(address => {
    const mask = rows.find(row => row.address === address)?.netmask.split(".").map(Number);
    return mask?.length === 4 && mask.some(Boolean) &&
      address.split(".").every((part, i) => ((Number(part) ^ old[i]) & mask[i]) === 0);
  });
  return matches.length === 1 ? matches[0] : undefined;
}

export async function miBoLanTls(directory: string, address: string) {
  if (!isIPv4(address)) throw new Error("MiBo 局域网主机需要本机 IPv4 地址。");
  const folder = path.join(directory, "lan-tls", address);
  const cert = path.join(folder, "cert.pem");
  const key = path.join(folder, "key.pem");
  if (!existsSync(cert) || !existsSync(key)) {
    const temporary = mkdtempSync(path.join(os.tmpdir(), "em-mibo-tls-"));
    try {
      const config = path.join(temporary, "request.conf");
      const generatedCert = path.join(temporary, "cert.pem");
      const generatedKey = path.join(temporary, "key.pem");
      writeFileSync(config, [
        "[req]", "prompt = no", "distinguished_name = server", "x509_extensions = tls",
        "[server]", "CN = EasyMint MiBo",
        "[tls]", "subjectAltName = IP:" + address, "keyUsage = digitalSignature, keyEncipherment", "extendedKeyUsage = serverAuth",
      ].join("\n"), { mode: 0o600 });
      const windowsRuntime = process.platform === "win32" ? preparedWindowsRuntime() : undefined;
      const bundledOpenSsl = windowsRuntime && ["usr/bin", "mingw64/bin", "clangarm64/bin"]
        .map(directory => path.join(windowsRuntime.root, directory, "openssl.exe")).find(file => existsSync(file));
      const executable = bundledOpenSsl ?? (process.platform === "darwin" ? "/usr/bin/openssl" : "openssl");
      try {
        await run(executable, [
          "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-sha256", "-days", "3650",
          "-config", config, "-keyout", generatedKey, "-out", generatedCert,
        ], { windowsHide: true, timeout: 12_000 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error("未找到 OpenSSL，暂时无法生成局域网证书。请先检查本机命令运行环境。");
        throw error;
      }
      atomicWrite(key, readFileSync(generatedKey, "utf8"));
      atomicWrite(cert, readFileSync(generatedCert, "utf8"));
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  }
  return { cert, key, certificate: readFileSync(cert, "utf8") };
}
