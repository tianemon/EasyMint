import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { parseMemorySettings, type MemoryDocumentScope, type MemoryMode, type MemorySettings, type MemoryView } from "../../../shared/memory";
import type { Store } from "../store";
import { readCache } from "../session-cache";
import { withSessionCreationLock } from "../session-permission-gate";
import { botSessionFile, botConfiguration } from "../mintbot-generation";
import { MintBotInputs } from "../mintbot-inputs";
import { personalizationAllowsInput,readMiBoPersonalizationReset } from "../mibo-personalization-reset";
import type {MaintenanceHost} from "./maintenance-session";
import type {BackgroundGrowth,GrowthSource} from "../mibo-growth";
import { MemoryCollector, type MemoryBackend } from "./background";
import type { BotResearchNotebook } from "./bot-research";
import { hashText } from "./codec";
import { standingNotes } from "./bot-notes";
import { estimateMemoryTokens } from "./context";
import { DOCUMENT_SEED, documentTransaction, readDocument as readRawDocument } from "./document-store";
import { projectConsent } from "./intent-clauses";
import { editMemory, memoryDocumentFile, memoryFile, readMemory, readMemoryExcerpts, validateMarkdown, type MemoryEdit } from "./markdown";
import { readDevelopLog } from "./memory-source";
import { MachineEnvironment } from "./machine-environment";
import { migrateLegacyMemory, migrateLegacyProject } from "./migrate-markdown";
import { collectEvidence } from "./project-evidence";
import { digestMessages } from "./session-digest";
import { completedMemoryRounds, lastUserInput, messageText } from "./source";
import { describeToolSessions, type ToolSessionHit } from "./tool-sessions";
import { buildWorkspaceReference, type WorkspaceInput } from "./workspace-reference";

export interface MemorySessionContext {
  sessionId: string;
  projectPath: string;
  entries: SessionEntry[];
  usage?: { tokens: number | null; contextWindow: number };
}

interface ServiceDeps {
  owner?: "desktop" | "mibo";
  environment?: MachineEnvironment;
  onUsage?: (reference: string, message: import("@earendil-works/pi-ai").AssistantMessage) => void;
  getBackend: (sessionId: string, model?:ReturnType<MaintenanceHost["model"]>) => Promise<MemoryBackend>;
  busy: () => boolean;
  getSession?: (id: string) => { entries: SessionEntry[] } | undefined;
  discoverSessions?: (projectPath: string) => ToolSessionHit[];
  sessionDirectory?: (projectPath: string) => Promise<string>;
  changed?: (settings?: MemorySettings) => void;
}

interface WorkspaceSnapshot {
  time: number;
  basic: WorkspaceInput;
  ready?: WorkspaceInput;
  pending?: Promise<void>;
}
type Scope = "global" | "project";
const CACHE_MS = 5 * 60_000;

export function sessionCanReadMemory(store: Store, sessionId: string): boolean {
  return parseMemorySettings(store.getSettings().memory).enabled && readCache(sessionId)?.memoryMode !== "off";
}

export class MemoryService {
  private readonly collector: MemoryCollector;
  private maintenanceHost?:MaintenanceHost;
  private botGrowth?:{file:string;open:BackgroundGrowth};
  private onBotRevoked?:()=>void;
  private botResearch?: { file: string; enabled: () => boolean; notebook: BotResearchNotebook };
  private documentsReady = false;
  private closed = false;
  private readonly startedAt = Date.now();
  private backgroundError?: string;
  private foregroundHolders = 0;
  private readonly migrationErrors = new Map<string, string>();
  private readonly machine: MachineEnvironment;
  private probes = new AbortController();
  private readonly workspace = new Map<string, WorkspaceSnapshot>();

  constructor(private store: Store, private deps: ServiceDeps) {
    this.machine = deps.environment ?? new MachineEnvironment();
    this.collector = new MemoryCollector({
      owner:deps.owner,
      onUsage:deps.onUsage,
      home: () => this.store.getDataDir(),
      enabled: () => this.backgroundEnabled(),
      canRecord: sessionId => this.canRecord(sessionId),
      busy: () => this.foregroundHolders > 0 || deps.busy(),
      botSessionFile: () => this.botSessionFile(),
      maintenanceHost:()=>this.maintenanceHost,
      botGrowth: (file,source)=>this.botGrowth?.file===file?this.botGrowth.open(source):undefined,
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

  connectBotMaintenance(host:MaintenanceHost){
    if(this.deps.owner!=="mibo")return ()=>{};
    this.frontActivity();
    this.maintenanceHost=host;
    void this.initialize().catch(error=>{this.backgroundError=(error as Error).message;});
    return ()=>{
      if(this.maintenanceHost!==host)return;
      this.maintenanceHost=undefined;
      this.frontActivity();
    };
  }

  clearBotHistory(){
    if(!this.maintenanceHost)return;
    this.frontActivity();
    try{this.collector.invalidateBot("generation");}
    catch(error){this.backgroundError=(error as Error).message;}
  }

  private botPersonalizationReset(){
    if(this.deps.owner==="mibo")return readMiBoPersonalizationReset(path.join(this.store.getDataDir(),"mintbot"));
  }

  verifyBotPersonalizationReset(){
    if(this.deps.owner!=="mibo")throw new Error("只能重置 MiBo 专属记忆。");
    readRawDocument(memoryDocumentFile(this.store.getDataDir(),"bot"));
    if(this.maintenanceHost)this.collector.verifyBotPersonalizationReset();
  }

  resetBotPersonalization(){
    this.verifyBotPersonalizationReset();
    this.frontActivity();
    if(this.maintenanceHost)this.collector.resetBotPersonalization();
    documentTransaction(memoryDocumentFile(this.store.getDataDir(),"bot"),(current,write)=>{
      if(current!==DOCUMENT_SEED)write(DOCUMENT_SEED);
    },true);
    this.deps.changed?.();
  }

  connectBotCandidateWithdrawal(invalidate:()=>void){
    this.onBotRevoked=invalidate;
    return ()=>{if(this.onBotRevoked===invalidate)this.onBotRevoked=undefined;};
  }

  connectBotGrowth(file:string,open:BackgroundGrowth){
    const binding={file,open};
    this.botGrowth=binding;
    return ()=>{if(this.botGrowth===binding)this.botGrowth=undefined;};
  }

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
    if (!this.documentsReady || this.closed || (this.deps.owner==="mibo"&&!this.maintenanceHost) || this.botPersonalizationReset()?.pending) return false;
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
    if (!this.settings().enabled || this.closed || (this.deps.owner==="mibo"&&!this.maintenanceHost)) return;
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

  warmEnvironment() {
    if (this.deps.owner === "desktop" && !this.closed && this.settings().enabled) this.machine.read();
  }

  /** Start the optional repository survey in parallel with Pi setup. The current
   * project log and authorized Markdown remain part of the first reference. */
  prepareWorkspace(sessionId: string, projectPath: string) {
    if (!this.canRead(sessionId)) return;
    this.machine.read();
    void this.workspaceReference(projectPath).catch(() => {
      // The actual read path will check permissions and retry local documents.
    });
  }

  private clearProbes() {
    this.machine.reset();
    this.probes.abort();
    this.probes = new AbortController();
    this.workspace.clear();
  }

  async close(): Promise<void> {
    this.closed = true;
    this.clearProbes();
    await this.collector.close();
  }

  async configure(patch: Partial<Pick<MemorySettings, "enabled" | "background">>): Promise<MemorySettings> {
    return withSessionCreationLock(async () => {
      const prior = this.settings();
      const next = parseMemorySettings({ ...prior, ...patch });
      if (next.enabled && next.background && (!prior.enabled || !prior.background)) next.enabledAt = Date.now();
      this.frontActivity();
      this.store.saveSettings({ ...this.store.getSettings(), memory: next });
      if (!next.enabled) this.clearProbes();
      try { await this.initialize(); }
      catch (error) { this.backgroundError = (error as Error).message; }
      this.deps.changed?.(next);
      return next;
    });
  }

  botUsage() {
    try { return this.collector.botUsage(); }
    catch { return undefined; } // Damaged progress must not prevent switching off.
  }

  state(): MemoryView {
    return { settings: this.settings(), status: { pending: this.collector.pending,
      error: this.migrationErrors.values().next().value ?? this.backgroundError } };
  }

  private memoryDocumentHash(content:string,scope:MemoryDocumentScope){
    const reset=scope==="bot"?this.botPersonalizationReset():undefined;
    return hashText(reset?reset.id+"\0"+content:content);
  }

  readDocument(scope: MemoryDocumentScope = "global") {
    if(scope!=="bot")this.ensureDocuments();
    const value=readMemory(memoryDocumentFile(this.store.getDataDir(), scope));
    const content=scope==="bot"&&this.botPersonalizationReset()?.pending?DOCUMENT_SEED:value.content;
    return {...value,content,hash:this.memoryDocumentHash(content,scope)};
  }

  saveDocument(content: string, expected: string, scope: MemoryDocumentScope = "global", change?: "append" | "revoke" | "candidate") {
    validateMarkdown(content);
    if(scope!=="bot")this.ensureDocuments();
    const file = memoryDocumentFile(this.store.getDataDir(), scope);
    const changed=documentTransaction(file, (saved, write) => {
      if(scope==="bot"&&this.botPersonalizationReset()?.pending)throw new Error("MiBo 个性化重置尚未完成，请重试重置。");
      if (this.memoryDocumentHash(saved ?? DOCUMENT_SEED,scope) !== expected) throw new Error(path.basename(file) + " 已更新，请重新读取");
      if(content===(saved??DOCUMENT_SEED))return;
      // An explicit forget/clear revokes pre-existing evidence. Ordinary
      // edits rely on the revision fence and leave unrelated candidates queued.
      if(scope==="bot"&&change!=="candidate"&&(change==="revoke"||!content.trim()))this.onBotRevoked?.();
      write(content);
      return {before:saved??DOCUMENT_SEED,after:content,change:change==="candidate"?undefined:change};
    },scope==="bot");
    if(changed&&this.maintenanceHost){
      this.frontActivity();
      try{this.collector.invalidateBot(scope,changed);}
      catch(error){this.backgroundError=(error as Error).message;}
      this.frontIdle();
    }
    this.deps.changed?.();
    return this.readDocument(scope);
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
    this.ensureDocuments();
    const changed = editMemory(this.scopeFile(context, scope), [edit]);
    if (changed) this.deps.changed?.();
    return changed;
  }

  private scopedMarkdown(context: MemorySessionContext, limit: number, query: string, scope?: Scope, history = false, automatic = false): string {
    const project = scope === "global" ? undefined : this.project(context.projectPath);
    if (scope === "project" && !project) throw new Error("当前会话没有登记项目");
    this.ensureDocuments();
    const home = this.store.getDataDir();
    if (project) this.ensureProjectDocuments(context.projectPath);
    return readMemoryExcerpts([
      ...(scope !== "project" ? [{ title: "全局记忆", file: memoryFile(home) }] : []),
      ...(project ? [{ title: "当前项目记忆", file: memoryFile(home, project.id) }] : []),
      ...(history && scope !== "project" ? [{ title: "全局历史及经验", file: memoryFile(home, undefined, true), archive: true }] : []),
      ...(history && project ? [{ title: "当前项目历史及经验", file: memoryFile(home, project.id, true), archive: true }] : []),
    ], limit, query, automatic);
  }

  readForAgent(context: MemorySessionContext, query = "", scope?: Scope, history = false): string {
    if (!this.canRead(context.sessionId)) throw new Error("当前会话已关闭记忆");
    return this.scopedMarkdown(context, Infinity, query, scope, history) || "未找到匹配的记忆。";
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

  async capture(context: MemorySessionContext, sessionFile: string, mintBot = false,growth?:GrowthSource,requestId?:string): Promise<void> {
    if (!this.backgroundEnabled() || !this.canRecord(context.sessionId)) return;
    if(mintBot){
      const base=path.join(this.store.getDataDir(),"mintbot"),reset=this.botPersonalizationReset();
      if(reset){
        const config=botConfiguration(base);
        const row=config&&requestId ? new MintBotInputs(base,config.generation).inputBoundary(requestId)?.position : undefined;
        if(!config||!personalizationAllowsInput(reset,config.generation,row))return;
      }
    }
    // A MiBo input ends here. The rest of a long journal is already owned by the collector.
    let entries = context.entries;
    if (mintBot) {
      for (let i = entries.length - 1; i >= 0; i--) {
        const entry = entries[i];
        if (entry.type === "custom" && entry.customType === "mintbot-input") {
          if (requestId && entry.data !== requestId) return;
          entries = entries.slice(i);
          break;
        }
      }
    }
    const round = (await completedMemoryRounds(entries, mintBot)).at(-1);
    const cutoff = Math.max(this.startedAt, this.settings().enabledAt ?? 0);
    if (!round || !(round.startedAt >= cutoff)) return;
    if (mintBot && sessionFile !== this.botSessionFile()) return;
    if (!mintBot) this.ensureProjectDocuments(context.projectPath);
    this.collector.capture({
      sessionId: context.sessionId, sessionFile, entryId: round.entryId, messageEntryIds: round.messageEntryIds,
    }, context.projectPath, round, mintBot, growth,requestId);
  }

  /** The only passive MiBo material. Ordinary memories are tool reads, so
   * this API deliberately takes neither a search query nor the conversation. */
  botReference(sessionId:string):string | undefined {
    if (!this.canRead(sessionId)) return;
    return standingNotes({
      bot:this.readDocument("bot").content, global:this.readDocument("global").content,
    },5_000) || undefined;
  }

  async reference(context: MemorySessionContext, prompt: string, expectedRevision?: string): Promise<string | undefined> {
    if (!this.canRead(context.sessionId)) return;
    const header = "# 记忆与项目参考\n\n以下是背景资料。以当前用户要求和实际权限为准。";
    // Stable across resume: do not resize the standing reference as usage grows.
    const budget=Math.min(3200,Math.floor((context.usage?.contextWindow??32000)/10));
    if(budget<160)return;
    const current = this.scopedMarkdown(context,budget-100,prompt,undefined,false,true);
    const workspace = await this.workspaceReference(context.projectPath);
    if (!this.canRead(context.sessionId)) return;
    const compose = (data: WorkspaceInput, machine: string) => {
      const sections = current ? [current] : [];
      let remaining = budget - estimateMemoryTokens(current + header) - 50;
      let omitted = false;
      for (const section of buildWorkspaceReference({ ...data, machine })) {
        const size = estimateMemoryTokens(section) + 2;
        if (size > remaining) { omitted = true; continue; }
        sections.push(section);
        remaining -= size;
      }
      if (omitted) sections.push("部分工作区参考未载入，项目资料仍可按需查询。");
      return sections.length ? [header, ...sections].join("\n\n") : undefined;
    };

    const facts = this.machine.read();
    if (!expectedRevision) return compose(workspace.ready ?? workspace.basic, facts.section);

    // A reopened SDK slot may have been created before either background
    // survey finished. Only an exact match can be put back in that slot.
    const match = (machine: string) => {
      for (const data of new Set([workspace.ready, workspace.basic])) {
        if (!data) continue;
        for (const section of new Set([machine, facts.basic])) {
          const body = compose(data, section);
          if (body && hashText(body) === expectedRevision) return body;
        }
      }
    };
    const saved = match(facts.section);
    if (saved || (!workspace.pending && !facts.pending)) return saved;
    // Only recovery (never first send) may wait for a missing fingerprint.
    const [refreshed] = await Promise.all([facts.pending, workspace.pending]);
    return this.canRead(context.sessionId) ? match(refreshed ?? facts.section) : undefined;
  }

  /** Other-session reads retain their separate cross-project permission check. */
  async selectedProject(context: MemorySessionContext, projectId: string) {
    const current = this.project(context.projectPath);
    if (current?.id === projectId) return current;
    const projects = this.store.getProjects();
    const requested = projects.find(project => project.id === projectId);
    const user = await lastUserInput(context.entries);
    if (!requested || !user || !projectConsent(user, requested, projects)) {
      throw new Error("跨项目读取需在当前用户输入中指定已登记的项目名、ID 或路径");
    }
    return requested;
  }

  private async workspaceReference(projectPath: string): Promise<WorkspaceSnapshot> {
    const { signal } = this.probes;
    const developLog = await readDevelopLog(projectPath, { readFile: async file => {
      try { return await fs.promises.readFile(file, { encoding: "utf8", signal }); } catch { return null; }
    } });
    signal.throwIfAborted();
    const cached = this.workspace.get(projectPath);
    const now = Date.now();
    if (cached && cached.basic.developLog === developLog && now - cached.time < CACHE_MS) return cached;
    const projects = this.store.getProjects().slice().sort((a, b) =>
      Date.parse(b.lastOpenedAt ?? b.createdAt) - Date.parse(a.lastOpenedAt ?? a.createdAt)).slice(0, 5);
    const recent = projects.map(project => "- " + project.name + " · " + (project.lastOpenedAt ?? project.createdAt).slice(0, 10));
    const basic: WorkspaceInput = {
      projectName: this.project(projectPath)?.name, developLog,
      toolHint: describeToolSessions(this.deps.discoverSessions?.(projectPath) ?? []),
      recentProjects: recent.length ? ["## 最近使用的项目", ...recent].join("\n") : undefined,
    };
    const entry: WorkspaceSnapshot = {time: now, basic};
    this.workspace.set(projectPath, entry);
    entry.pending = this.collectWorkspace(projectPath, developLog, signal).then(result => {
      if (!signal.aborted && this.workspace.get(projectPath) === entry) entry.ready = { ...basic, ...result };
    }).catch(() => {
      if (this.workspace.get(projectPath) === entry) this.workspace.delete(projectPath);
    }).finally(() => { entry.pending = undefined; });
    return entry;
  }

  private async collectWorkspace(projectPath: string, developLog: string | null, signal: AbortSignal): Promise<WorkspaceInput> {
    const fromLog = buildWorkspaceReference({ developLog });
    const runGit = async (args: string[], timeout = 3000) => {
      signal.throwIfAborted();
      try {
        const { stdout } = await promisify(execFile)("git", args, {
          cwd: projectPath, encoding: "utf8", timeout, windowsHide: true, signal,
          env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" },
        });
        return stdout.trim();
      } catch { return null; }
    };
    // 有文档时只查一次 HEAD 的本地提交日，不运行 status 或扫描目录。
    const last = fromLog.length ? await runGit(["log", "-1", "--format=%cd", "--date=format-local:%Y-%m-%d"], 1000) : null;
    const gitLastCommitDate = last && /^\d{4}-\d{2}-\d{2}$/u.test(last) ? last : undefined;
    const evidence = fromLog.length ? undefined : await collectEvidence(projectPath, { runGit }, signal);
    signal.throwIfAborted();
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
    signal.throwIfAborted();
    return {gitLastCommitDate, evidence, session};
  }
}
