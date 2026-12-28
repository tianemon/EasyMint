import { createHash, createHmac, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { setImmediate } from "node:timers/promises";
import type {
  PiChoices,
  PiDecision,
  PiEntry,
  PiGroup,
  PiProgress,
  PiImportSummary,
} from "../../shared/pi-config-import";
import type { NativeConfig } from "./native-config";
import { isDeepStrictEqual } from "node:util";
import { readText, type JsonObject, type StagedImport } from "./native-config-storage";

export const hash = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const secret = randomBytes(32);
export const entryId = (group: PiGroup, name: string) => group + ":" + hash(name);
export const safeKey = (k: string) =>
  !!k.trim() && !["constructor", "__proto__", "prototype"].includes(k) && !k.includes("\0");
export const object = (x: unknown): x is JsonObject => !!x && typeof x === "object" && !Array.isArray(x);
export const inside = (root: string, file: string) => {
  const relative = path.relative(root, file);
  return relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
};

export interface ImportControl {
  signal?: AbortSignal;
  progress?: (phase: PiProgress["phase"], processed: number, total: number) => void;
  owner?: string;
}
interface Copy {
  file: string;
  source: string;
  digest: string;
  convert?: (bytes: Buffer) => Buffer;
}

export class PiPlan {
  readonly entries: PiEntry[] = [];
  readonly values = new Map<string, JsonObject>();
  readonly originals = new Map<string, string | null>();
  readonly copies: Copy[] = [];
  readonly warnings: string[] = [];
  private readonly facts = createHmac("sha256", secret);
  private readonly used = new Set<string>();
  constructor(
    readonly repo: NativeConfig,
    readonly summary: PiImportSummary,
    readonly choices: PiChoices,
    readonly control: ImportControl,
  ) {
    this.track("request", [control.owner, summary.sourceDir, choices]);
    summary.entries = this.entries;
    summary.warnings = this.warnings;
  }
  track(id: string, data: unknown) {
    this.facts.update(JSON.stringify([id, data]) + "\n");
  }
  target(file: string) {
    if (!inside(this.repo.store.getDataDir(), file)) throw Error("目标路径超出配置目录");
    if (!this.originals.has(file)) {
      const before = readText(file);
      this.originals.set(file, before);
      this.track(file, before);
    }
    const data = this.repo.storage.read(file);
    if (readText(file) !== this.originals.get(file)) throw Error("本地配置已变化，请重新预览");
    return data;
  }
  async tick(phase: PiProgress["phase"], processed: number, total: number) {
    this.control.signal?.throwIfAborted();
    if (processed === 0 || processed === total || processed % 16 === 0)
      this.control.progress?.(phase, processed, total);
    await setImmediate();
    this.control.signal?.throwIfAborted();
  }
  entry(
    group: PiGroup,
    id: string,
    label: string,
    status: PiEntry["status"],
    extra: Partial<Omit<PiEntry, "group" | "key" | "status" | "label">> = {},
  ) {
    const key = entryId(group, id);
    const options: PiDecision[] = extra.options ?? (status === "new" ? ["import", "skip"] : ["skip"]);
    const choice = this.choices.decisions?.[key] ?? extra.action ?? options[0];
    const action = options.includes(choice) ? choice : "skip";
    const item = { ...extra, key, group, label, status, action, options };
    this.entries.push(item);
    if (status === "conflict" && action === "skip") this.summary.conflicts++;
    if (status !== "invalid" && status !== "unavailable") this.summary.found = true;
    return item;
  }
  copy(file: string, source: string, digest: string, convert?: Copy["convert"]) {
    const dest = path.resolve(file);
    if (!inside(this.repo.store.getDataDir(), dest) || this.used.has(dest))
      throw Error("导入目标重复或无效，请调整选择");
    this.used.add(dest);
    this.copies.push({ file: dest, source, digest, convert });
  }
  finish() {
    // No raw credentials or reusable credential fingerprints cross IPC.
    this.track("result", [this.entries, this.warnings, this.summary.skippedSettings, this.summary.skippedMcpServers]);
    this.summary.revision = this.facts.digest("hex");
    return this;
  }
  async apply() {
    const dir = await fs.promises.mkdtemp(path.join(this.repo.store.getDataDir(), ".pi-import-"));
    const staged: StagedImport[] = [];
    try {
      await this.tick("stage", 0, this.copies.length);
      for (const copy of this.copies) {
        if (!(await fs.promises.lstat(copy.source)).isFile()) throw Error("文件来源已改变，请重新预览");
        const raw = await fs.promises.readFile(copy.source);
        if (hash(raw) !== copy.digest) throw Error("来源已改变，请重新预览");
        const bytes = copy.convert ? copy.convert(raw) : raw;
        const file = path.join(dir, String(staged.length));
        await fs.promises.writeFile(file, bytes, { flag: "wx", mode: 0o600, flush: true });
        staged.push({ file: copy.file, staged: file, hash: hash(bytes) });
        await this.tick("stage", staged.length, this.copies.length);
      }
      this.control.signal?.throwIfAborted();
      this.control.progress?.("commit", 0, 1);
      this.summary.backup = await this.repo.storage.commit(
        this.values,
        "pi-import",
        this.originals,
        undefined,
        () => {
          for (const [file, value] of this.values) {
            if (!isDeepStrictEqual(this.repo.storage.read(file), JSON.parse(JSON.stringify(value))))
              throw Error("导入设置未通过回读校验");
          }
          for (const { file, staged: temp } of staged) {
            const a = fs.statSync(file),
              b = fs.statSync(temp);
            if (a.ino !== b.ino || a.dev !== b.dev) throw Error("导入结果未通过校验");
          }
        },
        staged,
      );
      this.summary.verified = staged.length + this.values.size;
    } finally {
      if (!fs.existsSync(path.join(this.repo.store.getDataDir(), "native-config-transaction.json")))
        await fs.promises.rm(dir, { recursive: true, force: true });
    }
  }
}
