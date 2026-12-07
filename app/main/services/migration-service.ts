/**
 * 项目/会话迁移服务 — 统一封装:扫描 → zip 打包 → 分块传输 → 缓存解压恢复
 *
 * 两端分离设计：
 * - 发送端:统一 prepareAndTransfer(projectPath, deviceId) —— 扫描 + 打包 zip + 传输
 * - 接收端:弹窗确认 → zip 收完整 → 缓存目录校验 → 解压落位 → 会话恢复(cwd 改写)
 *          → 注入系统消息给本机 Mint + 回执;全部恢复成功才删除缓存 zip
 *
 * 可靠性设计:
 * - zip 先整体校验哈希,再解压——中断不产生半成品项目目录(原子性)
 * - 恢复完才删缓存包;失败保留供排查/重试
 * - 单文件分块传输,协议简单(不再有逐文件扁平索引)
 *
 * 传输协议（WS JSON 消息,基于 network-service 通道,加密）:
 *   transfer-request  { fromName, projectName, zipName, zipSize, zipSha256, transferId }
 *   transfer-accept   { transferId }            → 接收端确认(两阶段握手)
 *   transfer-reject   { transferId }
 *   transfer-chunk    { transferId, index, total, data(base64) }  → zip 单文件分块
 *   transfer-complete { transferId }            → 接收端解压恢复完成后:
 *   transfer-done     { transferId, projectPath }  → 回执给发送端
 */

import { EventEmitter } from "node:events";
import type { Readable } from "node:stream";
import * as fs from "node:fs";
import * as path from "node:path";
import * as crypto from "node:crypto";
// archiver 8.0 是 ESM 风格导出 class(ZipArchive)——主进程是 CJS bundle,用 require 取运行时
const { ZipArchive } = require("archiver") as {
  ZipArchive: new (opts?: Record<string, unknown>) => {
    pipe: (w: NodeJS.WritableStream) => void;
    file: (p: string, opts: { name: string; store?: boolean }) => void;
    on: (e: string, cb: (err?: Error) => void) => void;
    finalize: () => Promise<void>;
    abort: () => void;
  };
};
/** unzipper 的 zip 条目(类型局部定义,@types/unzipper 命名空间与 require 运行时不一致) */
interface ZipEntry {
  path: string;
  type: "Directory" | "File";
  autodrain: () => void;
  pipe: (w: NodeJS.WritableStream) => void;
  on: (e: string, cb: (d: Buffer) => void) => void;
}
interface PackedEntry {
  path: string;
  type: "Directory" | "File";
  uncompressedSize: number;
  buffer(): Promise<Buffer>;
  stream(): Readable;
}
const unzipper = require("unzipper") as {
  Parse: () => NodeJS.ReadWriteStream & {
    on(e: "entry", cb: (entry: ZipEntry) => void): NodeJS.ReadWriteStream;
    on(e: "error", cb: (err: Error) => void): NodeJS.ReadWriteStream;
    on(e: "close", cb: () => void): NodeJS.ReadWriteStream;
    on(e: string, cb: (...args: unknown[]) => void): NodeJS.ReadWriteStream;
  };
  Open: { file: (zip: string) => Promise<{ files: PackedEntry[] }> };
};
import { networkService } from "./network-service";
import { broadcast } from "./ipc-broadcast";
import { tryGetPiSessionDir } from "./pi-session";
import { emHome } from "../utils/paths";
import {
  listTurnChangeLocations, MAX_TURN_JOURNAL_BYTES, MAX_TURN_RECORD_BYTES,
  restoreTransferredTurnChange, turnChangeDirectory, turnChangeFileIdentity,
} from "./turn-file-change-store";

// ── 常量 ──
const CHUNK_SIZE = 256 * 1024; // 256KB/块
const MAX_TRANSFER_SIZE = 500 * 1024 * 1024; // 单次传输上限 500MB
const SESSION_PREFIX = ".easymint-session/";
const TURN_CHANGE_PREFIX = `${SESSION_PREFIX}.turn-changes/`;
const TURN_CHANGE_TRANSFER_VERSION = 2; // includes the source path dialect
/** 迁移缓存目录(接收端 zip 落位,恢复成功才删) */
const MIGRATION_CACHE_DIR = path.join(emHome(), "migration-cache");

/** 扫描到的单个文件(带大小 + 排除标记——排除项可见但默认不勾选) */
export interface ScanFileItem {
  relPath: string;
  absPath: string;
  size: number;
  excluded: boolean;
}

/** 主会话条目(会话名从 jsonl 的 session_info 提取,提取失败回退文件名) */
export interface SessionItem {
  file: string;   // jsonl 文件名
  name: string;   // 会话显示名
  mtime: number;  // 修改时间(ms)
}

/** 迁移忽略规则文件(全局配置,类似 .gitignore:每行一项,# 开头为注释) */
const IGNORE_FILE = path.join(emHome(), "migration-ignore");

/** 默认忽略规则模板(首次生成写入;用户可编辑内置项;恢复默认也用它)。
    覆盖常见框架/语言排除项,按需保留或删除 */
export const DEFAULT_IGNORE_CONTENT = `# 迁移忽略项（类似 .gitignore）：每行一个文件/文件夹路径，# 开头为注释
# 支持 * 通配符（如 *.log 匹配任意 .log 文件）
# 迁移扫描时默认不勾选；迁移弹窗内仍可手动勾选；修改保存后下次扫描生效

# ── 通用：版本控制与工具目录 ──
.git
.idea
.vscode
.codegraph
.DS_Store
Thumbs.db

# ── 通用：构建产物与缓存 ──
node_modules
dist
build
temp
coverage
.eslintcache
*.tsbuildinfo

# ── 日志与临时文件 ──
*.log
*.tmp
*.swp
*~

# ── 压缩包与二进制 ──
*.apk
*.exe
*.dmg
*.zip
*.iml
*.rar
*.7z

# ── 敏感文件（默认不迁移，需要时手动勾选） ──
.env
.env.local
.env.*.local
*.pem
*.key

# ── 前端（React/Vue/Next/Vite 等） ──
.next
.nuxt
.vite
out
npm-debug.log*

# ── Python ──
__pycache__
*.pyc
.venv
venv
.pytest_cache
.mypy_cache
.ruff_cache

# ── Java / JVM ──
target
.gradle
out
*.class

# ── Go ──
bin
*.test

# ── Rust ──
target

# ── Flutter / Dart ──
.dart_tool
.packages
.flutter-plugins
.flutter-plugins-dependencies
windows/flutter/ephemeral
android/local.properties

# ── 移动端（iOS/Android） ──
Pods
DerivedData
*.ipa

# ── EasyMint 运行时数据（本机特有/可重建，不随项目迁移；run.json/issues.json/escalation.json 等项目资产保留） ──
.easymint/shell-logs
.easymint/templates
.easymint/brand-tokens
group-sessions
group-sessions.json

# ── EasyMint 项目本身（Electron 构建产物与临时文件，均可重建） ──
dist-electron
temp
`;

/** 规则匹配:精确 / * 通配符(转正则) / 多段路径前缀 / 单段目录或文件任意层级(gitignore 语义) */
function matchRule(rel: string, rule: string): boolean {
  if (rel === rule) return true;
  if (rule.includes("*")) {
    const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`^${rule.split("*").map(esc).join(".*")}$`);
    return re.test(rel);
  }
  if (rule.includes("/")) {
    // 多段路径:目录前缀匹配(如 .easymint/shell-logs 匹配其内部全部)
    return rel.startsWith(rule + "/") || rel.endsWith(rule);
  }
  // 单段:任意层级的同名目录或文件(如 dist、node_modules 出现在子目录也排除)
  return rel.split("/").includes(rule) || rel.endsWith(rule);
}

/** 读取忽略规则文件原始内容(不存在 → 生成默认模板并写入) */
export function readIgnoreFileRaw(): string {
  try {
    return fs.readFileSync(IGNORE_FILE, "utf-8");
  } catch {
    try {
      fs.mkdirSync(path.dirname(IGNORE_FILE), { recursive: true });
      fs.writeFileSync(IGNORE_FILE, DEFAULT_IGNORE_CONTENT);
    } catch { /* 写入失败则返回模板 */ }
    return DEFAULT_IGNORE_CONTENT;
  }
}

/** 保存忽略规则文件(全量覆盖) */
export function saveIgnoreFileRaw(content: string): void {
  fs.mkdirSync(path.dirname(IGNORE_FILE), { recursive: true });
  fs.writeFileSync(IGNORE_FILE, content.endsWith("\n") ? content : content + "\n");
}

/** 从原始内容解析规则(忽略空行/注释) */
function parseIgnoreRules(content: string): string[] {
  return content.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
}

/** 扫描结果:待传文件(含排除标记) + 全部主会话(不含 subagents/) */
export interface ScanResult {
  files: ScanFileItem[];
  sessions: SessionItem[];
  /** 未排除文件总大小(byte) */
  totalSize: number;
  excludedCount: number;
}

/** 从 jsonl 提取会话名(session_info.name)——取最后一个(最近会话名)。
    session_info 在文件中部(每次会话段开头),读前 1MB 覆盖绝大多数;找不到回退空 */
function extractSessionName(filePath: string): string {
  try {
    const fd = fs.openSync(filePath, "r");
    const buf = Buffer.alloc(1024 * 1024);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    let last = "";
    for (const line of buf.subarray(0, n).toString("utf-8").split("\n")) {
      try {
        const obj = JSON.parse(line) as { type?: string; name?: string };
        if (obj?.type === "session_info" && typeof obj.name === "string" && obj.name) last = obj.name;
      } catch { /* 跳过非 JSON 行 */ }
    }
    return last;
  } catch { /* 提取失败,回退文件名 */ }
  return "";
}

// ── 类型 ──
interface MigrationTurnChange {
  sessionFile: string;
  record: string;
  hasJournal: boolean;
  sourceWindows: boolean;
}

type TransferAcceptance = "accepted" | "rejected" | "unsupported" | "timeout";

function isSessionFileName(value: unknown): value is string {
  return typeof value === "string" && value.length > 6 && value.length <= 255
    && value.endsWith(".jsonl") && !/[\\/:*?"<>|\x00-\x1f]/.test(value);
}

function changeArchivePath({ sessionFile, record }: MigrationTurnChange): string {
  return `${TURN_CHANGE_PREFIX}${sessionFile}/${record}`;
}

function validateMigrationSessions(sessionFiles: unknown, turnChanges: unknown): asserts sessionFiles is string[] {
  if (!Array.isArray(sessionFiles) || !sessionFiles.every(isSessionFileName)
    || new Set(sessionFiles.map(name => name.toLowerCase())).size !== sessionFiles.length) throw new Error("迁移会话清单无效");
  if (turnChanges === undefined) return;
  if (!Array.isArray(turnChanges)) throw new Error("迁移文件变更清单无效");
  const sessions = new Set(sessionFiles);
  const records = new Set<string>();
  for (const change of turnChanges) {
    if (!change || !sessions.has(change.sessionFile) || typeof change.record !== "string"
      || !turnChangeFileIdentity(change.record) || typeof change.hasJournal !== "boolean" || typeof change.sourceWindows !== "boolean") {
      throw new Error("迁移文件变更清单无效");
    }
    const key = changeArchivePath(change).toLowerCase();
    if (records.has(key)) throw new Error("迁移文件变更清单存在重复记录");
    records.add(key);
  }
}

function validateChangeEntry(entry: PackedEntry | undefined, limit: number): asserts entry is PackedEntry {
  if (!entry || entry.type !== "File" || !Number.isSafeInteger(entry.uncompressedSize) || entry.uncompressedSize < 1
    || entry.uncompressedSize > limit) throw new Error("迁移包内的文件变更记录缺失或无效");
}

async function readChangeEntry(entry: PackedEntry, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of entry.stream()) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += bytes.length;
    if (size > limit || size > entry.uncompressedSize) throw new Error("迁移包内的文件变更记录大小不符");
    chunks.push(bytes);
  }
  if (size !== entry.uncompressedSize) throw new Error("迁移包内的文件变更记录不完整");
  return Buffer.concat(chunks, size);
}

export interface MigrationManifest {
  fromName: string;          // 发送端设备名
  projectName: string;       // 项目名
  /** 发送端项目绝对路径(迁移通知模板引用旧路径) */
  originPath: string;
  zipName: string;           // zip 文件名
  zipSize: number;           // zip 字节数
  zipSha256: string;         // zip 哈希(接收端校验)
  /** 项目文件预期数(接收端解压后对比,完整性校验) */
  fileCount: number;
  /** 会话 jsonl 文件名列表(接收端必须全部恢复成功) */
  sessionFiles: string[];
  /** Only unexpired records attached to selected sessions; the archive retains their original names. */
  turnChanges?: MigrationTurnChange[];
  createdAt: number;
}

interface PendingTransfer {
  transferId: string;
  fromName: string;
  /** 发送端设备 ID(回执/拒绝用) */
  peerId: string;
  manifest: MigrationManifest;
  /** zip 分块缓存 */
  chunks: Buffer[];
  receivedBytes: number;
  /** 用户确认后的目标路径(acceptTransfer 时设置) */
  targetPath: string;
  /** transfer-complete 已到达但用户尚未确认(两阶段握手:等 accept 时落位) */
  completeArrived?: boolean;
}

class MigrationService extends EventEmitter {
  private pending = new Map<string, PendingTransfer>();
  /** 发送端记录绑定目标设备；终态回执后移除，避免重复回执与记录堆积。 */
  private sentTransfers = new Map<string, { peerId: string; manifest: MigrationManifest; projectPath: string }>();
  /** 发送端两阶段握手:transferId → 等待 accept/reject 的 resolver */
  private acceptWaiters = new Map<string, { peerId: string; resolve: (v: TransferAcceptance) => void; timer: NodeJS.Timeout }>();
  private nextId = 0;

  constructor() {
    super();
    networkService.on("migration-message", (req: { peerId: string; msg: Record<string, unknown> }) => {
      void this.handleProtocolMessage(req.peerId, req.msg).catch((e: unknown) => {
        const reason = e instanceof Error ? e.message : String(e);
        const type = String(req.msg?.type ?? "");
        const transferId = typeof req.msg?.transferId === "string" ? req.msg.transferId : undefined;
        console.error(`[migration] 迁移消息处理失败 peer=${req.peerId} type=${type}:`, reason);
        // 接收侧消息失败:清理 pending 并回「transfer-failed」给发送端——否则发送端等
        // accept/done 回执会永久挂起(30s 超时是最后兜底)。回执方式与 restoreTransfer
        // 的已知失败路径一致,发送端收到后其前端展示失败回执。
        if (transferId && (type === "transfer-request" || type === "transfer-chunk" || type === "transfer-complete")) {
          if (this.pending.get(transferId)?.peerId === req.peerId && this.pending.delete(transferId)) {
            broadcast("migration:failed", { transferId, failures: [reason] });
          }
          networkService.sendToDevice(req.peerId, { type: "transfer-failed", transferId, failures: [reason] });
          return;
        }
        // 对端回执(本机为发送侧)处理失败 → 以失败收尾本机侧,避免发送进度卡在等待态
        if (transferId && this.sentTransfers.get(transferId)?.peerId === req.peerId) {
          this.emit("failed", {
            peerId: req.peerId,
            projectPath: this.sentTransfers.get(transferId)?.projectPath,
            failures: [`处理对端消息失败(${type}): ${reason}`],
          });
          this.sentTransfers.delete(transferId);
        }
      });
    });
  }

  // ── 统一扫描(单一实现,MCP 与手动入口共用) ──

  /** 扫描项目:按全局忽略规则(内置默认 + 用户编辑)收集全部文件(带 excluded 标记) + 全部主会话 jsonl(含名称/时间,不含 subagents/) */
  scanProject(projectPath: string): ScanResult {
    const root = path.resolve(projectPath);
    const files: ScanFileItem[] = [];
    const ignoreRules = parseIgnoreRules(readIgnoreFileRaw());
    const isExcluded = (rel: string): boolean =>
      ignoreRules.some((x) => matchRule(rel, x));
    const walk = (dir: string, prefix: string): void => {
      let entries: fs.Dirent[];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        const rel = prefix ? `${prefix}/${e.name}` : e.name;
        const excluded = isExcluded(rel);
        const full = path.join(dir, e.name);
        if (e.isDirectory()) {
          walk(full, rel);
        } else if (e.isFile()) {
          let size = 0;
          try { size = fs.statSync(full).size; } catch { /* 跳过不可读文件 */ }
          files.push({ relPath: rel, absPath: full, size, excluded });
        }
      }
    };
    walk(root, "");
    // 全部主会话(编码目录根下 jsonl,不含 subagents/ 子会话)——按修改时间倒序(最新在前)
    const sessions: SessionItem[] = [];
    // 本方法同步（迁移面板的扫描入口）：用不抛的 tryGet，未预热时按「无会话」处理，
    // 不让异常逃出去（那会让整块扫描失败）。读目录本身失败仍由下面的 catch 兜住。
    const dir = tryGetPiSessionDir(root);
    if (dir) {
      try {
        const names = fs.readdirSync(dir).filter((f) => f.endsWith(".jsonl")).sort();
        for (const name of names) {
          const abs = path.join(dir, name);
          let mtime = 0;
          try { mtime = fs.statSync(abs).mtimeMs; } catch { continue; }
          sessions.push({ file: name, name: extractSessionName(abs) || name, mtime });
        }
        sessions.sort((a, b) => b.mtime - a.mtime);
      } catch { /* 无会话 */ }
    }
    const noneExcluded = files.filter((f) => !f.excluded);
    return {
      files,
      sessions,
      totalSize: noneExcluded.reduce((s, f) => s + f.size, 0),
      excludedCount: files.length - noneExcluded.length,
    };
  }

  // ── 发送端 ──

  /** 统一入口:扫描 → 按选中清单打包 zip → 两阶段握手 → 分块传输。
      selection 缺省时全量(排除规则内仍打包,保持向后兼容)。
      MCP 工具与手动入口都调此方法(不分开写) */
  async prepareAndTransfer(
    projectPath: string,
    deviceId: string,
    selection?: { files: string[]; sessions: string[] },
  ): Promise<{ ok: boolean; transferId?: string; error?: string }> {
    const peer = networkService.listPaired().find((p) => p.id === deviceId);
    if (!peer?.online) return { ok: false, error: "目标设备不在线" };

    // 1. 统一扫描 + 按选中清单过滤
    this.emit("send-progress", { transferId: "", sent: 0, total: 0, phase: "scanning" });
    const scan = this.scanProject(projectPath);
    const selectedFiles = selection
      ? scan.files.filter((f) => selection.files.includes(f.relPath))
      : scan.files;
    const selectedSessions = selection
      ? scan.sessions.filter((s) => selection.sessions.includes(s.file))
      : scan.sessions;
    if (selectedFiles.length === 0) return { ok: false, error: "未选择可迁移文件——请确认勾选内容" };

    // 2. 打包 zip(仅选中文件 + 选中会话,前缀 .easymint-session/ 区分,接收端识别)
    const transferId = `t${Date.now()}-${this.nextId++}`;
    const projectName = path.basename(path.resolve(projectPath));
    // win 文件系统不允许 \/:*?"<>| —— zip 文件名需 sanitize(与接收端 safeName 同一规则)
    const safeName = projectName.replace(/[\\/:*?"<>|]/g, "_").trim() || "migrated-project";
    const zipName = `${safeName}-${transferId}.zip`;
    const zipPath = path.join(MIGRATION_CACHE_DIR, zipName);
    // 会话目录：本方法 async，先 await 就绪门（SDK 预热 + 旧目录迁移）再取，拿确定结果。
    // 取不到就**明确报错**、不静默少打包会话——下面的「会话文件缺失即失败」硬校验同理，
    // 静默漏掉会让用户以为迁移是完整的。
    let sessionDir: string;
    try {
      const { getPiSessionDir, ensureSessionManagerClass } = await import("./pi-session-dir");
      await ensureSessionManagerClass();
      sessionDir = getPiSessionDir(path.resolve(projectPath));
    } catch (e) {
      return { ok: false, error: `会话目录未就绪（SDK 加载中），请稍后重试：${(e as Error).message}` };
    }
    // 完整性校验:选中会话已声明但文件缺失 → 打包失败(不静默跳过)
    const missingSessions = selectedSessions.filter((s) => {
      const sessionAbs = path.join(sessionDir, s.file);
      return !fs.existsSync(sessionAbs);
    });
    if (missingSessions.length > 0) {
      return { ok: false, error: `会话文件缺失: ${missingSessions.map((s) => s.file).join(", ")}——打包失败` };
    }
    this.emit("send-progress", { transferId, sent: 0, total: 0, phase: "packing" });
    const sessionFiles = selectedSessions.map((s) => s.file);
    let turnChanges: MigrationTurnChange[];
    try {
      fs.mkdirSync(MIGRATION_CACHE_DIR, { recursive: true });
      turnChanges = await this.buildZip(selectedFiles, sessionFiles, zipPath, sessionDir);
    } catch (e) {
      fs.rmSync(zipPath, { force: true });
      return { ok: false, error: `打包失败: ${(e as Error).message}` };
    }
    const zipSize = fs.statSync(zipPath).size;
    if (zipSize > MAX_TRANSFER_SIZE) {
      fs.rmSync(zipPath, { force: true });
      return { ok: false, error: "传输内容过大" };
    }
    const zipSha256 = this.sha256File(zipPath);

    const manifest: MigrationManifest = {
      fromName: networkService.getSelf().name,
      projectName,
      originPath: path.resolve(projectPath),
      zipName,
      zipSize,
      zipSha256,
      fileCount: selectedFiles.length,
      sessionFiles,
      ...(turnChanges.length ? { turnChanges } : {}),
      createdAt: Date.now(),
    };

    // 3. 两阶段握手(等接收端确认)
    this.sentTransfers.set(transferId, { peerId: deviceId, manifest, projectPath });
    const ok = networkService.sendToDevice(deviceId, { type: "transfer-request", transferId, manifest });
    if (!ok) {
      this.sentTransfers.delete(transferId);
      fs.rmSync(zipPath, { force: true });
      return { ok: false, error: "发送失败(连接已断开)" };
    }
    this.emit("send-progress", { transferId, sent: 0, total: zipSize, phase: "waiting" });
    const accepted = await this.waitAccept(transferId, deviceId);
    if (accepted === "unsupported") {
      this.sentTransfers.delete(transferId);
      fs.rmSync(zipPath, { force: true });
      return { ok: false, error: "接收端版本不支持迁移文件变更记录，请升级后重试" };
    }
    if (accepted === "rejected") {
      this.sentTransfers.delete(transferId);
      fs.rmSync(zipPath, { force: true });
      this.emit("send-progress", { transferId, sent: 0, total: zipSize, phase: "rejected" });
      return { ok: false, error: "对方拒绝了迁移" };
    }
    if (accepted !== "accepted") {
      this.sentTransfers.delete(transferId);
      fs.rmSync(zipPath, { force: true });
      this.emit("send-progress", { transferId, sent: 0, total: zipSize, phase: "timeout" });
      return { ok: false, error: "等待对方确认超时" };
    }

    // 4. 分块传输 zip(单文件,索引简单)
    this.emit("send-progress", { transferId, sent: 0, total: zipSize, phase: "transferring" });
    const buf = fs.readFileSync(zipPath);
    const totalChunks = Math.max(1, Math.ceil(buf.length / CHUNK_SIZE));
    for (let c = 0; c < totalChunks; c++) {
      const chunk = buf.subarray(c * CHUNK_SIZE, (c + 1) * CHUNK_SIZE);
      const ok2 = networkService.sendToDevice(deviceId, {
        type: "transfer-chunk",
        transferId,
        index: c,
        total: totalChunks,
        data: chunk.toString("base64"),
      });
      if (!ok2) {
        this.sentTransfers.delete(transferId);
        fs.rmSync(zipPath, { force: true });
        return { ok: false, error: "传输中断(连接断开)" };
      }
      if (c % 8 === 0 || c === totalChunks - 1) {
        this.emit("send-progress", { transferId, sent: (c + 1) * CHUNK_SIZE, total: zipSize, phase: "transferring" });
      }
    }
    // 传输完成:发送端临时 zip 删除(接收端恢复完成后会回执)
    fs.rmSync(zipPath, { force: true });
    networkService.sendToDevice(deviceId, { type: "transfer-complete", transferId });
    this.emit("send-progress", { transferId, sent: zipSize, total: zipSize, phase: "sent" });
    return { ok: true, transferId };
  }

  /** 打包 zip:选中的项目文件(相对项目根) + 选中的会话文件(前缀 .easymint-session/) */
  private async buildZip(files: ScanFileItem[], sessionFiles: string[], zipPath: string, sessionDir: string): Promise<MigrationTurnChange[]> {
    validateMigrationSessions(sessionFiles, undefined);
    const now = Date.now();
    const turnChanges: MigrationTurnChange[] = [];
    for (const sessionFile of sessionFiles) {
      for (const location of listTurnChangeLocations(path.join(sessionDir, sessionFile), now)) {
        const recordStat = fs.lstatSync(location.file);
        const stateStat = fs.lstatSync(location.file + ".state", { throwIfNoEntry: false });
        if (!recordStat.isFile() || recordStat.nlink !== 1 || recordStat.size < 1 || recordStat.size > MAX_TURN_RECORD_BYTES
          || (stateStat && (!stateStat.isFile() || stateStat.nlink !== 1 || stateStat.size < 1 || stateStat.size > MAX_TURN_JOURNAL_BYTES))) {
          throw new Error("会话文件变更记录不可读取");
        }
        turnChanges.push({ sessionFile, record: path.basename(location.file), hasJournal: !!stateStat, sourceWindows: process.platform === "win32" });
      }
    }
    await new Promise<void>((resolve, reject) => {
      const output = fs.createWriteStream(zipPath);
      const archive = new ZipArchive({ zlib: { level: 6 } });
      const fail = (error?: Error) => {
        archive.abort();
        output.destroy();
        reject(error ?? new Error("zip 打包失败"));
      };
      output.on("close", () => resolve());
      output.on("error", fail);
      archive.on("error", fail);
      archive.on("warning", fail); // missing archived files must fail the transfer, not disappear from it
      archive.pipe(output);
      // 项目文件:相对项目根
      for (const f of files) {
        archive.file(f.absPath, { name: f.relPath });
      }
      // 会话文件:.easymint-session/ 前缀(接收端识别并恢复)
      // sessionDir 由调用方（prepareAndTransfer）在等待就绪门后取好传入——本函数在 Promise
      // executor（同步回调）里跑，自己取不了目录；编码必须是真实项目路径算出的那份，
      // 用 projectName 会解析成当前工作目录、文件找不到（实测踩坑）
      for (const name of sessionFiles) {
        const sessionAbs = path.join(sessionDir, name);
        archive.file(sessionAbs, { name: SESSION_PREFIX + name });
      }
      for (const change of turnChanges) {
        const file = path.join(turnChangeDirectory(path.join(sessionDir, change.sessionFile)), change.record);
        const archived = changeArchivePath(change);
        archive.file(file, { name: archived, store: true }); // the patch is already gzip-compressed
        if (change.hasJournal) archive.file(file + ".state", { name: archived + ".state" });
      }
      void archive.finalize().catch(fail);
    });
    return turnChanges;
  }

  // ── 接收端 ──

  private async handleProtocolMessage(peerId: string, msg: Record<string, unknown>): Promise<void> {
    switch (msg.type) {
      case "transfer-request":
        // Identity comes from the authenticated channel, never from the peer's payload.
        await this.handleTransferRequest({ ...msg, fromId: peerId });
        break;
      case "transfer-chunk":
        this.handleChunk(peerId, msg);
        break;
      case "transfer-complete":
        await this.completeTransfer(peerId, msg);
        break;
      case "transfer-accept":
        this.resolveAccept(peerId, msg.transferId as string, "accepted", msg.turnChangesVersion);
        break;
      case "transfer-reject":
        this.resolveAccept(peerId, msg.transferId as string, "rejected");
        break;
      case "transfer-done": {
        // 发送端收到回执 → 完整性确认(双重确认,接收端异常会带 failed 而非 done):
        // ① 恢复文件数 === 发送文件数 ② 声明的会话必须全部恢复成功
        const rec = this.sentTransfers.get(msg.transferId as string);
        if (!rec || rec.peerId !== peerId) return;
        this.sentTransfers.delete(msg.transferId as string);
        const m = rec.manifest;
        const restoredCount = Number(msg.restoredCount ?? -1);
        const sessionRestoredCount = Number(msg.sessionRestoredCount ?? -1);
        const countOk = restoredCount === m.fileCount;
        const sessionOk = m.sessionFiles.length === 0 || sessionRestoredCount === m.sessionFiles.length;
        const turnCount = m.turnChanges?.length ?? 0;
        const changesRestored = Number(msg.turnChangesRestored ?? -1);
        const changesExpired = Number(msg.turnChangesExpired ?? -1);
        const turnChangesOk = turnCount === 0 || (Number.isSafeInteger(changesRestored) && changesRestored >= 0
          && Number.isSafeInteger(changesExpired) && changesExpired >= 0 && changesRestored + changesExpired === turnCount);
        if (!(countOk && sessionOk && turnChangesOk)) {
          // 完整性不一致 → 按失败处理
          const why = !countOk ? `文件数不匹配(回执 ${restoredCount}/${m.fileCount})`
            : !sessionOk ? `会话未全部恢复(${sessionRestoredCount}/${m.sessionFiles.length})` : "会话文件变更记录未全部恢复";
          this.emit("failed", { peerId, projectPath: rec.projectPath, failures: [`接收端完整性校验未通过: ${why}`] });
          break;
        }
        this.emit("done", { ...msg, peerId, projectPath: rec.projectPath });
        break;
      }
      case "transfer-failed": {
        const rec = this.sentTransfers.get(msg.transferId as string);
        if (!rec || rec.peerId !== peerId) return;
        this.sentTransfers.delete(msg.transferId as string);
        this.resolveAccept(peerId, msg.transferId as string, "rejected");
        this.emit("failed", { ...msg, peerId, projectPath: rec.projectPath });
        break;
      }
      default:
        this.emit("message", { peerId, msg });
    }
  }

  private resolveAccept(peerId: string, transferId: string, result: "accepted" | "rejected", changeVersion?: unknown): void {
    const w = this.acceptWaiters.get(transferId);
    if (!w || w.peerId !== peerId) return;
    clearTimeout(w.timer);
    this.acceptWaiters.delete(transferId);
    const needsChanges = !!this.sentTransfers.get(transferId)?.manifest.turnChanges?.length;
    w.resolve(result === "accepted" && needsChanges && changeVersion !== TURN_CHANGE_TRANSFER_VERSION ? "unsupported" : result);
  }

  private waitAccept(transferId: string, peerId: string): Promise<TransferAcceptance> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.acceptWaiters.delete(transferId);
        resolve("timeout");
      }, 30_000);
      this.acceptWaiters.set(transferId, { peerId, resolve, timer });
    });
  }

  private async handleTransferRequest(req: { fromId: string; fromName?: string; transferId?: string; manifest?: MigrationManifest }): Promise<void> {
    if (!req.transferId || !req.manifest || this.pending.has(req.transferId)) return;
    validateMigrationSessions(req.manifest.sessionFiles, req.manifest.turnChanges);
    this.pending.set(req.transferId, {
      transferId: req.transferId,
      fromName: req.manifest.fromName ?? req.fromName ?? "未知设备",
      peerId: req.fromId,
      manifest: req.manifest,
      chunks: [],
      receivedBytes: 0,
      targetPath: "",
    });
    broadcast("migration:incoming", {
      transferId: req.transferId,
      fromName: req.manifest.fromName ?? req.fromName,
      projectName: req.manifest.projectName,
      fileCount: 1, // zip 单文件
      totalSize: req.manifest.zipSize,
      sessionCount: req.manifest.sessionFiles?.length ?? 0,
    });
  }

  /** 前端弹窗:用户确认接收 + 选择项目父文件夹(落位 = 父 + 项目名,自动创建) */
  async acceptTransfer(transferId: string, parentPath: string): Promise<{ ok: boolean; error?: string }> {
    const t = this.pending.get(transferId);
    if (!t) return { ok: false, error: "迁移请求不存在或已过期" };
    const safeName = t.manifest.projectName.replace(/[\\/:*?"<>|]/g, "_").trim() || "migrated-project";
    const targetPath = path.join(parentPath, safeName);
    try {
      fs.mkdirSync(targetPath, { recursive: true });
    } catch (e) {
      return { ok: false, error: `无法创建项目目录: ${(e as Error).message}` };
    }
    t.targetPath = targetPath;
    networkService.sendToDevice(t.peerId, { type: "transfer-accept", transferId, turnChangesVersion: TURN_CHANGE_TRANSFER_VERSION });
    if (t.completeArrived) {
      await this.restoreTransfer(t);
    }
    return { ok: true };
  }

  rejectTransfer(transferId: string): void {
    const t = this.pending.get(transferId);
    if (t) networkService.sendToDevice(t.peerId, { type: "transfer-reject", transferId });
    this.pending.delete(transferId);
  }

  handleChunk(peerId: string, msg: { transferId?: string; index?: number; data?: string }): void {
    const t = this.pending.get(msg.transferId ?? "");
    if (!t || t.peerId !== peerId) return;
    t.chunks[msg.index ?? 0] = Buffer.from(msg.data ?? "", "base64");
    t.receivedBytes += t.chunks[msg.index ?? 0]!.length;
    broadcast("migration:progress", { transferId: msg.transferId, received: t.receivedBytes });
  }

  /** 传输完成 → zip 校验 → 缓存目录 → 解压落位 → 会话恢复 → 注入消息 + 回执 → 删缓存包 */
  async completeTransfer(peerId: string, msg: { transferId?: string }): Promise<void> {
    const transferId = msg.transferId ?? "";
    const t = this.pending.get(transferId);
    if (!t || t.peerId !== peerId) return;
    if (!t.targetPath) {
      t.completeArrived = true;
      return; // 用户还没确认,等 acceptTransfer 时落位
    }
    await this.restoreTransfer(t);
  }

  /** 落位执行:校验 zip → 缓存目录 → 解压 → 会话恢复 → 注入系统消息 + 回执 → 删缓存包 */
  private async restoreTransfer(t: PendingTransfer): Promise<void> {
    const transferId = t.transferId;
    this.pending.delete(transferId);

    // 1. 拼接 zip 分块 + 校验哈希
    broadcast("migration:stage", { transferId, stage: "verify" });
    const zipBuf = Buffer.concat(t.chunks.filter(Boolean));
    if (this.sha256(zipBuf) !== t.manifest.zipSha256) {
      broadcast("migration:failed", { transferId, failures: ["zip 校验失败"] });
      networkService.sendToDevice(t.peerId, { type: "transfer-failed", transferId, failures: ["zip 校验失败"] });
      return;
    }

    // 2. 写入 EM 缓存目录(恢复成功才删)
    const cacheZip = path.join(MIGRATION_CACHE_DIR, t.manifest.zipName);
    try {
      fs.mkdirSync(MIGRATION_CACHE_DIR, { recursive: true });
      fs.writeFileSync(cacheZip, zipBuf);
    } catch (e) {
      broadcast("migration:failed", { transferId, failures: [`缓存写入失败: ${(e as Error).message}`] });
      networkService.sendToDevice(t.peerId, { type: "transfer-failed", transferId, failures: ["缓存写入失败"] });
      return;
    }

    // 3. 解压到项目目录(zip 内部路径安全:跳过绝对路径/穿越条目)
    broadcast("migration:stage", { transferId, stage: "extract" });
    const extractFailures: string[] = [];
    let extractedCount = 0;
    try {
      extractedCount = await this.extractZip(cacheZip, t.targetPath, extractFailures);
    } catch (e) {
      extractFailures.push(`解压失败: ${(e as Error).message}`);
    }
    // 完整性:解压文件数必须等于 manifest 预期数(多/少都异常)
    if (extractedCount !== t.manifest.fileCount) {
      extractFailures.push(`项目文件数不匹配: 预期 ${t.manifest.fileCount} 个,实际解压 ${extractedCount} 个`);
    }

    // 4. 会话恢复:从 zip 的 .easymint-session/ 里恢复(若 zip 内有)
    broadcast("migration:stage", { transferId, stage: "session" });
    let sessionResult = { sessionRestoredCount: 0, turnChangesRestored: 0, turnChangesExpired: 0 };
    try {
      sessionResult = await this.restoreSessionsFromZip(cacheZip, t.targetPath, t.manifest);
    } catch (e) {
      extractFailures.push(`会话恢复失败: ${(e as Error).message}`);
    }

    if (extractFailures.length > 0) {
      // 解压失败:保留缓存包供排查
      broadcast("migration:failed", { transferId, failures: extractFailures });
      networkService.sendToDevice(t.peerId, { type: "transfer-failed", transferId, failures: extractFailures });
      return;
    }

    // 5. 全部成功 → 删除缓存 zip
    fs.rmSync(cacheZip, { force: true });
    broadcast("migration:stage", { transferId, stage: "done", ...sessionResult });

    // 6. 通知前端(展示迁移完成卡片 + 复制模板文案) + 回执
    this.emit("completed", {
      transferId,
      projectName: t.manifest.projectName,
      projectPath: t.targetPath,
      originPath: t.manifest.originPath,
      fromName: t.fromName,
      ...sessionResult,
    });
    // 回执带完整性数据:发送端据此确认恢复成功(文件数 + 会话恢复数量)
    networkService.sendToDevice(t.peerId, {
      type: "transfer-done",
      transferId,
      projectPath: t.targetPath,
      projectName: t.manifest.projectName,
      restoredCount: extractedCount,
      ...sessionResult,
    });
  }

  /** 解压 zip 到目标目录(路径安全:拒绝绝对路径/../ 穿越条目)。返回解压的项目文件数 */
  private async extractZip(zipPath: string, targetDir: string, failures: string[]): Promise<number> {
    let fileCount = 0;
    await new Promise<void>((resolve, reject) => {
      fs.createReadStream(zipPath)
        .pipe(unzipper.Parse())
        .on("entry", (entry: ZipEntry) => {
          const rel = entry.path.replace(/\\/g, "/");
          // 跳过 .easymint-session/(会话单独恢复)与非法路径
          if (rel.startsWith(SESSION_PREFIX)) {
            entry.autodrain();
            return;
          }
          if (rel.startsWith("/") || rel.includes("..")) {
            entry.autodrain();
            failures.push(`非法路径: ${rel}`);
            return;
          }
          const dest = path.join(targetDir, rel);
          if (entry.type === "Directory") {
            fs.mkdirSync(dest, { recursive: true });
            entry.autodrain();
            return;
          }
          fileCount++;
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          entry.pipe(fs.createWriteStream(dest));
        })
        .on("error", (e) => reject(e))
        .on("close", () => resolve());
    });
    return fileCount;
  }

  /** Restore exactly the declared sessions and attached records, preserving each record's creation time. */
  private async restoreSessionsFromZip(zipPath: string, projectPath: string,
    { sessionFiles, turnChanges = [] }: Pick<MigrationManifest, "sessionFiles" | "turnChanges">,
  ): Promise<{ sessionRestoredCount: number; turnChangesRestored: number; turnChangesExpired: number }> {
    validateMigrationSessions(sessionFiles, turnChanges);
    const result = { sessionRestoredCount: 0, turnChangesRestored: 0, turnChangesExpired: 0 };
    if (!sessionFiles.length) return result;
    const { getPiSessionDir, ensureSessionManagerClass } = await import("./pi-session-dir");
    await ensureSessionManagerClass();
    const targetSessionDir = getPiSessionDir(path.resolve(projectPath));
    const { files } = await unzipper.Open.file(zipPath);
    const entries = new Map<string, PackedEntry>();
    for (const entry of files) {
      const name = entry.path.replace(/\\/g, "/");
      if (!name.startsWith(SESSION_PREFIX)) continue;
      if (entries.has(name)) throw new Error("迁移包内的会话记录重复");
      entries.set(name, entry);
    }
    for (const sessionFile of sessionFiles) {
      if (entries.get(SESSION_PREFIX + sessionFile)?.type !== "File") throw new Error(`迁移包缺少会话：${sessionFile}`);
    }
    const changes = turnChanges.map(change => {
      const name = changeArchivePath(change);
      const record = entries.get(name);
      validateChangeEntry(record, MAX_TURN_RECORD_BYTES);
      const journal = entries.get(name + ".state");
      if (change.hasJournal) validateChangeEntry(journal, MAX_TURN_JOURNAL_BYTES);
      else if (journal) throw new Error("迁移包内有未声明的文件变更状态");
      return { change, record, journal };
    });
    for (const sessionFile of sessionFiles) {
      const content = await entries.get(SESSION_PREFIX + sessionFile)!.buffer();
      if (!this.restoreSession(content, sessionFile, projectPath, targetSessionDir)) throw new Error(`会话恢复不完整：${sessionFile}`);
      result.sessionRestoredCount++;
    }
    for (const { change, record, journal } of changes) {
      if (turnChangeFileIdentity(change.record)!.expiresAt <= Date.now()) {
        result.turnChangesExpired++;
        continue;
      }
      const outcome = restoreTransferredTurnChange(path.join(targetSessionDir, change.sessionFile), change.record,
        await readChangeEntry(record, MAX_TURN_RECORD_BYTES), journal ? await readChangeEntry(journal, MAX_TURN_JOURNAL_BYTES) : undefined,
        change.sourceWindows);
      if (outcome === "expired") result.turnChangesExpired++;
      else result.turnChangesRestored++;
    }
    return result;
  }

  /** 会话恢复:改写首行 cwd 为项目路径 → 写入全局 sessions 编码目录（目录由调用方取好传入——
      本函数在消息回调的同步上下文里跑，自己 await 不了就绪门）。
      返回 true 仅当:文件成功写入 且 存在 且 首行 cwd 正确(硬性保证会话文件有) */
  private restoreSession(content: Buffer, fileName: string, projectPath: string, sessionDir: string): boolean {
    const lines = content.toString("utf-8").split("\n").filter((l) => l.trim());
    if (lines.length === 0) return false;
    const first = JSON.parse(lines[0]!);
    first.cwd = projectPath;
    lines[0] = JSON.stringify(first);
    const dest = path.join(sessionDir, fileName);
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.writeFileSync(dest, lines.join("\n") + "\n");
    // 验证落盘 + cwd 正确(JSON.parse 比较——字符串 includes 会被反斜杠转义误判,
    // Windows 路径 D:\x → 文件里是 D:\\x,includes 匹配不上 → 文件在了却报失败,实测踩坑)
    try {
      const written = JSON.parse(fs.readFileSync(dest, "utf-8").split("\n")[0]!);
      return fs.existsSync(dest) && written.cwd === projectPath;
    } catch {
      return false;
    }
  }

  // ── 辅助 ──

  private sha256File(filePath: string): string {
    return this.sha256(fs.readFileSync(filePath));
  }

  private sha256(buf: Buffer): string {
    return crypto.createHash("sha256").update(buf).digest("hex");
  }
}

/** 单例 */
export const migrationService = new MigrationService();
