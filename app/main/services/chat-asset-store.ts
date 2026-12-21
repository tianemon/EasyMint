import { createHash, randomUUID } from "node:crypto";
import {
  copyFile,
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  lstat,
  unlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { constants, type Stats } from "node:fs";
import {
  MAX_INLINE_HTML_BYTES,
  assetFormat,
  assetRef,
  type AssetVersion,
} from "../../shared/chat-assets";
import { emHome } from "../utils/paths";
import { resolveAssetFile } from "./chat-asset-files";

export interface AssetSource {
  sessionId: string;
  entryId: string;
  callId: string;
}
export interface AssetProject {
  id: string;
  path: string;
}
export function deliveryId(source: AssetSource) {
  const hash = createHash("sha256")
    .update(source.sessionId + "\0" + source.entryId + "\0" + source.callId)
    .digest("hex");
  return [
    hash.slice(0, 8),
    hash.slice(8, 12),
    "4" + hash.slice(13, 16),
    "a" + hash.slice(17, 20),
    hash.slice(20, 32),
  ].join("-");
}
export function chatAssetDirectory(project: AssetProject) {
  return path.join(emHome(), "chat-assets", createHash("sha256").update(project.id).digest("hex"));
}
function grantFile(project: AssetProject, file: string) {
  return path.join(
    chatAssetDirectory(project),
    "file-grants",
    createHash("sha256").update(file).digest("hex") + ".json",
  );
}
export async function hasFileGrant(project: AssetProject, file: string): Promise<boolean> {
  try {
    const saved = JSON.parse(await readFile(grantFile(project, file), "utf8"));
    const current = await stat(file);
    return saved.dev === current.dev && saved.ino === current.ino && current.isFile();
  } catch {
    return false;
  }
}
export async function grantFileAccess(project: AssetProject, file: string) {
  const info = await stat(file);
  const dest = grantFile(project, file);
  await mkdir(path.dirname(dest), { recursive: true, mode: 0o700 });
  const stage = await mkdtemp(path.join(path.dirname(dest), ".grant-"));
  try {
    const record = path.join(stage, "file");
    await writeFile(record, JSON.stringify({ dev: info.dev, ino: info.ino }), {
      mode: 0o600,
    });
    await rename(record, dest);
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
function assetDir(project: AssetProject, id: string) {
  if (!assetRef(id + "/1")) throw new Error("Invalid asset identifier");
  return path.join(chatAssetDirectory(project), id);
}
async function dirs(dir: string) {
  try {
    return (await readdir(dir, { withFileTypes: true }))
      .filter((x) => x.isDirectory())
      .map((x) => x.name);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}
function versionFile(folder: string, filename: string) {
  return path.join(folder, "content" + path.extname(filename).toLowerCase());
}
export async function readVersion(
  project: AssetProject,
  assetId: string,
  version: number,
): Promise<AssetVersion> {
  if (!assetRef(assetId + "/" + version)) throw new Error("Invalid asset version");
  const folder = path.join(assetDir(project, assetId), String(version));
  const meta: AssetVersion = JSON.parse(await readFile(path.join(folder, "record.json"), "utf8"));
  if (
    meta.assetId !== assetId ||
    meta.version !== version ||
    typeof meta.filename !== "string" ||
    path.basename(meta.filename) !== meta.filename ||
    assetFormat(meta.filename)?.[0] !== meta.kind ||
    typeof meta.title !== "string" ||
    typeof meta.sourcePath !== "string" ||
    typeof meta.createdAt !== "string" ||
    (meta.referenceOnly && (!meta.currentFile || meta.inlineOnly || version !== 1)) ||
    (meta.replyLinks !== undefined &&
      (!Array.isArray(meta.replyLinks) ||
        meta.replyLinks.some((link) => typeof link !== "string" || link.length > 4096))) ||
    !meta.sessionId ||
    !meta.entryId ||
    !meta.callId
  )
    throw new Error("Invalid asset record");
  return meta;
}
export function fileIdentity(info: Stats): string {
  return [info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs].join("/");
}
const pendingCopies = new Map<string, Promise<string>>();

async function openOwnedCopy(root: string, filename: string, byteFile: string) {
  // Normalize the configured home (e.g. /var on macOS), but reject redirected descendants.
  let owned = await realpath(emHome());
  for (const part of path.relative(emHome(), root).split(path.sep)) {
    owned = path.join(owned, part);
    await mkdir(owned, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
    if (!(await lstat(owned)).isDirectory() || await realpath(owned) !== owned)
      throw new Error("Delivery view directory moved");
  }
  const manifest = path.join(owned, "latest.json");
  try {
    const record = await lstat(manifest);
    if (record.isFile() && record.size < 4096) {
      const { name, identity, source } = JSON.parse(await readFile(manifest, "utf8"));
      if (typeof name === "string" && /^view-[a-zA-Z0-9]{6}$/.test(name) && source === fileIdentity(await stat(byteFile))) {
        const cached = path.join(owned, name, filename);
        const info = await lstat(cached);
        if (info.isFile() && (await realpath(cached)) === cached && fileIdentity(info) === identity)
          return cached;
      }
    }
  } catch {
    // Missing/corrupt ownership metadata or an edited copy is never a reason to delete that copy.
  }

  const folder = await mkdtemp(path.join(owned, "view-"));
  const file = path.join(folder, filename);
  const pending = path.join(owned, ".latest-" + randomUUID());
  try {
    const source = fileIdentity(await stat(byteFile));
    await copyFile(byteFile, file, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL);
    await chmod(file, 0o600);
    if (fileIdentity(await stat(byteFile)) !== source) throw new Error("Delivery changed during copy");
    await writeFile(pending, JSON.stringify({
      name: path.basename(folder), identity: fileIdentity(await stat(file)), source,
    }), { flag: "wx", mode: 0o600 });
    await rename(pending, manifest);
    // This path can remain in an external editor or clipboard after EasyMint exits.
    // Without a close/release signal, keep exposed copies rather than age-deleting them.
    return file;
  } catch (error) {
    await unlink(pending).catch(() => {});
    await rm(folder, { force: true, recursive: true });
    throw error;
  }
}
/** A native editor may save in place. Give it the current original or an editable
 * copy of the pinned version, never the only copy of a historical snapshot. */
export async function externalVersionFile(
  project: AssetProject,
  meta: AssetVersion,
  byteFile: string,
): Promise<string> {
  if (meta.sourceIdentity) {
    try {
      const source = await resolveAssetFile(project.path, meta.sourcePath);
      if (source.inside && fileIdentity(await stat(source.file)) === meta.sourceIdentity)
        return source.file;
    } catch {
      /* The original was moved, removed, or changed after delivery. */
    }
  }
  if (path.basename(meta.filename) !== meta.filename || !assetFormat(meta.filename))
    throw new Error("Invalid delivery view name");
  const key = createHash("sha256").update(JSON.stringify([project.id, byteFile, meta.filename])).digest("hex");
  // External edits are neither expendable cache nor part of the project trash operation.
  const root = path.join(emHome(), "delivery-views", key);
  const pending = pendingCopies.get(root);
  if (pending) return pending;
  const next = openOwnedCopy(root, meta.filename, byteFile);
  pendingCopies.set(root, next);
  try { return await next; }
  finally { pendingCopies.delete(root); }
}
export async function snapshotFile(project: AssetProject, meta: AssetVersion): Promise<string> {
  const dir = path.join(assetDir(project, meta.assetId), String(meta.version));
  const expected = versionFile(dir, meta.filename);
  const file = await realpath(expected);
  if (
    file !==
    path.join(
      await realpath(chatAssetDirectory(project)),
      meta.assetId,
      String(meta.version),
      path.basename(expected),
    )
  )
    throw new Error("Asset snapshot moved");
  return file;
}
export async function assetVersions(project: AssetProject, id: string) {
  const versions = (await dirs(assetDir(project, id)))
    .filter((v) => /^[1-9]\d{0,8}$/.test(v))
    .map(Number)
    .sort((a, b) => b - a);
  const records = await Promise.allSettled(versions.map((v) => readVersion(project, id, v)));
  return records.flatMap((record, index) => {
    if (record.status === "fulfilled") return [record.value];
    console.warn("[assets] Unreadable version record", id, versions[index]);
    return [];
  });
}
export function assetSourceKey(sourcePath: string): string {
  return process.platform === "win32" ? sourcePath.toLowerCase() : sourcePath;
}

export async function listAssets(project: AssetProject, sessionId?: string, timeline = false) {
  const result: AssetVersion[] = [];
  for (const id of await dirs(chatAssetDirectory(project))) {
    if (!assetRef(id + "/1")) continue;
    const matches = (await assetVersions(project, id)).filter(
      (v) => (timeline || !v.inlineOnly) && (!sessionId || v.sessionId === sessionId),
    );
    if (timeline) result.push(...matches);
    else if (matches[0]) result.push(matches[0]);
  }
  result.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  if (timeline) return result;
  const paths = new Set<string>();
  return result.filter((record) => {
    if (!record.referenceOnly) return true;
    const source = assetSourceKey(record.sourcePath);
    if (paths.has(source)) return false;
    paths.add(source);
    return true;
  });
}
export interface PublishInput {
  path: string;
  title?: string;
  assetId?: string;
  initialAssetId?: string;
  baseVersion?: number;
  inlineOnly?: boolean;
  display?: "inline" | "card";
  replyLinks?: string[];
  referenceOnly?: boolean;
}
export async function publishAsset(
  project: AssetProject,
  source: AssetSource,
  input: PublishInput,
  check: (file?: string) => Promise<void>,
  validate?: (file: string) => Promise<void | { currentFile?: boolean }>,
) {
  if (!source.sessionId || !source.entryId || !source.callId)
    throw new Error("Missing persistent message source");
  if (
    input.referenceOnly &&
    (input.assetId || input.initialAssetId || input.inlineOnly || input.display === "inline")
  )
    throw new Error("A current-file reference cannot publish a frozen version");
  const id = input.assetId ?? input.initialAssetId ?? deliveryId(source);
  const dir = assetDir(project, id);
  const previous = await assetVersions(project, id);
  const same = previous.find(
    (v) => v.sessionId === source.sessionId && v.entryId === source.entryId && v.callId === source.callId,
  );
  if (same) {
    await check();
    return same;
  }
  const latest = previous[0];
  if (!input.assetId && input.baseVersion !== undefined)
    throw new Error("A revision requires an asset ID");
  if (latest && !latest.inlineOnly && input.inlineOnly)
    throw new Error("Publish a revision of this project asset");
  if ((input.assetId && (!latest || latest.version !== input.baseVersion)) || (!input.assetId && latest))
    throw new Error("Asset version changed; select the latest version");
  const { file, inside } = await resolveAssetFile(project.path, input.path);
  if (!inside) throw new Error("Deliver a file inside this project");
  await check(file);
  const before = await stat(file);
  const filename = path.basename(file);
  const kind = assetFormat(filename)![0];
  if (
    kind === "page" &&
    (input.inlineOnly || input.display === "inline") &&
    before.size > MAX_INLINE_HTML_BYTES
  )
    throw new Error("Inline HTML exceeds the 16 MiB preview limit");
  if (latest && latest.kind !== kind) throw new Error("Cannot change the type of a versioned asset");
  const record: AssetVersion = {
    ...source,
    assetId: id,
    version: (latest?.version ?? 0) + 1,
    kind,
    filename,
    title: input.title?.trim() || latest?.title || filename,
    sourceIdentity: fileIdentity(before),
    sourcePath: path.relative(await realpath(project.path), file),
    inlineOnly: input.inlineOnly ?? false,
    display: input.inlineOnly ? "inline" : (input.display ?? "card"),
    ...(input.referenceOnly ? { currentFile: true, referenceOnly: true } : {}),
    ...(input.replyLinks?.length ? { replyLinks: input.replyLinks } : {}),
    createdAt: new Date().toISOString(),
  };
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const staging = await mkdtemp(path.join(dir, ".pending-"));
  try {
    if (!input.referenceOnly) {
      const dest = versionFile(staging, filename);
      await copyFile(file, dest);
      if (fileIdentity(before) !== fileIdentity(await stat(file)) || (await realpath(file)) !== file)
        throw new Error("Source changed during delivery");
      const validation = await validate?.(dest);
      if (validation?.currentFile) record.currentFile = true;
    }
    await writeFile(path.join(staging, "record.json"), JSON.stringify(record), {
      mode: 0o600,
    });
    await check(file);
    try {
      await rename(staging, path.join(dir, String(record.version)));
    } catch (e) {
      const winner = await readVersion(project, id, record.version).catch(() => null);
      if (
        winner?.callId === source.callId &&
        winner.sessionId === source.sessionId &&
        winner.entryId === source.entryId
      )
        return winner;
      if (winner) throw new Error("Another revision was published; select the latest version");
      throw e;
    }
    return record;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
