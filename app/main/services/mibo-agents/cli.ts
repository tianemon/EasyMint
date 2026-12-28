import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { ToolDefinition } from "../pi-sdk";

const literal = z.string().refine((v) => !v.includes("\0"));
export const cliSchema = z.strictObject({
  command: literal.refine((v) => v.trim().length > 0),
  args: z.array(literal).optional(),
  source: z.string().min(1).optional(),
  filename: z
    .string()
    .regex(/^[\w-][\w.-]*$/)
    .optional(),
  cwd: literal.optional(),
  parameters: z.record(z.string(), z.unknown()).optional(),
  stdin: z.enum(["json", "text", "none"]).optional(),
});
type Cli = z.infer<typeof cliSchema>;
function contract(cli: Cli) {
  const schema = cli.parameters ?? {
    type: "object",
    properties: { text: { type: "string" } },
    additionalProperties: false,
  };
  if (
    schema.type !== "object" ||
    !schema.properties ||
    Array.isArray(schema.properties) ||
    typeof schema.properties !== "object"
  )
    throw Error("CLI parameters 需要 object 类型和 properties。");
  // Validate the contract before saving it; an invalid definition must not break subsequent session opens.
  return { validate: z.fromJSONSchema(schema), schema: schema as ToolDefinition["parameters"] };
}
export function cliParameters(cli: Cli) {
  return contract(cli).schema;
}
export function inspectCli(cli: Cli) {
  if (cli.cwd && !path.isAbsolute(cli.cwd)) throw Error("cwd 需要主机绝对路径。");
  if (cli.filename && !cli.source) throw Error("filename 需要 source。");
  if (!cli.source && cli.args?.includes("{script}")) throw Error("缺少脚本正文。");
  return cliParameters(cli);
}
// Deliberately a host process, not a sandbox. Shell parsing is never applied to the argument list.
export async function runCli(
  root: string,
  id: string,
  cli: Cli,
  raw: unknown,
  guard: () => void,
  signal?: AbortSignal,
) {
  const args = z.record(z.string(), z.unknown()).parse(raw);
  contract(cli).validate.parse(args);
  const check = () => {
    signal?.throwIfAborted();
    guard();
  };
  check();
  const folder = path.join(root, "cli", z.uuid().parse(id));
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  let temp: string | undefined;
  try {
    let argv = (cli.args ?? []).map((arg) => {
      const match = /^\{([^{}]+)\}$/.exec(arg);
      if (!match || arg === "{script}") return arg;
      const key = match[1];
      if (!Object.hasOwn(args, key)) throw Error("缺少 CLI 参数：" + key);
      return typeof args[key] === "string" ? args[key] : JSON.stringify(args[key]);
    });
    if (cli.source) {
      temp = mkdtempSync(path.join(folder, "run-"));
      const script = path.join(
        temp,
        cli.filename ?? (/^node(?:\.exe)?$/i.test(path.basename(cli.command)) ? "main.cjs" : "main"),
      );
      writeFileSync(script, cli.source, { flag: "wx", mode: 0o700 });
      if (cli.args?.includes("{script}")) argv = argv.map((a, i) => (cli.args![i] === "{script}" ? script : a));
      else argv.unshift(script);
    }
    const stdin = cli.stdin === "none" ? "" : cli.stdin === "text" ? z.string().parse(args.text) : JSON.stringify(args);
    const bundled = cli.command === "node";
    check();
    return await new Promise<{
      exitCode: number | null;
      signal: string | null;
      stdout: string;
      stderr: string;
      cwd: string;
      ok: boolean;
    }>((resolve, reject) => {
      const cwd = cli.cwd ?? folder;
      const proc = spawn(bundled ? process.execPath : cli.command, argv, {
        cwd,
        shell: false,
        windowsHide: true,
        env: bundled && process.versions.electron ? { ...process.env, ELECTRON_RUN_AS_NODE: "1" } : process.env,
        stdio: ["pipe", "pipe", "pipe"],
      });
      const stdout: Buffer[] = [],
        stderr: Buffer[] = [];
      proc.stdout.on("data", (b: Buffer) => stdout.push(b));
      proc.stderr.on("data", (b: Buffer) => stderr.push(b));
      proc.stdin.on("error", (e) => {
        if ((e as NodeJS.ErrnoException).code !== "EPIPE") stderr.push(Buffer.from(e.message));
      });
      let timer: ReturnType<typeof setTimeout> | undefined;
      // A separate process may inherit these pipes and keep "close" pending
      // after the command exits. Only abandon output on an explicit abort.
      const releasePipes = () => {
        proc.stdin.destroy();
        proc.stdout.destroy();
        proc.stderr.destroy();
      };
      proc.once("exit", () => {
        clearTimeout(timer);
        if (signal?.aborted) releasePipes();
      });
      const stop = () => {
        if (proc.exitCode !== null || proc.signalCode !== null) return releasePipes();
        proc.kill();
        timer = setTimeout(() => proc.kill("SIGKILL"), 1500);
        timer.unref();
      };
      signal?.addEventListener("abort", stop, { once: true });
      proc.on("error", reject);
      proc.once("close", (exitCode, reason) => {
        signal?.removeEventListener("abort", stop);
        clearTimeout(timer);
        try {
          check();
        } catch (e) {
          reject(e);
          return;
        }
        resolve({
          ok: exitCode === 0,
          exitCode,
          signal: reason,
          stdout: Buffer.concat(stdout).toString(),
          stderr: Buffer.concat(stderr).toString(),
          cwd,
        });
      });
      proc.stdin.end(stdin);
    });
  } finally {
    if (temp) rmSync(temp, { recursive: true, force: true });
  }
}
