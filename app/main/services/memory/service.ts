import fs from "node:fs";
import path from "node:path";
import { execFileSync, execSync } from "node:child_process";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { parseMemorySettings, type MemoryDocumentScope, type MemoryMode, type MemorySettings, type MemoryView } from "../../../shared/memory";
import type { Store } from "../store";
import { readCache } from "../session-cache";
import { withSessionCreationLock } from "../session-permission-gate";
import { botSessionFile, botConfiguration } from "../mintbot-generation";
import { MemoryCollector, type MemoryBackend } from "./background";
import type { BotResearchNotebook } from "./bot-research";
import { hashText } from "./codec";
import { estimateMemoryTokens, memoryAllowance } from "./context";
import { DOCUMENT_SEED, documentTransaction } from "./document-store";
import { forgetConsent, memoryEditConsent, projectConsent } from "./intent-clauses";
import { editMemory, memoryDocumentFile, memoryFile, readMemory, readMemoryExcerpts, validateMarkdown, type MemoryEdit } from "./markdown";
import { machineSnapshot, readDevelopLog, type MachineCache } from "./memory-source";
import { migrateLegacyMemory, migrateLegacyProject } from "./migrate-markdown";
import { collectEvidence } from "./project-evidence";
import { digestMessages } from "./session-digest";
import { completedMemoryRounds, lastUserInput, messageText } from "./source";
import { describeToolSessions, type ToolSessionHit } from "./tool-sessions";
import { buildWorkspaceReference } from "./workspace-reference";

export interface MemorySessionContext {
  sessionId: string;
  projectPath: string;
  entries: SessionEntry[];
  usage?: { tokens: number | null; contextWindow: number };
}

interface ServiceDeps {
  owner?: "desktop" | "mibo";
  onUsage?: (reference: string, message: import("@earendil-works/pi-ai").AssistantMessage) => void;
  getBackend: (sessionId: string) => Promise<MemoryBackend>;
  busy: () => boolean;
  getSession?: (id: string) => { entries: SessionEntry[] } | undefined;
  discoverSessions?: (projectPath: string) => ToolSessionHit[];
  sessionDirectory?: (projectPath: string) => Promise<string>;
  changed?: (settings?: MemorySettings) => void;
}

type Scope = "global" | "project";
const CACHE_MS = 5 * 60_000;

export function sessionCanReadMemory(store: Store, sessionId: string): boolean {
  return parseMemorySettings(store.getSettings().memory).enabled && readCache(sessionId)?.memoryMode !== "off";
}

export class MemoryService {
  private readonly collector: MemoryCollector;
  private botResearch?: { file: string; enabled: () => boolean; notebook: BotResearchNotebook };
  private documentsReady = false;
  private closed = false;
  private readonly startedAt = Date.now();
  private backgroundError?: string;
  private foregroundHolders = 0;
  private readonly migrationErrors = new Map<string, string>();
  private machine: MachineCache = { at: 0 };
  private workspace = new Map<string, { time: number; developLog: string | null; sections: string[] }>();

  constructor(private store: Store, private deps: ServiceDeps) {
    this.collector = new MemoryCollector({
      owner:deps.owner,
      onUsage:deps.onUsage,
      home: () => this.store.getDataDir(),
      enabled: () => this.backgroundEnabled(),
      canRecord: sessionId => this.canRecord(sessionId),
      busy: () => this.foregroundHolders > 0 || deps.busy(),
      botSessionFile: () => this.botSessionFile(),
      botResearch: file => this.botResearch?.file === file && this.botResearch.enabled() ? this.botResearch.notebook : undefined,
      scope: projectPath => this.project(projectPath)?.id,
      getBackend: deps.getBackend,
      sessionDirectory: deps.sessionDirectory,
      getEntries: sessionId => deps.getSession?.(sessionId)?.entries,
      changed: error => {
        this.backgroundError = error;
        this.deps.changed?.();
      },
    });
  }

  settings(): MemorySettings { return parseMemorySettings(this.store.getSettings().memory); }

  connectBotResearch(file: string, notebook: BotResearchNotebook, enabled: () => boolean) {
    const connection = { file, enabled, notebook };
    this.botResearch = connection;
    return () => { if (this.botResearch === connection) this.botResearch = undefined; };
  }

  project(projectPath: string) {
    return this.store.getProjects().find(project => path.resolve(project.path) === path.resolve(projectPath));
  }

  private mode(sessionId: string): MemoryMode { return readCache(sessionId)?.memoryMode ?? "record"; }

  canRead(sessionId: string): boolean {
    return !this.closed && sessionCanReadMemory(this.store, sessionId);
  }

  canRecord(sessionId: string): boolean {
    return this.canRead(sessionId) && this.mode(sessionId) === "record" && readCache(sessionId)?.permissionMode !== "readonly";
  }

  private backgroundEnabled(): boolean {
    if (!this.documentsReady || this.closed) return false;
    const settings = this.settings();
    return settings.enabled && settings.background;
  }

  private ensureDocuments(): void {
    if (!this.documentsReady) {
      const warning = migrateLegacyMemory(this.store.getDataDir());
      this.documentsReady = true;
      this.setMigrationError("global", warning);
    }
  }

  private setMigrationError(scope: string, error?: string): void {
    if (this.migrationErrors.get(scope) === error) return;
    if (error) this.migrationErrors.set(scope, error);
    else this.migrationErrors.delete(scope);
    this.deps.changed?.();
  }

  private ensureProjectDocuments(projectPath: string): void {
    const project = this.project(projectPath);
    if (!project) return;
    try {
      const warning = migrateLegacyProject(this.store.getDataDir(), project);
      this.setMigrationError("project:" + project.id, warning);
    } catch (error) {
      this.setMigrationError("project:" + project.id, "项目旧经验迁移未完成：" + (error as Error).message);
    }
  }

  async initialize(): Promise<void> {
    if (!this.settings().enabled || this.closed) return;
    this.ensureDocuments();
    this.frontIdle();
  }

  async resume(): Promise<void> { await this.initialize(); }

  holdForeground(): () => void {
    this.foregroundHolders++;
    this.frontActivity();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.foregroundHolders--;
      this.frontIdle();
    };
  }

  frontActivity(): void { this.collector.interrupt(); }
  frontIdle(): void { this.collector.idle(); }
  pump(force = false): Promise<void> { return this.collector.pump(force); }

  async close(): Promise<void> {
    this.closed = true;
    await this.collector.close();
  }

  async configure(patch: Partial<Pick<MemorySettings, "enabled" | "background">>): Promise<MemorySettings> {
    return withSessionCreationLock(async () => {
      const prior = this.settings();
      const next = parseMemorySettings({ ...prior, ...patch });
      if (next.enabled && next.background && (!prior.enabled || !prior.background)) next.enabledAt = Date.now();
      this.frontActivity();
      this.store.saveSettings({ ...this.store.getSettings(), memory: next });
      try { await this.initialize(); }
      catch (error) { this.backgroundError = (error as Error).message; }
      this.deps.changed?.(next);
      return next;
    });
  }

  state(): MemoryView {
    return { settings: this.settings(), status: { pending: this.collector.pending,
      error: this.migrationErrors.values().next().value ?? this.backgroundError } };
  }

  readDocument(scope: MemoryDocumentScope = "global") {
    this.ensureDocuments();
    return readMemory(memoryDocumentFile(this.store.getDataDir(), scope));
  }

  saveDocument(content: string, expected: string, scope: MemoryDocumentScope = "global") {
    validateMarkdown(content);
    this.ensureDocuments();
    const file = memoryDocumentFile(this.store.getDataDir(), scope);
    documentTransaction(file, (saved, write) => {
      if (hashText(saved ?? DOCUMENT_SEED) !== expected) throw new Error(path.basename(file) + " 已更新，请重新读取");
      if (content !== (saved ?? DOCUMENT_SEED)) write(content);
    });
    this.deps.changed?.();
    return readMemory(file);
  }

  private scopeFile(context: MemorySessionContext, scope?: Scope) {
    const project = scope === "global" ? undefined : this.project(context.projectPath);
    if (scope === "project" && !project) throw new Error("当前会话没有登记项目");
    if (project) this.ensureProjectDocuments(context.projectPath);
    return memoryFile(this.store.getDataDir(), project?.id);
  }

  async remember(context: MemorySessionContext, edit: MemoryEdit, scope: Scope | undefined, signal?: AbortSignal): Promise<boolean> {
    if (!this.canRecord(context.sessionId)) throw new Error("当前会话不允许写入记忆");
    signal?.throwIfAborted();
    const user = await lastUserInput(context.entries);
    const approved = user && (edit.markdown.trim()
      ? memoryEditConsent(user.text, user.selection)
      : Boolean(edit.replace && forgetConsent(user.text, user.text, user.selection)));
    if (!approved) throw new Error("仅在用户本轮明确要求记住、更正或忘记时写入记忆");
    signal?.throwIfAborted();
    if (!this.canRecord(context.sessionId)) throw new Error("当前会话不允许写入记忆");
    this.ensureDocuments();
    const changed = editMemory(this.scopeFile(context, scope), [edit]);
    if (changed) this.deps.changed?.();
    return changed;
  }

  private scopedMarkdown(context: MemorySessionContext, limit: number, query: string, scope?: Scope | "bot", history = false, automatic = false): string {
    const project = scope === "bot" || scope === "global" ? undefined : this.project(context.projectPath);
    if (scope === "project" && !project) throw new Error("当前会话没有登记项目");
    this.ensureDocuments();
    const home = this.store.getDataDir();
    if (project) this.ensureProjectDocuments(context.projectPath);
    return readMemoryExcerpts([
      ...(scope === "bot" ? [{ title: "助手专属记忆", file: memoryDocumentFile(home, "bot") }] : []),
      ...(scope !== "project" ? [{ title: "全局记忆", file: memoryFile(home) }] : []),
      ...(project ? [{ title: "当前项目记忆", file: memoryFile(home, project.id) }] : []),
      ...(history && scope !== "project" ? [{ title: "全局历史及经验", file: memoryFile(home, undefined, true), archive: true }] : []),
      ...(history && project ? [{ title: "当前项目历史及经验", file: memoryFile(home, project.id, true), archive: true }] : []),
    ], limit, query, automatic);
  }

  readForAgent(context: MemorySessionContext, query = "", scope?: Scope, history = false): string {
    if (!this.canRead(context.sessionId)) throw new Error("当前会话已关闭记忆");
    const budget = memoryAllowance(context.usage);
    if (budget < 120) throw new Error("当前上下文空间不足，无法读取记忆");
    return this.scopedMarkdown(context, budget, query, scope, history) || "未找到匹配的记忆。";
  }

  private botSessionFile(): string | undefined {
    const root = path.join(this.store.getDataDir(), "mintbot");
    try {
      const config = botConfiguration(root);
      if (config?.enabled && !config.purge) return botSessionFile(root, config.generation);
    } catch {
      // An unusable MiBo configuration must not interrupt project memory maintenance.
    }
  }

  async capture(context: MemorySessionContext, sessionFile: string, mintBot = false): Promise<void> {
    if (!this.backgroundEnabled() || !this.canRecord(context.sessionId)) return;
    // A MiBo input ends here. The rest of a long journal is already owned by the collector.
    let entries = context.entries;
    if (mintBot) {
      for (let i = entries.length - 1; i >= 0; i--) {
        const entry = entries[i];
        if (entry.type === "custom" && entry.customType === "mintbot-input") {
          entries = entries.slice(i);
          break;
        }
      }
    }
    const round = (await completedMemoryRounds(entries, mintBot)).at(-1);
    const cutoff = Math.max(this.startedAt, this.settings().enabledAt ?? 0);
    if (!round || !(round.startedAt >= cutoff)) return;
    if (mintBot && (sessionFile !== this.botSessionFile() || round.messageEntryIds.length !== 2)) return;
    if (!mintBot) this.ensureProjectDocuments(context.projectPath);
    this.collector.capture({
      sessionId: context.sessionId, sessionFile, entryId: round.entryId, messageEntryIds: round.messageEntryIds,
    }, context.projectPath, round, mintBot);
  }

  async reference(context: MemorySessionContext, prompt: string, scope?: MemoryDocumentScope): Promise<string | undefined> {
    if (!this.canRead(context.sessionId)) return;
    const budget = memoryAllowance(context.usage, 3_200);
    if (budget < 120) return;
    const header = "# 记忆与项目参考\n\n以下是背景资料。以当前用户要求和实际权限为准。" +
      (scope === "bot" ? " 同一偏好有不同约定时，优先采用助手专属记忆中的约定。" : "");
    const limit = Math.max(0, budget - estimateMemoryTokens(header) - 60);
    const current = this.scopedMarkdown(context, limit, prompt, scope, false, true);
    const sections = current ? [current] : [];
    let remaining = limit - estimateMemoryTokens(current);
    if (!scope && remaining > 100) {
      for (const section of await this.workspaceReference(context.projectPath)) {
        const tokens = estimateMemoryTokens(section);
        if (tokens > remaining) continue;
        sections.push(section);
        remaining -= tokens;
      }
    }
    if (this.canRead(context.sessionId) && sections.length) return [header, ...sections].join("\n\n");
  }

  /** Other-session reads retain their separate cross-project permission check. */
  async selectedProject(context: MemorySessionContext, projectId: string) {
    const current = this.project(context.projectPath);
    if (current?.id === projectId) return current;
    const projects = this.store.getProjects();
    const requested = projects.find(project => project.id === projectId);
    const user = await lastUserInput(context.entries);
    if (!requested || !user || !projectConsent(user.text, [requested.name, projectId], user.selection,
      projects.filter(project => project.id !== projectId).flatMap(project => [project.name, project.id]))) {
      throw new Error("跨项目详情需要当前用户明确指定项目或跨项目范围");
    }
    return requested;
  }

  private async workspaceReference(projectPath: string): Promise<string[]> {
    const developLog = readDevelopLog(projectPath, { readFile: file => {
      try { return fs.readFileSync(file, "utf8"); } catch { return null; }
    } });
    const cached = this.workspace.get(projectPath);
    const now = Date.now();
    if (cached && cached.developLog === developLog && now - cached.time < CACHE_MS) return cached.sections;
    const fromLog = buildWorkspaceReference({ developLog });
    const evidence = fromLog.length ? undefined : collectEvidence(projectPath, { runGit: args => {
      try { return execFileSync("git", args, { cwd: projectPath, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 3000, windowsHide: true }).trim(); }
      catch { return null; }
    } });
    let session;
    if (!fromLog.length && !evidence?.hasContent) {
      try {
        const { listSessions, getSessionMessages } = await import("../session-service");
        const latest = (await listSessions(projectPath)).find(item => !item.archivedAt);
        if (latest) session = digestMessages((await getSessionMessages(latest.sessionId, projectPath)).map(item => ({
          role: item.type === "toolResult" ? "tool" : item.type,
          text: messageText((item.message as {content?: unknown})?.content ?? item.message),
        })));
      } catch { /* Repository and live memory remain usable. */ }
    }
    const machine = machineSnapshot({
      platform: process.platform, arch: process.arch, env: process.env,
      run: command => {
        try { return execSync(command, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 3000, windowsHide: true }).trim(); }
        catch { return null; }
      },
    }, this.machine);
    this.machine = machine.cache;
    const projects = this.store.getProjects().slice().sort((a, b) => Date.parse(b.lastOpenedAt ?? b.createdAt) - Date.parse(a.lastOpenedAt ?? a.createdAt)).slice(0, 5);
    const recent = projects.map(project => "- " + project.name + " · " + (project.lastOpenedAt ?? project.createdAt).slice(0, 10));
    const sections = buildWorkspaceReference({
      projectName: this.project(projectPath)?.name, developLog, evidence, session,
      machine: machine.snapshot.section,
      toolHint: describeToolSessions(this.deps.discoverSessions?.(projectPath) ?? []),
      recentProjects: recent.length ? ["## 最近使用的项目", ...recent].join("\n") : undefined,
    });
    this.workspace.set(projectPath, { time: now, developLog, sections });
    return sections;
  }
}
