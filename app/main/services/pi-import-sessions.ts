import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { getSessionDataHelpers, getSessionManagerClassLite } from "./pi-sdk";
import { entryId, hash, inside, object, type PiPlan } from "./pi-import-plan";
import type { JsonObject } from "./native-config-storage";

const validId = (s: unknown): s is string => typeof s === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(s);
async function transcripts(root: string) {
  const files: string[] = [];
  if (!fs.lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) return files;
  const list = async (folder: string, top: boolean) => {
    for (const e of await fs.promises.readdir(folder, { withFileTypes: true })) {
      const file = path.join(folder, e.name);
      if (e.isFile() && e.name.endsWith(".jsonl")) files.push(file);
      else if (top && e.isDirectory()) await list(file, false);
    }
  };
  await list(root, true);
  return files.sort();
}

// Read only the first line, even for a very long cwd or a fork header.
async function headerId(file: string) {
  const stream = fs.createReadStream(file, { encoding: "utf8", highWaterMark: 4096 });
  let line = "";
  try {
    for await (const chunk of stream) {
      const end = chunk.indexOf("\n");
      line += end < 0 ? chunk : chunk.slice(0, end);
      if (end >= 0) break;
    }
    return JSON.parse(line).id;
  } catch {
    return undefined;
  } finally {
    stream.destroy();
  }
}
function parse(text: string, sdk: Awaited<ReturnType<typeof getSessionDataHelpers>>) {
  const lines = text.split("\n").filter((s) => s.trim());
  const rows: JsonObject[] = lines.map((s) => JSON.parse(s));
  const [head] = rows;
  if (
    !head ||
    head.type !== "session" ||
    !validId(head.id) ||
    typeof head.cwd !== "string" ||
    head.cwd.includes("\0") ||
    !(path.posix.isAbsolute(head.cwd) || path.win32.isAbsolute(head.cwd)) ||
    !Number.isInteger(head.version ?? 1) ||
    (head.version ?? 1) < 1 ||
    (head.version ?? 1) > sdk.currentVersion
  )
    throw Error("header");
  const ids = new Set<string>();
  for (const r of rows.slice(1)) {
    if (
      !object(r) ||
      typeof r.type !== "string" ||
      r.type === "session" ||
      (r.type === "message" && !object(r.message))
    )
      throw Error("entry");
    if (head.version >= 2) {
      if (typeof r.id !== "string" || !r.id || ids.has(r.id) || (r.parentId != null && !ids.has(r.parentId)))
        throw Error("graph");
      ids.add(r.id);
    }
  }
  const entries = sdk.parseSessionEntries(text);
  sdk.migrateSessionEntries(entries);
  const context = sdk.buildSessionContext(entries.filter((e) => e.type !== "session"));
  const title = rows.reverse().find((r) => r.type === "session_info" && typeof r.name === "string")?.name;
  return { head, context, title };
}

export async function scanSessions(plan: PiPlan, providers: Map<string, string | null>) {
  const { repo, summary, choices } = plan;
  const root = path.resolve(choices.sessionDir ?? path.join(summary.sourceDir, "sessions"));
  const destination = path.join(repo.storage.agentDir, "sessions");
  if (inside(repo.store.getDataDir(), root) || inside(root, repo.store.getDataDir()))
    throw Error("导入目录和 EasyMint 数据目录不能重叠");
  const files = await transcripts(root);
  if (!files.length) return;
  const SM = await getSessionManagerClassLite(),
    sdk = await getSessionDataHelpers();
  const existing = new Map<string, string>();
  const targets = await transcripts(destination);
  const total = targets.length + files.length;
  let processed = 0;
  await plan.tick("scan", 0, total);
  for (const file of targets) {
    const id = await headerId(file);
    if (validId(id)) existing.set(id, file);
    await plan.tick("scan", ++processed, total);
  }
  const projectsFile = path.join(repo.store.getDataDir(), "projects.json");
  const projectData = plan.target(projectsFile);
  projectData.projects ??= [];
  if (!Array.isArray(projectData.projects)) throw Error("项目列表格式无效");
  const known = new Set(projectData.projects.map((p: JsonObject) => path.resolve(p.path)));
  const mapped = new Map<string, { cwd: string; available: boolean; key: string }>();
  const batch = new Map<string, string>();
  const fresh = new Set<string>();
  for (const file of files) {
    await plan.tick("scan", ++processed, total);
    const relative = path.relative(root, file);
    let digest: string, text: string, parsed: ReturnType<typeof parse>;
    try {
      const bytes = await fs.promises.readFile(file);
      digest = hash(bytes);
      plan.track(file, digest);
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      parsed = parse(text, sdk);
    } catch {
      summary.invalidSessions++;
      plan.entry("session", relative, relative, "invalid", { note: "会话格式、版本或分支记录无效" });
      continue;
    }
    const { head, context, title } = parsed;
    let mapping = mapped.get(head.cwd);
    if (!mapping) {
      const key = entryId("project", head.cwd);
      const raw = choices.paths?.[key] ?? head.cwd;
      const cwd = path.isAbsolute(raw) ? path.resolve(raw) : raw;
      let valid = path.isAbsolute(cwd) && !inside(repo.store.getDataDir(), cwd);
      let exists = false;
      try {
        const stat = valid ? await fs.promises.stat(cwd) : undefined;
        if (stat) {
          exists = stat.isDirectory();
          valid = exists && !inside(fs.realpathSync(repo.store.getDataDir()), await fs.promises.realpath(cwd));
          plan.track("project:" + head.cwd, [stat.dev, stat.ino]);
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") valid = false;
      }
      const entry = plan.entry("project", head.cwd, head.cwd, known.has(cwd) ? "same" : valid ? "new" : "unavailable", {
        target: cwd,
        note: !valid || !exists ? "目录不存在或在其他设备上，可重新定位" : undefined,
        options: known.has(cwd) ? ["skip"] : valid ? ["import", "skip"] : ["skip"],
      });
      mapping = { cwd, key, available: valid && (known.has(cwd) || entry.action === "import") };
      mapped.set(head.cwd, mapping);
    }
    const { cwd, key: project } = mapping;
    const label = typeof title === "string" && title.trim() ? title : path.basename(file);
    const meta = { project, date: typeof head.timestamp === "string" ? head.timestamp : undefined, target: cwd };
    const provider = context.model?.provider;
    const alias = provider ? providers.get(provider) : undefined;
    const convert = (bytes: Buffer, id: string) => {
      if (id === head.id && cwd === head.cwd && (!alias || alias === provider)) return bytes;
      const lines = bytes.toString("utf8").split("\n");
      lines[0] = JSON.stringify({ ...head, id, cwd });
      if (alias && alias !== provider) {
        for (let i = 1; i < lines.length; i++) {
          if (!lines[i].trim()) continue;
          const r = JSON.parse(lines[i]);
          if (r.type === "model_change" && r.provider === provider) {
            r.provider = alias;
            lines[i] = JSON.stringify(r);
          }
          if (r.type === "message" && r.message?.role === "assistant" && r.message.provider === provider) {
            r.message.provider = alias;
            lines[i] = JSON.stringify(r);
          }
        }
      }
      return Buffer.from(lines.join("\n"));
    };
    const original = convert(Buffer.from(text), head.id);
    const priorFile = existing.get(head.id);
    const prior = priorFile ? await fs.promises.readFile(priorFile) : undefined;
    if (prior) plan.track(priorFile!, hash(prior));
    const previous = prior ? hash(prior) : batch.get(head.id);
    if (previous === hash(original)) {
      summary.duplicates++;
      plan.entry("session", relative, label, "same", meta);
      continue;
    }
    if (alias === null) {
      summary.providerConflictSessions++;
      plan.entry("session", relative, label, "conflict", {
        ...meta,
        note: "供应商冲突或未选择：" + provider,
        requires: entryId("provider", provider!),
      });
      continue;
    }
    if (!mapping.available) {
      plan.entry("session", relative, label, "unavailable", { ...meta, note: "请先选择或定位所属项目" });
      continue;
    }
    const folder = path.join(destination, path.basename(SM.create(cwd).getSessionDir()));
    const fileName = path.basename(file);
    const dest = path.join(folder, fileName);
    const collision = !!previous || fresh.has(dest) || !!fs.lstatSync(dest, { throwIfNoEntry: false });
    // Never splice divergent trees into a possibly open conversation. Preserve
    // both branches and give the incoming snapshot a stable identity on retries.
    const copyId = "pi-" + hash(original).slice(0, 32);
    const next = collision ? path.join(folder, copyId + ".jsonl") : dest;
    if (collision && (existing.has(copyId) || batch.has(copyId))) {
      const saved = existing.get(copyId);
      const seen = saved ? hash(await fs.promises.readFile(saved)) : batch.get(copyId);
      if (seen === hash(convert(Buffer.from(text), copyId))) {
        summary.duplicates++;
        plan.entry("session", relative, label, "same", meta);
        continue;
      }
      plan.entry("session", relative, label, "conflict", { ...meta, note: "本地副本已继续使用，保留原有分支" });
      continue;
    }
    const extended = prior && original.length > prior.length && original.subarray(0, prior.length).equals(prior);
    const entry = plan.entry("session", relative, label, collision ? (extended ? "updated" : "conflict") : "new", {
      ...meta,
      options: collision ? ["skip", "copy"] : ["import", "skip"],
      note: collision ? (extended ? "来源有新消息，可另存完整会话" : "同名或分支不同，可另存完整会话") : undefined,
    });
    if (entry.action === "skip") continue;
    const id = collision ? copyId : head.id;
    batch.set(id, hash(convert(Buffer.from(text), id)));
    fresh.add(next);
    plan.copy(next, file, digest, (b) => convert(b, id));
    summary.sessions++;
    const cache = path.join(repo.store.getDataDir(), "session-cache", id + ".json");
    if (!fs.existsSync(cache)) {
      plan.originals.set(cache, null);
      plan.values.set(cache, {
        permissionMode: "standard",
        contextUsage: 0,
        updatedAt: Date.now(),
        ...(context.model ? { provider: alias ?? provider, model: context.model.modelId } : {}),
        thinkingLevel: context.thinkingLevel,
      });
    }
  }
  for (const { cwd, available } of mapped.values()) {
    if (!available || known.has(cwd)) continue;
    known.add(cwd);
    summary.projects++;
    projectData.projects.push({
      id: randomUUID(),
      name: path.basename(cwd) || cwd,
      path: cwd,
      createdAt: new Date().toISOString(),
      lastOpenedAt: new Date().toISOString(),
      status: "development",
      description: "",
    });
  }
  if (summary.projects) plan.values.set(projectsFile, projectData);
}
