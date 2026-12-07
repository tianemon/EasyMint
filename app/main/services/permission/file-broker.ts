import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import type { Readable, Writable } from "node:stream";

export interface FileDirectory {
  path: string;
  dev: string;
  ino: string;
}

export function captureFileDirectory(directory: string): FileDirectory {
  const actual = fs.realpathSync.native(directory);
  const stat = fs.lstatSync(actual, { bigint: true });
  if (path.relative(directory, actual) || !stat.isDirectory()) throw new Error("文件所属目录已变化，请重试。");
  return { path: actual, dev: String(stat.dev), ino: String(stat.ino) };
}

export function fileBrokerArgs(directory: FileDirectory, file: string,
  output?: { bytes: number; private?: boolean; enterDirectory?: boolean },
): [string, ...string[]] {
  const relative = path.relative(directory.path, file);
  if (!relative || path.isAbsolute(relative) || relative === ".." || relative.startsWith(`..${path.sep}`)) {
    throw new Error("文件不在已授权目录内。");
  }
  return ["-e", fileCommand, "--", JSON.stringify({ directory, relative, output })];
}

// The dedicated process enters each verified directory once. The final read and
// rename use single names relative to its OS working directory.
const fileCommand = String.raw`
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { Transform } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const { directory, relative, output } = JSON.parse(process.argv[1]);
const changed = () => new Error("文件所属目录已变化，请重试。");
const sameFile = (left, right) => left.dev === right.dev && left.ino === right.ino;

function checkDirectory(expected, identity) {
  const stat = fs.statSync(".", { bigint: true });
  if (path.relative(expected, fs.realpathSync.native(".")) || !stat.isDirectory()
      || String(stat.dev) !== String(identity.dev) || String(stat.ino) !== String(identity.ino)) throw changed();
}

async function main() {
  const write = output !== undefined;
  const names = relative.split(path.sep);
  if (names.some(name => !name || name === "." || name === ".." || (process.platform === "win32" && (
      /[:*?"<>|\/]|[ .]$/.test(name) || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name))))) throw changed();
  let expected = directory.path;
  let identity = directory;
  if (output?.enterDirectory) process.chdir(expected);
  checkDirectory(expected, identity);
  const file = names.pop();
  for (const name of names) {
    checkDirectory(expected, identity);
    if (write && !fs.lstatSync(name, { throwIfNoEntry: false })) {
      try { fs.mkdirSync(name); } catch (error) { if (error.code !== "EEXIST") throw error; }
    }
    identity = fs.lstatSync(name, { bigint: true });
    if (!identity.isDirectory()) throw changed();
    process.chdir(name);
    expected = path.join(expected, name);
    checkDirectory(expected, identity);
  }
  if (!write) {
    const handle = await fs.promises.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
    try {
      const actual = await handle.stat({ bigint: true });
      const named = fs.lstatSync(file, { bigint: true });
      checkDirectory(expected, identity);
      if (!actual.isFile() || !named.isFile() || actual.nlink !== 1n || !sameFile(actual, named)) {
        throw new Error("文件读取需要已授权目录内的普通文件。");
      }
      await pipeline(handle.createReadStream(), process.stdout);
    } finally { await handle.close(); }
    return;
  }

  const original = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
  if (original) {
    if (!original.isFile()) throw new Error("只能替换普通文件。");
    fs.accessSync(file, fs.constants.W_OK);
  }
  const stage = ".easymint-write-" + randomUUID();
  const mode = output.private ? 0o600 : original ? Number(original.mode & 0o777n) : 0o666;
  const handle = await fs.promises.open(stage, "wx", mode);
  try {
    const stagingIdentity = await handle.stat({ bigint: true });
    if (original && process.platform !== "win32") await handle.chmod(mode);
    // The final byte is sent only after the host rechecks live authorization.
    // EOF on a failed or cancelled pipe must never publish an incomplete file.
    let remaining = output.bytes;
    let committed = false;
    const frame = new Transform({
      transform(chunk, _, callback) {
        const data = Math.min(remaining, chunk.length);
        remaining -= data;
        if (data !== chunk.length) {
          if (committed || chunk.length !== data + 1 || chunk[data] !== 1) return callback(new Error("文件传输协议无效。"));
          committed = true;
        }
        callback(null, chunk.subarray(0, data));
      },
    });
    await pipeline(process.stdin, frame, handle.createWriteStream());
    if (remaining || !committed) throw new Error("文件传输未完成，未发布输出。");
    await handle.close();
    checkDirectory(expected, identity);
    const current = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
    const staged = fs.lstatSync(stage, { bigint: true });
    if ((original ? !current || !sameFile(original, current) || original.mtimeNs !== current.mtimeNs : current)
        || !sameFile(stagingIdentity, staged) || staged.nlink !== 1n) throw new Error("文件在传输期间已变化，请重试。");
    fs.renameSync(stage, file);
  } finally {
    try { await handle.close(); } finally { fs.rmSync(stage, { force: true }); }
  }
}

process.exitCode = 1;
main().then(() => { process.exitCode = 0; }, error => { console.error(error.message); });
`;

export async function sendFileToBroker(
  input: Readable, stdin: Writable, signal: AbortSignal, authorizeCommit: () => void | Promise<void>,
): Promise<void> {
  await pipeline(input, stdin, { signal, end: false });
  signal.throwIfAborted();
  await authorizeCommit();
  signal.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    stdin.end(Buffer.from([1]), (error?: Error | null) => error ? reject(error) : resolve());
  });
}
