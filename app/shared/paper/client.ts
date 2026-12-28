import {
  assets,
  paperSection,
  checkTask,
  reconcile,
  same,
  type AssetRef,
  type Commit,
  type Edit,
  type Feed,
  type Job,
  type Manifest,
  type PaperDoc,
  type PaperRequest,
  type PaperRPC,
  type Revision,
  type Submission,
} from "./model";

/** A local change is durable before the first request. The copy in flight
 * stays immutable while another edit may arrive from the keyboard. */
interface Copy {
  id: string;
  modified: number;
  doc: PaperDoc;
  base?: Revision;
  sending?: Edit;
  conflict?: Revision;
}
interface Library {
  version: number;
  manifest?: Manifest;
  generation?: string;
  cursor: number;
  copies: Record<string, Copy>;
  outbox: Submission[];
  sentAssets: string[];
}
export interface LocalPages {
  load(): Promise<Library | undefined>;
  /** Atomic compare and swap. Another window may own the latest snapshot. */
  save(state: Library, touched: string[]): Promise<boolean>;
  readPart(id: string, offset: number): Promise<string | undefined>;
  writePart(id: string, offset: number, data: string): Promise<void>;
}
export interface PaperItem {
  id: string;
  doc: PaperDoc;
  modified: number;
  rev: number;
  by?: Revision["by"];
  pending: boolean;
  conflict?: PaperDoc;
  /** Volatile editor state. Never part of a replica, upload or commit receipt. */
  draft?: { doc: PaperDoc; error?: string };
}
interface DraftWrite {
  base: PaperDoc;
  target: string;
  latest: NonNullable<PaperItem["draft"]>;
}
export interface PaperView {
  extensions?: Manifest["extensions"];
  items: PaperItem[];
  ready: boolean;
  connected: boolean;
  generation: string;
  busy: boolean;
  error?: string;
  pending: Submission[];
  refreshed: number;
}
export type Command =
  | { type: "edit"; id: string; doc: PaperDoc; from?: PaperDoc }
  | { type: "draft"; id: string; doc: PaperDoc; from: PaperDoc }
  | { type: "retry-draft"; id: string }
  | { type: "resolve"; id: string; choice: "mine" | "theirs" | "both"; expected: PaperDoc }
  | { type: "asset-add"; id: string; offset: number; data: string }
  | { type: "asset-read"; asset: AssetRef; offset: number }
  | { type: "sync" }
  | { type: "submit"; request: Submission }
  | { type: "withdraw"; id: string }
  | {
      type: "remote";
      query: Extract<PaperRequest, { action: "previous" | "jobs" | "cancel" | "plan" | "deliveries" | "import" | "ledger" | "library" }>;
    };
export interface PaperPort {
  view: () => PaperView;
  subscribe: (listen: () => void) => () => void;
  command: <T = void>(cmd: Command) => Promise<T>;
}
export function emptyView(): PaperView {
  return {
    items: [],
    ready: false,
    connected: false,
    generation: "",
    busy: false,
    pending: [],
    refreshed: 0,
  };
}
const dirty = (copy: Copy) => !!copy.sending || !same(copy.doc, copy.base?.doc);
const empty = (): Library => ({ version: 0, cursor: 0, copies: {}, outbox: [], sentAssets: [] });
function incoming(local: Copy | undefined, row: Revision): Copy {
  if (!local) return { id: row.id, modified: row.modified, doc: row.doc, base: row };
  if (row.rev <= (local.conflict?.rev ?? local.base?.rev ?? 0)) return local;
  const merged = reconcile(local.base?.doc, local.doc, row.doc);
  if (!merged) return { ...local, conflict: row };
  return { id: row.id, modified: same(merged, row.doc) ? row.modified : local.modified, doc: merged, base: row };
}

export class PaperClient implements PaperPort {
  private state: Library = empty();
  private snapshot = emptyView();
  private listeners = new Set<() => void>();
  private local: Promise<void>;
  private rpc?: PaperRPC;
  private generation = "";
  private error?: string;
  private syncing?: Promise<void>;
  private timer?: ReturnType<typeof setTimeout>;
  private runAgain = false;
  private refreshed = 0;
  private inFlight = new Set<string>();
  private retry = 0;
  private drafts = new Map<string, DraftWrite>();

  constructor(
    private store: LocalPages,
    private uuid: () => string,
    private broadcast?: () => void,
  ) {
    this.local = store
      .load()
      .then((data) => {
        if (data) this.state = data;
        this.publish();
      })
      .catch((error) => this.failed(error));
  }
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  view = () => this.snapshot;
  private active(doc: PaperDoc) {
    return this.state.manifest?.extensions?.[paperSection(doc)] !== false;
  }
  private publish() {
    this.snapshot = {
      extensions: this.state.manifest?.extensions,
      items: Object.values(this.state.copies).filter(c => this.active(c.doc)).map((c) => ({
        id: c.id,
        doc: c.doc,
        modified: c.modified,
        rev: c.base?.rev ?? 0,
        by: c.base?.by,
        pending: dirty(c),
        conflict: c.conflict?.doc,
        draft: this.drafts.get(c.id)?.latest,
      })),
      ready: !!this.state.manifest,
      connected: !!this.rpc,
      generation: this.generation || this.state.generation || "",
      busy: !!this.syncing,
      error: this.error,
      pending: this.state.outbox,
      refreshed: this.refreshed,
    };
    this.listeners.forEach((fn) => fn());
  }
  private failed(error: unknown) {
    this.error = error instanceof Error ? error.message : String(error);
    this.publish();
  }
  /** Serialize persistence, never network waits, behind this queue. Re-evaluate
   * each edit against the other window's state if its commit won the race. */
  private change(
    fn: (state: Library) => string[] | undefined,
    draft?: { saved(): void; failed(error: unknown): void },
  ) {
    const next = this.local.then(async () => {
      for (;;) {
        const state = { ...this.state, copies: { ...this.state.copies }, version: this.state.version + 1 };
        const touched = fn(state);
        if (!touched) {
          if (draft) {
            draft.saved();
            this.publish();
          }
          return;
        }
        if (await this.store.save(state, touched)) {
          this.state = state;
          draft?.saved();
          this.publish();
          this.broadcast?.();
          return;
        }
        const latest = await this.store.load();
        if (!latest) throw new Error("本机副本已变化，请重新打开。");
        this.state = latest;
        this.publish();
      }
    });
    this.local = next.catch((error) => {
      if (draft) draft.failed(error);
      else this.failed(error);
    });
    return next;
  }
  // Keep unsaved input with this pairing, not with a mounted editor. A failed
  // write is never the base for the next three-way merge. Run the completion
  // inside the local queue, before the next keystroke can acquire the replica.
  private async edit(id: string, doc: PaperDoc, from?: PaperDoc, autosave = false) {
    const modified = Date.now();
    const attempt = { doc };
    const draft: DraftWrite | undefined =
      autosave && from ? this.drafts.get(id) ?? { base: from, target: id, latest: attempt } : undefined;
    if (draft) {
      draft.latest = attempt;
      this.drafts.set(id, draft);
      this.publish();
    }
    let writtenTo = id;
    await this.change((state) => {
      const key = draft?.target ?? id;
      const base = draft?.base ?? from;
      const next = key === id ? doc : { ...doc, title: doc.title + " (副本)" };
      writtenTo = key;
      const old = state.copies[key];
      if (old && same(next, old.doc)) return;
      if (old && !base) throw new Error("这篇内容已经存在。");
      if (!old && base) throw new Error("找不到原稿。");
      const merged = old && !same(base, old.doc) ? reconcile(base, next, old.doc) : next;
      if (!merged) {
        // Another editor committed a conflicting change. Keep its revision
        // intact and route any already queued keystrokes to the same copy.
        writtenTo = this.uuid();
        state.copies[writtenTo] = { id: writtenTo, modified, doc: { ...doc, title: doc.title + " (副本)" } };
      } else state.copies[key] = { ...old, id: key, doc: merged, modified };
      return [writtenTo];
    }, draft && {
      saved: () => {
        draft.target = writtenTo;
        draft.base = writtenTo === id ? doc : { ...doc, title: doc.title + " (副本)" };
        if (draft.latest === attempt) this.drafts.delete(id);
      },
      failed: (error) => {
        if (draft.latest !== attempt) return;
        draft.latest = { doc, error: String(error) || "保存失败" };
        this.publish();
      },
    });
    this.requestSync();
  }
  refreshLocal() {
    this.local = this.local
      .then(async () => {
        const data = await this.store.load();
        if (data && data.version > this.state.version) {
          this.state = data;
          this.publish();
        }
      })
      .catch((error) => this.failed(error));
  }
  connect(rpc: PaperRPC | undefined, generation: string) {
    this.generation = generation;
    this.rpc = rpc;
    clearTimeout(this.timer);
    this.publish();
    if (rpc) this.requestSync(0);
  }
  requestSync(delay = 350) {
    if (!this.rpc) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.sync(), delay);
  }
  private async call<T>(query: PaperRequest, rpc = this.rpc): Promise<T> {
    if (!rpc || rpc !== this.rpc) throw new Error("MiBo 主机已断开或切换。");
    const value = await rpc({ ...query, library: this.state.manifest?.library });
    if (rpc !== this.rpc) throw new Error("MiBo 主机已切换。");
    return value as T;
  }
  async sync() {
    if (!this.rpc) return;
    if (this.syncing) {
      this.runAgain = true;
      return this.syncing;
    }
    const rpc = this.rpc;
    this.error = undefined;
    this.syncing = this.exchange(rpc)
      .then(() => {
        this.retry = 0;
        this.refreshed++;
      })
      .catch((error) => {
        if (rpc === this.rpc) {
          this.failed(error);
          this.retry++;
          this.requestSync(Math.min(60000, 1500 * 2 ** Math.min(6, this.retry)));
        }
      })
      .finally(() => {
        this.syncing = undefined;
        this.publish();
        if (this.runAgain) {
          this.runAgain = false;
          this.requestSync();
        }
      });
    this.publish();
    return this.syncing;
  }
  private async exchange(rpc: PaperRPC) {
    await this.local;
    const hello = await this.call<Manifest>({ action: "hello" }, rpc);
    if (!hello?.library || !Number.isSafeInteger(hello.cursor)) throw new Error("请更新 MiBo 主机后打开。");
    await this.change((state) => {
      if (state.manifest && state.manifest.library !== hello.library)
        throw new Error("主机资料库已更换。本机原稿已保留，请重新核对配对。");
      if (state.cursor > hello.cursor) throw new Error("主机版本回退，本机修改已保留。");
      if (state.manifest && state.generation === this.generation && same(state.manifest.extensions, hello.extensions))
        return;
      // Re-read the snapshot when a previously excluded collection reopens.
      const prior = state.manifest?.extensions;
      if (prior && ((!prior.notes && hello.extensions?.notes !== false) ||
          (!prior.journal && hello.extensions?.journal !== false))) state.cursor = 0;
      state.generation = this.generation;
      state.manifest = hello;
      return [];
    });
    // A folder/book must arrive before its contents.
    const priority = (c: Copy) => (c.doc.kind === "folder" || c.doc.kind === "book" ? 0 : 1);
    const queue = Object.values(this.state.copies)
      .filter((c) => this.active(c.doc) && !c.conflict && dirty(c))
      .sort((a, b) => priority(a) - priority(b));
    const errors: unknown[] = [];
    for (const item of queue) {
      if (rpc !== this.rpc) return;
      try {
        await this.push(item.id, rpc);
      } catch (error) {
        errors.push(error);
      }
    }
    // Only a continuous page of incoming revisions can advance the shared cursor.
    let until: number | undefined;
    while (rpc === this.rpc) {
      const since = this.state.cursor;
      const page = await this.call<Feed>({ action: "pull", since, until }, rpc);
      if (!page || page.next < since || page.next > page.until || (page.more && page.next === since))
        throw new Error("同步进度无效，请重试。");
      // A capability toggle between hello and pull can hide rows in this page.
      // Restart with the current activation state before advancing the cursor.
      if (page.extensions && !same(page.extensions, this.state.manifest?.extensions)) {
        this.runAgain = true;
        return;
      }
      until = page.until;
      await this.change((state) => {
        if (state.cursor !== since || page.next === since) return;
        for (const entry of page.entries) state.copies[entry.id] = incoming(state.copies[entry.id], entry);
        state.cursor = page.next;
        return page.entries.map((e) => e.id);
      });
      if (!page.more || this.state.cursor >= until) break;
    }
    for (const req of this.state.outbox) {
      const item = this.state.copies[req.page];
      if (!item || !this.active(item.doc) || item.conflict || dirty(item) || item.doc.trashed) continue;
      try {
        await this.dispatch(req, rpc);
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length) throw errors[0];
  }
  private async push(id: string, rpc: PaperRPC) {
    await this.change((state) => {
      const c = state.copies[id];
      if (!c || c.conflict || !dirty(c) || c.sending) return;
      state.copies[id] = { ...c, sending: { id, base: c.base?.rev ?? 0, op: this.uuid(), doc: c.doc } };
      return [id];
    });
    const edit = this.state.copies[id]?.sending;
    if (!edit) return;
    for (const a of assets(edit.doc)) {
      if (this.state.sentAssets.includes(a.id)) continue;
      const first = await this.store.readPart(a.id, 0);
      if (first === undefined) continue; // A remote asset can remain uncached.
      for (let offset = 0; ; ) {
        const data = offset === 0 ? first : await this.store.readPart(a.id, offset);
        if (data === undefined) throw new Error("本机附件缺少分块，请重新选择原件。");
        const reply = await this.call<{ received: number }>({ action: "asset-put", asset: a, offset, data }, rpc);
        if (reply.received === a.size) break;
        if (reply.received <= offset || reply.received > a.size) throw new Error("主机未确认附件分块。");
        offset = reply.received;
      }
      await this.change((state) => {
        state.sentAssets = [...new Set([...state.sentAssets, a.id])];
        return [];
      });
    }
    const receipt = await this.call<Commit>({ action: "save", edit }, rpc);
    const row = receipt.ok ? receipt.entry : receipt.current;
    if (row.id !== id || (receipt.ok && !same(row.doc, edit.doc))) throw new Error("保存回执不匹配。");
    await this.change((state) => {
      const c = state.copies[id];
      if (!c || c.sending?.op !== edit.op) return;
      const remaining = { ...c, sending: undefined };
      if (receipt.ok) {
        const ack = {
          ...remaining,
          base: row,
          modified: same(c.doc, edit.doc) ? row.modified : c.modified,
          conflict: undefined,
        };
        state.copies[id] = c.conflict && c.conflict.rev > row.rev ? incoming(ack, c.conflict) : ack;
      } else state.copies[id] = incoming(remaining, row);
      return [id];
    });
    const current = this.state.copies[id];
    if (current && !current.conflict && dirty(current)) this.runAgain = true;
  }
  private async dispatch(req: Submission, rpc: PaperRPC) {
    if (this.inFlight.has(req.id) || !this.state.outbox.some((item) => item.id === req.id)) return;
    if (req.generation !== this.generation) throw new Error("原 MiBo 对话已切换，请撤回旧委托并重新提交。");
    this.inFlight.add(req.id);
    try {
      const result = await this.call<Job>({ action: "submit", request: req }, rpc);
      if (result.id !== req.id) throw new Error("委托尚未确认。");
      await this.change((state) => {
        if (!state.outbox.some((r) => r.id === req.id)) return;
        state.outbox = state.outbox.filter((r) => r.id !== req.id);
        return [];
      });
      if (result.status === "failed") this.failed(result.error ?? "提交失败");
    } finally {
      this.inFlight.delete(req.id);
    }
  }
  toggle(id: string, item: string, checked: boolean) {
    const doc = this.state.copies[id]?.doc;
    if (doc?.kind !== "note") throw new Error("笔记已移除。");
    return this.command({ type: "edit", id, from: doc, doc: checkTask(doc, item, checked) });
  }
  command = async <T = void>(cmd: Command): Promise<T> => {
    switch (cmd.type) {
      case "sync":
        await this.sync();
        break;
      case "edit":
      case "draft":
        await this.edit(cmd.id, cmd.doc, cmd.from, cmd.type === "draft");
        break;
      case "retry-draft": {
        const draft = this.drafts.get(cmd.id);
        if (draft?.latest.error) await this.edit(cmd.id, draft.latest.doc, draft.base, true);
        break;
      }
      case "resolve":
        await this.change((state) => {
          const c = state.copies[cmd.id];
          if (this.drafts.has(cmd.id) || !c?.conflict || !same(c.conflict.doc, cmd.expected)) throw new Error("版本已变化，请重新比较。");
          const touched = [cmd.id];
          if (cmd.choice === "both") {
            const id = this.uuid();
            state.copies[id] = {
              id,
              modified: Date.now(),
              doc: { ...c.doc, trashed: false, title: c.doc.title + " (副本)" },
            };
            touched.push(id);
          }
          const base = c.conflict;
          state.copies[c.id] = {
            id: c.id,
            base,
            doc: cmd.choice === "mine" ? c.doc : base.doc,
            modified: Date.now(),
          };
          return touched;
        });
        this.requestSync(0);
        break;
      case "asset-add":
        await this.store.writePart(cmd.id, cmd.offset, cmd.data);
        break;
      case "asset-read": {
        const cached = await this.store.readPart(cmd.asset.id, cmd.offset);
        if (cached !== undefined) return cached as T;
        const part = await this.call<{ asset: AssetRef; data: string }>({
          action: "asset-get",
          id: cmd.asset.id,
          offset: cmd.offset,
        });
        if (!same(part.asset, cmd.asset)) throw new Error("附件已更改。");
        await this.store.writePart(cmd.asset.id, cmd.offset, part.data);
        if (!this.state.sentAssets.includes(cmd.asset.id)) {
          await this.change((state) => {
            state.sentAssets = [...new Set([...state.sentAssets, cmd.asset.id])];
            return [];
          });
        }
        return part.data as T;
      }
      case "submit":
        await this.change((state) => {
          const item = state.copies[cmd.request.page];
          if (!item || item.conflict || item.doc.trashed || this.drafts.get(item.id)?.latest.error) throw new Error("请先确认要提交的版本。");
          if (state.outbox.some((r) => r.id === cmd.request.id)) return;
          state.outbox = [...state.outbox, cmd.request];
          return [];
        });
        this.requestSync(0);
        break;
      case "withdraw":
        if (this.inFlight.has(cmd.id)) throw new Error("正在核对提交回执。");
        await this.change((state) => {
          state.outbox = state.outbox.filter((r) => r.id !== cmd.id);
          return [];
        });
        break;
      case "remote":
        return this.call<T>(cmd.query);
    }
    return undefined as T;
  };
}

export type LibraryHeader = Omit<Library, "copies">;
export function extractHeader(state: Library): LibraryHeader {
  const { version, manifest, generation, cursor, outbox, sentAssets } = state;
  return { version, manifest, generation, cursor, outbox, sentAssets };
}
