import { LibraryStore } from "../../../extensions/library/store";
import { LedgerStore } from "../../../extensions/ledger/store";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  assets,
  partSize,
  same,
  type AssetRef,
  type Commit,
  type Edit,
  type Feed,
  type Job,
  type Manifest,
  type PaperDoc,
  type Revision,
  type Submission,
  type TrashEntry,
} from "../../../shared/paper/model";
import { editSchema } from "./schema";

type Row = Record<string, unknown>;
function decode(row: Row): Revision {
  return {
    id: String(row.id),
    rev: Number(row.rev),
    seq: Number(row.seq),
    created: Number(row.created),
    modified: Number(row.modified),
    by: row.by === "mibo" ? "mibo" : "user",
    doc: JSON.parse(String(row.doc)) as PaperDoc,
  };
}
function signature(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
function manifest(db: DatabaseSync): Manifest {
  const row = db
    .prepare("SELECT library, (SELECT IFNULL(MAX(seq),0) FROM revisions) AS cursor FROM settings")
    .get()!;
  return {
    library: String(row.library),
    cursor: Number(row.cursor),
  };
}
function head(db: DatabaseSync, id: string) {
  const row = db.prepare("SELECT * FROM revisions WHERE id=? ORDER BY rev DESC LIMIT 1").get(id);
  return row && decode(row);
}
function activeNote(doc: PaperDoc) {
  return doc.kind === "note" && !doc.trashed;
}

/** One library per MiBo instance. Its rows never belong to a chat generation. */
export class PaperStore {
  readonly library: LibraryStore;
  readonly ledger: LedgerStore;
  constructor(private readonly directory: string) { this.ledger=new LedgerStore(directory); this.library=new LibraryStore(directory); }

  private use<T>(run: (db: DatabaseSync) => T, write = false): T {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(path.join(this.directory, "personal-pages.sqlite"));
    try {
      db.exec("PRAGMA busy_timeout=3000");
      if (!db.prepare("PRAGMA user_version").get()?.user_version) {
        db.exec("BEGIN IMMEDIATE");
        try {
          db.exec(
            "CREATE TABLE IF NOT EXISTS settings (singleton INTEGER PRIMARY KEY,library TEXT)",
          );
          db.prepare("INSERT OR IGNORE INTO settings(singleton,library) VALUES(1,?)").run(randomUUID());
          db.exec(
            "CREATE TABLE IF NOT EXISTS revisions(seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT,rev INTEGER,created INTEGER,modified INTEGER," +
              "by TEXT,doc TEXT,op TEXT UNIQUE,digest TEXT,UNIQUE(id,rev));" +
              "CREATE TABLE IF NOT EXISTS assets(id TEXT PRIMARY KEY,meta TEXT,received INTEGER);" +
              "CREATE TABLE IF NOT EXISTS parts(id TEXT,offset INTEGER,data BLOB,PRIMARY KEY(id,offset));" +
              "CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,page TEXT,created INTEGER,device TEXT,digest TEXT,result TEXT);" +
              "CREATE INDEX IF NOT EXISTS page_jobs ON jobs(page,created);" +
              "PRAGMA user_version=1; COMMIT",
          );
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      }
      if (!write) return run(db);
      db.exec("BEGIN IMMEDIATE");
      try {
        const value = run(db);
        db.exec("COMMIT");
        return value;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    } finally {
      db.close();
    }
  }
  hello() {
    return this.use(manifest);
  }
  read(id: string) {
    return this.use((db) => head(db, id));
  }
  previous(id: string, rev: number) {
    return this.use((db) => {
      const row = db.prepare("SELECT * FROM revisions WHERE id=? AND rev<? ORDER BY rev DESC LIMIT 1").get(id, rev);
      return row ? decode(row) : null;
    });
  }
  pull(since: number, until?: number): Feed {
    return this.use((db) => {
      const cursor = manifest(db).cursor;
      const high = until ?? cursor;
      if (high > cursor || high < since) throw new Error("手账或笔记库已恢复，请重新同步。");
      const rows = db
        .prepare(
          "SELECT * FROM revisions WHERE seq IN " +
            "(SELECT MAX(seq) FROM revisions WHERE seq>? AND seq<=? GROUP BY id) ORDER BY seq LIMIT 65",
        )
        .iterate(since, high);
      const entries: Revision[] = [];
      let bytes = 0,
        more = false;
      for (const row of rows) {
        if (
          entries.length &&
          (entries.length === 64 || bytes + Buffer.byteLength(String(row.doc)) > 2 * 1024 * 1024)
        ) {
          more = true;
          break;
        }
        entries.push(decode(row));
        bytes += Buffer.byteLength(String(row.doc));
      }
      return { until: high, next: more ? entries[entries.length - 1].seq : high, entries, more };
    });
  }
  save(raw: Edit, by: Revision["by"] = "user"): Commit {
    const edit = editSchema.parse(raw);
    return this.use((db) => {
      const current = head(db, edit.id);
      if (by === "mibo" && (!activeNote(edit.doc) || (current && !activeNote(current.doc))))
        throw new Error("没有访问这篇笔记的权限。");
      const fingerprint = signature([by, edit]);
      const prior = db.prepare("SELECT * FROM revisions WHERE op=?").get(edit.op);
      if (prior) {
        if (prior.digest !== fingerprint) throw new Error("同一操作的保存内容已改变。");
        return { ok: true, entry: decode(prior) };
      }
      if (current?.doc.purged) return { ok: false, current };
      if (current && current.rev !== edit.base) return { ok: false, current };
      if (!current && edit.base !== 0) throw new Error("原稿已不在这份资料库。");
      if (current && current.doc.kind !== edit.doc.kind) throw new Error("不能变更已有内容的类型。");
      const doc = edit.doc;
      if (doc.kind === "sheet" && (head(db, doc.book)?.doc.kind !== "book" || head(db, doc.book)?.doc.purged)) throw new Error("找不到所属手账。");
      if (doc.kind === "note" && doc.folder && head(db, doc.folder)?.doc.kind !== "folder")
        throw new Error("找不到笔记文件夹。");
      for (const asset of assets(doc)) {
        const row = db.prepare("SELECT * FROM assets WHERE id=?").get(asset.id);
        if (!row || row.received !== asset.size || !same(asset, JSON.parse(String(row.meta))))
          throw new Error("附件尚未上传完整，请重新同步。");
      }
      const now = Date.now();
      db.prepare("INSERT INTO revisions(id,rev,created,modified,by,doc,op,digest) VALUES(?,?,?,?,?,?,?,?)").run(
        edit.id,
        edit.base + 1,
        current?.created ?? now,
        now,
        by,
        JSON.stringify(doc),
        edit.op,
        fingerprint,
      );
      return { ok: true, entry: head(db, edit.id)! };
    }, true);
  }
  // Confirm against the exact snapshot, including the pages of discarded books.
  // Retain only a content-free revision so offline devices cannot resurrect old data.
  emptyTrash(section: "notes" | "journal", entries: TrashEntry[]) {
    return this.use(db => {
      const expected = new Map(entries.map(e => [e.id, e.rev]));
      const latest = db.prepare("SELECT * FROM revisions WHERE seq IN (SELECT MAX(seq) FROM revisions GROUP BY id)").all().map(decode);
      const books = new Set(latest.filter(r => r.doc.kind === "book" && r.doc.trashed && !r.doc.purged).map(r=>r.id));
      const targets = latest.filter(({ doc }) => !doc.purged && (section === "notes"
        ? doc.kind === "note" && doc.trashed
        : (doc.kind === "sheet" && books.has(doc.book)) ||
          (doc.trashed && (doc.kind === "sheet" || doc.kind === "book" || doc.kind === "sticker"))));
      if (!targets.length || targets.length !== expected.size || entries.length !== expected.size ||
          targets.some(row => row.rev !== expected.get(row.id))) throw Error("回收站已变化，请同步后重新确认。");
      const unused = new Set<string>();
      for (const row of targets) {
        if (db.prepare("SELECT 1 FROM jobs WHERE page=? AND json_extract(result,'$.status')='running'").get(row.id))
          throw Error("还有创作任务进行中，请稍后再试。");
        for (const old of db.prepare("SELECT doc FROM revisions WHERE id=?").iterate(row.id))
          for (const file of assets(JSON.parse(String(old.doc)))) unused.add(file.id);
        // Submitted schedules have their own lifecycle, independent of the source note.
        db.prepare("DELETE FROM jobs WHERE page=? AND json_extract(result,'$.plan.id') IS NULL").run(row.id);
        db.prepare("UPDATE jobs SET page='schedule' WHERE page=?").run(row.id);
        db.prepare("DELETE FROM revisions WHERE id=?").run(row.id);
        const marker: PaperDoc = section === "notes"
          ? {kind:"folder", title:"", trashed:true, purged:true}
          : {kind:"book", title:"", color:"#000000", trashed:true, purged:true};
        const now = Date.now();
        db.prepare("INSERT INTO revisions(id,rev,created,modified,by,doc,op,digest) VALUES(?,?,?,?,?,?,?,?)")
          .run(row.id, row.rev + 1, now, now, "user", JSON.stringify(marker), randomUUID(), "");
      }
      // Shared attachments, including those in retained document history, must survive.
      if (unused.size) for (const row of db.prepare("SELECT doc FROM revisions").iterate()) {
        for (const file of assets(JSON.parse(String(row.doc)))) unused.delete(file.id);
        if (!unused.size) break;
      }
      for (const id of unused) {
        db.prepare("DELETE FROM parts WHERE id=?").run(id);
        db.prepare("DELETE FROM assets WHERE id=?").run(id);
      }
      return targets.length;
    }, true);
  }

  journals() {
    return this.use(db=>db.prepare(
      "SELECT * FROM revisions WHERE seq IN (SELECT MAX(seq) FROM revisions GROUP BY id) " +
      "AND json_extract(doc,'$.kind') IN ('book','sheet') AND NOT coalesce(json_extract(doc,'$.trashed'),0) ORDER BY seq DESC",
    ).all().map(decode));
  }
  visibleNotes() {
    return this.use((db) => {
      const rows = db
        .prepare(
          "SELECT * FROM revisions WHERE seq IN (SELECT MAX(seq) FROM revisions GROUP BY id) " +
            "AND json_extract(doc,'$.kind')='note' " +
            "AND NOT coalesce(json_extract(doc,'$.trashed'),0) ORDER BY seq DESC",
        )
        .all();
      return rows.map(decode);
    });
  }
  putAsset(asset: AssetRef, offset: number, data: string) {
    const part = Buffer.from(data, "base64");
    if (
      offset % partSize !== 0 ||
      offset > asset.size ||
      part.length !== Math.min(partSize, asset.size - offset) ||
      (asset.size > 0 && !part.length)
    )
      throw new Error("附件分块长度不符。");
    return this.use((db) => {
      const row = db.prepare("SELECT * FROM assets WHERE id=?").get(asset.id);
      if (row && !same(JSON.parse(String(row.meta)), asset)) throw new Error("附件标识已被占用。");
      const received = Number(row?.received ?? 0);
      if (offset > received) throw new Error("请先上传缺少的附件分块。");
      const prior = db.prepare("SELECT data FROM parts WHERE id=? AND offset=?").get(asset.id, offset);
      if (prior) {
        if (!part.equals(prior.data as Uint8Array)) throw new Error("附件原件已改变。");
        return { received };
      }
      if (!row) db.prepare("INSERT INTO assets VALUES(?,?,0)").run(asset.id, JSON.stringify(asset));
      db.prepare("INSERT INTO parts VALUES(?,?,?)").run(asset.id, offset, part);
      db.prepare("UPDATE assets SET received=? WHERE id=?").run(offset + part.length, asset.id);
      return { received: offset + part.length };
    }, true);
  }
  getAsset(id: string, offset: number) {
    return this.use((db) => {
      const row = db
        .prepare("SELECT data,meta,received FROM parts JOIN assets USING(id) WHERE id=? AND offset=?")
        .get(id, offset);
      if (!row) throw new Error("找不到附件。");
      const asset = JSON.parse(String(row.meta)) as AssetRef;
      if (row.received !== asset.size) throw new Error("附件还在上传。");
      return { asset, data: Buffer.from(row.data as Uint8Array).toString("base64") };
    });
  }
  discardAsset(id: string) {
    this.use((db) => {
      db.prepare("DELETE FROM parts WHERE id=?").run(id);
      db.prepare("DELETE FROM assets WHERE id=?").run(id);
    }, true);
  }
  job(id: string) {
    return this.use((db) => {
      const row = db.prepare("SELECT * FROM jobs WHERE id=?").get(id);
      return (
        row && { job: JSON.parse(String(row.result)) as Job, device: String(row.device), digest: String(row.digest) }
      );
    });
  }
  jobs(page: string) {
    return this.use((db) =>
      db
        .prepare("SELECT result FROM jobs WHERE page=? ORDER BY created DESC")
        .all(page)
        .map((row) => JSON.parse(String(row.result)) as Job),
    );
  }
  reserve(request: Submission, device: string, parts?: unknown) {
    const digest = signature(parts === undefined ? request : [request, parts]);
    const prev = this.job(request.id);
    if (prev) {
      if (prev.device !== device || prev.digest !== digest) throw new Error("不能重复使用另一次提交的编号。");
      return { fresh: false, job: prev.job };
    }
    const job: Job = {
      id: request.id,
      page: request.page,
      kind: request.data.kind,
      created: Date.now(),
      status: "running",
    };
    this.use(
      (db) =>
        db
          .prepare("INSERT INTO jobs VALUES(?,?,?,?,?,?)")
          .run(job.id, job.page, job.created, device, digest, JSON.stringify(job)),
      true,
    );
    return { fresh: true, job };
  }
  finish(job: Job) {
    this.use(
      (db) =>
        db
          .prepare("UPDATE jobs SET result=? WHERE id=? AND json_extract(result,'$.status')='running'")
          .run(JSON.stringify(job), job.id),
      true,
    );
    return this.job(job.id)!.job;
  }
  interruptDrawing() {
    this.use(
      (db) =>
        db
          .prepare(
            "UPDATE jobs SET result=json_set(result,'$.status','failed','$.error',?) " +
              "WHERE json_extract(result,'$.status')='running' AND json_extract(result,'$.kind')='draw'",
          )
          .run("上次绘制已中断，原稿已保存。"),
      true,
    );
  }
}
