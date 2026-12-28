import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname } from "node:path";
import { z } from "zod";
import type { ReadPrivateFile } from "./mibo-agents/files";
import { tool } from "./mibo-agents/tools";
import { channelFileName, type ChannelAttachment } from "./mibo-channels/types";

const prefix = "/mibo-shared/";
const hash = (input: string) => createHash("sha256").update(input).digest("hex");
const types: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
};

// Only the configured public origin is returned. No trust in Host/X-Forwarded headers.
// A deployment must expose just the shared path over HTTPS, never the management API.
export class FileLinks {
  private constructor(
    private db: DatabaseSync,
    private origin: string,
    private generation: () => string | undefined,
  ) {
    db.exec(
      "CREATE TABLE IF NOT EXISTS file_links(id TEXT PRIMARY KEY,token_hash TEXT NOT NULL UNIQUE,generation TEXT NOT NULL,origin TEXT NOT NULL,name TEXT NOT NULL,expires INTEGER NOT NULL,body BLOB NOT NULL)",
    );
    this.prune();
  }
  static configured(db: DatabaseSync, source: string | undefined, current: () => string | undefined) {
    if (!source) return;
    const url = new URL(source);
    if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash)
      throw Error("文件分享地址必须是 HTTPS 站点根地址。");
    return new FileLinks(db, url.origin, current);
  }
  private prune() {
    this.db.prepare("DELETE FROM file_links WHERE expires<=? OR origin!=?").run(Date.now(), this.origin);
  }
  clearExpired() {
    this.prune();
  }
  create(generation: string, file: ChannelAttachment, minutes: number) {
    if (this.generation() !== generation) throw Error("原会话已失效。");
    const expires = Date.now() + minutes * 60000;
    if (!Number.isSafeInteger(expires) || expires <= Date.now()) throw Error("链接有效时间不正确。");
    this.prune();
    const id = randomUUID(),
      token = randomBytes(32).toString("hex");
    const name = channelFileName(file.name);
    this.db
      .prepare("INSERT INTO file_links VALUES(?,?,?,?,?,?,?)")
      .run(id, hash(token), generation, this.origin, name, expires, file.bytes);
    return { id, url: this.origin + prefix + token, name, expires, size: file.bytes.byteLength };
  }
  revoke(generation: string, id: string) {
    return {
      revoked: !!this.db.prepare("DELETE FROM file_links WHERE generation=? AND id=?").run(generation, id).changes,
    };
  }
  list(generation: string) {
    this.prune();
    return this.db
      .prepare("SELECT id,name,expires,length(body) AS size FROM file_links WHERE generation=? AND origin=?")
      .all(generation, this.origin);
  }
  serve(req: IncomingMessage, res: ServerResponse) {
    if (!req.url?.startsWith(prefix)) return false;
    const token = req.url.slice(prefix.length),
      generation = this.generation();
    const row =
      (req.method === "GET" || req.method === "HEAD") && generation && /^[a-f0-9]{64}$/.test(token)
        ? this.db
            .prepare("SELECT name,body FROM file_links WHERE token_hash=? AND expires>? AND generation=? AND origin=?")
            .get(hash(token), Date.now(), generation, this.origin)
        : undefined;
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Robots-Tag", "noindex, nofollow, noarchive");
    res.setHeader(
      "Content-Security-Policy",
      "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    );
    if (!row) {
      res.writeHead(404);
      res.end();
      return true;
    }
    const name = String(row.name),
      type = types[extname(name).toLowerCase()];
    const bytes = row.body as Uint8Array;
    res.setHeader("Content-Type", type ?? "application/octet-stream");
    res.setHeader(
      "Content-Disposition",
      (type ? "inline" : "attachment") +
        "; filename*=UTF-8''" +
        encodeURIComponent(name).replace(/['()*]/g, (s) => "%" + s.charCodeAt(0).toString(16)),
    );
    res.setHeader("Content-Length", bytes.byteLength);
    res.writeHead(200);
    res.end(req.method === "GET" ? bytes : undefined);
    return true;
  }
}
export function fileLinksTool(
  links: FileLinks,
  generation: string,
  read: ReadPrivateFile,
  guard: () => void,
  signal: AbortSignal,
) {
  return tool(
    "mibo_file_link",
    "临时分享文件",
    "按用户明确的分享委托，create 使用私有 fileId 和有效分钟数生成快照链接。持链接者可访问；HTML 仅静态预览。list 列出有效记录，revoke 按 id 停止访问，不收回已下载内容。",
    z.strictObject({
      action: z.enum(["list", "create", "revoke"]),
      fileId: z.string().optional(),
      minutes: z.int().positive().optional(),
      id: z.string().optional(),
    }),
    guard,
    async (args) => {
      if (args.action === "list") return links.list(generation);
      if (args.action === "revoke") return links.revoke(generation, z.uuid().parse(args.id));
      if (!args.fileId || !args.minutes) throw Error("请指定私有文件 ID 和有效分钟数。");
      const file = await read({ fileId: args.fileId }, signal);
      guard();
      return links.create(generation, file, args.minutes);
    },
  );
}
