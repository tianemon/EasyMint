import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deployMiBoBySsh, inviteMiBoBySsh, testMiBoSsh, sshTargetSchema } from "./mibo-ssh";

const calls = vi.hoisted(() => ({ exec: vi.fn(), spawn: vi.fn() }));
vi.mock("node:child_process", async original => {
  const { promisify } = await import("node:util");
  return { ...await original<typeof import("node:child_process")>(), spawn: calls.spawn,
    execFile: Object.assign(vi.fn(), { [promisify.custom]: calls.exec }) };
});
vi.mock("./mibo-lan", () => ({ miBoLanTls: async () => ({ cert: "fixture-cert.pem", key: "fixture-key.pem" }) }));

const version = "1.8.0";
const invite = "M".repeat(43);
const bundle = Buffer.from("portable MiBo test bundle");
const digest = createHash("sha256").update(bundle).digest("hex");
let home: string;
let file: string;

beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "em-mibo-ssh-test-"));
  file = path.join(home, "mibo-deploy.tar.gz");
  writeFileSync(file, bundle);
  calls.exec.mockReset();
  calls.spawn.mockReset();
  vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("unexpected artifact download"); }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(home, { recursive: true, force: true });
});

it("detects Windows OpenSSH without an OS field and ignores old saved platform hints",async()=>{
  calls.exec.mockRejectedValueOnce({code:1,stderr:"uname not found"}).mockResolvedValueOnce({stdout:"Win32NT"});
  await expect(testMiBoSsh({host:"saved"})).resolves.toEqual({tested:true,platform:"windows"});
  calls.exec.mockResolvedValueOnce({stdout:"Linux"});
  await expect(testMiBoSsh({host:"saved",platform:"windows"})).resolves.toEqual({tested:true,platform:"linux"});
  expect(calls.spawn).not.toHaveBeenCalled();
});

it("does not select an installer on an unsupported system or retry a rejected SSH login",async()=>{
  calls.exec.mockResolvedValueOnce({stdout:"Darwin"});
  await expect(testMiBoSsh({host:"mac"})).rejects.toThrow("不是受支持");
  calls.exec.mockRejectedValueOnce({code:255,stderr:"permission denied"});
  await expect(testMiBoSsh({host:"saved"})).rejects.toThrow("permission denied");
  expect(calls.exec).toHaveBeenCalledTimes(2);
});

it.each([undefined, "cloud", "lan", "local"] as const)("uploads and installs the Linux bundle with deployment mode %s", async deploymentMode => {
  calls.exec.mockResolvedValue({ stdout: "Linux\n" });
  const chunks: Buffer[] = [];
  calls.spawn.mockImplementation(() => {
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn(),
    });
    child.stdin.on("data", chunk => chunks.push(chunk));
    child.stdin.on("end", () => {
      child.stderr.write("MIBO_USER_LINGER=yes\n");
      child.emit("close", 0);
    });
    return child;
  });
  const target = sshTargetSchema.parse({ host: "fixture-linux", user: "deploy", port: 2222, deploymentMode });
  await expect(deployMiBoBySsh(target, version, file)).resolves.toEqual({ platform: "linux", lingering: true });
  expect(calls.exec).toHaveBeenCalledOnce();
  expect(calls.exec.mock.calls[0]![1]).toEqual(expect.arrayContaining(["deploy@fixture-linux", "2222", "uname -s"]));
  expect(Buffer.concat(chunks)).toEqual(bundle);
  const install = calls.spawn.mock.calls[0]![1].at(-1);
  expect(install).toContain(digest);
  expect(install).toContain(`./install.sh '${version}'${deploymentMode ? ` '${deploymentMode}'` : ''} >&2`);
  expect(install).not.toContain(" invite");
  expect(fetch).not.toHaveBeenCalled();
});

it.each([undefined, "cloud", "lan", "local"] as const)("uses the same Windows archive with separate TLS and deployment mode %s", async deploymentMode => {
  let setupScript = "";
  calls.exec.mockImplementation(async (tool: string, args: string[]) => {
    if (tool === "scp") return { stdout: "" };
    const encoded = args.at(-1)!.split(" ").at(-1)!;
    const script = Buffer.from(encoded, "base64").toString("utf16le");
    if (script.includes("MIBO_WINDOWS_ADDRESS=")) return { stdout: "MIBO_WINDOWS_ADDRESS=10.20.1.15" };
    if (script.includes("MIBO_WINDOWS_STAGE=")) return { stdout: "MIBO_WINDOWS_STAGE=C:\\Temp\\em-mibo-ssh-" + "a".repeat(32) };
    setupScript = script;
    return { stdout: "MIBO_WINDOWS_READY=" + JSON.stringify({ url: "https://10.20.1.15:47779", certificate: "fixture tls" }) };
  });
  const target = sshTargetSchema.parse({ host: "fixture-windows", platform: "windows", deploymentMode });
  await expect(deployMiBoBySsh(target, version, file)).resolves.toMatchObject({ platform: "windows" });
  const copies = calls.exec.mock.calls.filter(([tool]) => tool === "scp");
  expect(copies.map(([, args]) => args.at(-2))).toEqual([file, "fixture-cert.pem", "fixture-key.pem"]);
  expect(setupScript).toContain(digest);
  expect(setupScript).toContain(`-Version '${version}'`);
  if (deploymentMode) expect(setupScript).toContain(`-DeploymentMode '${deploymentMode}'`);
  else expect(setupScript).not.toContain("-DeploymentMode");
  expect(calls.spawn).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it("gets a fresh invitation over the original SSH connection without uploading the bundle", async () => {
  calls.exec.mockResolvedValue({ stdout: invite + "\n" });
  const target = sshTargetSchema.parse({ host: "fixture-linux", user: "deploy", port: 2222 });
  await expect(inviteMiBoBySsh(target, version)).resolves.toBe(invite);
  const args = calls.exec.mock.calls[0]![1];
  expect(args).toEqual(expect.arrayContaining(["deploy@fixture-linux", "2222"]));
  expect(args.at(-1)).toContain("is-active --quiet easymint-mibo.service");
  expect(args.at(-1)).toContain('"$runtime/mibo" invite');
  expect(calls.spawn).not.toHaveBeenCalled();
});

it("uses the installed Windows task and its runtime directory to issue a new invitation", async () => {
  calls.exec.mockResolvedValue({ stdout: invite });
  const target = sshTargetSchema.parse({ host: "fixture-windows", platform: "windows" });
  await expect(inviteMiBoBySsh(target, version)).resolves.toBe(invite);
  const args = calls.exec.mock.calls[0]![1];
  const script = Buffer.from(args.at(-1).split(" ").at(-1), "base64").toString("utf16le");
  expect(script).toContain("Get-ScheduledTask -TaskName 'EasyMint-MiBo'");
  expect(script).toContain("$versionDir.StartsWith('1.8.0-')");
  expect(script).toContain("(Join-Path $runtime 'mibo-host.cjs') invite");
  expect(calls.exec).toHaveBeenCalledOnce();
});

it("reports missing local deployment resources before contacting the target", async () => {
  const target = sshTargetSchema.parse({ host: "fixture-linux", platform: "linux" });
  await expect(deployMiBoBySsh(target, version, path.join(home, "missing.tar.gz"))).rejects.toThrow("缺少 MiBo 通用部署包");
  expect(calls.exec).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it("rejects an unknown deployment mode without running SSH", async () => {
  const target = sshTargetSchema.parse({ host: "fixture-linux" });
  const invalid = { ...target, deploymentMode: "cloud; invalid" };
  expect(sshTargetSchema.safeParse(invalid).success).toBe(false);
  // The public launcher also validates at the runtime boundary before building the shell command.
  await expect(deployMiBoBySsh(invalid as typeof target, version, file)).rejects.toThrow();
  expect(calls.exec).not.toHaveBeenCalled();
  expect(calls.spawn).not.toHaveBeenCalled();
});

it("does not upload an archive that differs from the release manifest",async()=>{
  await expect(deployMiBoBySsh(sshTargetSchema.parse({host:"example.invalid"}),version,file,"0".repeat(64))).rejects.toThrow("校验失败");
  expect(calls.exec).not.toHaveBeenCalled();expect(calls.spawn).not.toHaveBeenCalled();
});
