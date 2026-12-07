import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { isIPv4 } from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { atomicWrite } from "./native-config-storage";
import { preparedWindowsRuntime } from "./windows-runtime";

const run = promisify(execFile);

export function miBoLanAddresses() {
  return Object.values(os.networkInterfaces()).flatMap(rows => (rows ?? [])
    .filter(row => row.family === "IPv4" && !row.internal && /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2[0-9]|3[01])\.)/u.test(row.address))
    .map(row => row.address));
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
