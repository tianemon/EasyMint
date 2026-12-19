import { randomUUID } from "node:crypto";
import { browserAssetMime } from "../../shared/chat-assets";
import { openWorkspaceLink } from "./workspace-links";
import { assetByteRange } from "./asset-byte-range";
import { constants } from "node:fs";
import { open, realpath, stat } from "node:fs/promises";
import http, { type Server } from "node:http";
import path from "node:path";
import { pipeline } from "node:stream/promises";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".gif": "image/gif", ".webp": "image/webp", ".avif": "image/avif", ".ico": "image/x-icon",
  ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".otf": "font/otf",
  ".mp4": "video/mp4", ".webm": "video/webm", ".mp3": "audio/mpeg", ".wav": "audio/wav", ".pdf": "application/pdf",
};

export function previewMime(file: string): string | undefined {
  return MIME[path.extname(file).toLowerCase()];
}

interface PreviewServer { server: Server; origin: string }
const previews = new Map<string, Promise<PreviewServer>>();

function inside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function publicPath(root: string, target: string): boolean {
  if (!inside(root, target)) return false;
  const parts = path.relative(root, target).split(path.sep);
  // The generated design gallery is a preview asset; other hidden configuration stays private.
  return parts.every((part, index) => !part.startsWith(".") ||
    (index === 0 && part === ".easymint" && parts[1] === "design"));
}

async function previewFile(root: string, file: string): Promise<string> {
  if (!publicPath(root, file)) throw new Error("预览路径必须位于项目内，且不能指向隐藏配置");
  const resolved = await realpath(file);
  if (!publicPath(root, resolved) || !(await stat(resolved)).isFile()) throw new Error("预览文件不可访问");
  if (!previewMime(resolved)) throw new Error("不支持预览此文件类型");
  return resolved;
}

interface SingleAsset { pathname: string; file: string; mime: string; valid: () => boolean; dev: number; ino: number; restricted: boolean }
async function startServer(root: string, single?: SingleAsset): Promise<PreviewServer> {
  const server = http.createServer((request, response) => {
    void (async () => {
      const address = server.address();
      if (!address || typeof address === "string") { response.writeHead(503).end(); return; }
      const host = `127.0.0.1:${address.port}`;
      const origin = `http://${host}`;
      // Keep project assets local, including against DNS rebinding and cross-site fetches.
      if (request.headers.host !== host || (request.headers.origin && request.headers.origin !== origin)
        || request.headers["sec-fetch-site"] === "cross-site") { response.writeHead(403).end(); return; }
      if (request.method !== "GET" && request.method !== "HEAD") { response.writeHead(405, { Allow: "GET, HEAD" }).end(); return; }
      const pathname = decodeURIComponent(new URL(request.url ?? "/", origin).pathname);
      if (pathname.includes("\\") || pathname.includes("\0")) { response.writeHead(400).end(); return; }
      let file: string;
      if (single) {
        if (pathname !== single.pathname || !single.valid()) throw new Error("Invalid preview");
        file = single.file;
        if (await realpath(file) !== file) throw new Error("File changed");
      } else {
        const target = path.resolve(root, `.${pathname}`);
        file = await previewFile(root, pathname.endsWith("/") ? path.join(target, "index.html") : target);
      }
      const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      try {
        const info = await handle.stat();
        if (!info.isFile() || (single && (info.dev !== single.dev || info.ino !== single.ino || !single.valid()))) throw new Error("File changed");
        const range = request.headers.range;
        const bounds = range ? assetByteRange(range, info.size) : { start: 0, end: info.size - 1 };
        if (!bounds) { response.writeHead(416, {"Content-Range": `bytes */${info.size}`}).end(); return; }
        const { start, end } = bounds;
        response.writeHead(range ? 206 : 200, {
          "Accept-Ranges": "bytes",
          "Content-Length": end - start + 1,
          ...(range ? {"Content-Range": `bytes ${start}-${end}/${info.size}`} : {}),
          "Content-Type": single?.mime ?? previewMime(file)!,
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
          "Cross-Origin-Resource-Policy": "same-origin",
          "Content-Security-Policy": single?.restricted && /^(text\/html|image\/svg\+xml)/.test(single.mime)
            ? "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'"
            : "frame-ancestors 'self'",
        });
        if (request.method === "HEAD" || !info.size) response.end();
        else await pipeline(handle.createReadStream({start, end, autoClose:false}), response);
      } finally { await handle.close(); }
    })().catch(() => {
      if (!response.headersSent) response.writeHead(404).end();
      else response.destroy();
    });
  });
  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => { reject(error); };
    server.once("error", onError);
    server.listen(0, "127.0.0.1", () => { server.off("error", onError); resolve(); });
  });
  server.unref();
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("无法创建本地预览地址");
  return { server, origin: `http://127.0.0.1:${address.port}` };
}

/** Project pages use the project origin so relative assets keep working. */
export async function createAssetPreview(projectPath: string, filePath: string): Promise<{ url: string; filePath: string }> {
  const root = await realpath(projectPath);
  const project = path.resolve(projectPath);
  const input = path.resolve(project, filePath);
  if (!inside(project, input)) throw new Error("预览路径必须位于项目内");
  const requested = path.resolve(root, path.relative(project, input));
  const file = await previewFile(root, requested);
  if (![".html", ".htm", ".svg"].includes(path.extname(file).toLowerCase())) throw new Error("请选择静态 HTML 或 SVG；框架应用请使用其开发服务地址");
  let pending = previews.get(root);
  if (!pending) {
    pending = startServer(root);
    previews.set(root, pending);
    void pending.catch(() => { if (previews.get(root) === pending) previews.delete(root); });
  }
  const { origin } = await pending;
  const relative = path.relative(root, requested).split(path.sep).map(encodeURIComponent).join("/");
  return { url: `${origin}/${relative}`, filePath: requested };
}

export async function closeAssetPreviews(): Promise<void> {
  const pending = [...previews.values()];
  previews.clear();
  await Promise.all(pending.map(async item => {
    const preview = await item.catch(() => undefined);
    if (!preview) return;
    await new Promise<void>((resolve, reject) => {
      preview.server.close(error => { if (error) reject(error); else resolve(); });
      preview.server.closeAllConnections();
    });
  }));
}

/** Only a live project page may resolve neighbouring assets. Snapshots, media and
 * explicitly selected external files get a single-file origin for the tab lifetime. */
export async function openBrowserAsset(host: Electron.WebContents, root: string | undefined, file: string, valid: () => boolean, restricted = false) {
  const mime = browserAssetMime(file);
  if (!mime) throw new Error("Unsupported browser file");
  if (root && (mime === "text/html" || mime === "image/svg+xml")) {
    const {url} = await createAssetPreview(root, file);
    if (!valid()) throw new Error("Project changed");
    return openWorkspaceLink(host, url, true);
  }
  const resolved = await realpath(file);
  const {dev, ino} = await stat(resolved);
  const pathname = `/${randomUUID()}/${path.basename(file)}`;
  const {server, origin} = await startServer("", {file: resolved, pathname, dev, ino, valid, restricted,
    mime: mime.startsWith("text/") ? `${mime}; charset=utf-8` : mime});
  const close = () => { server.close(); server.closeAllConnections(); };
  try {
    if (!valid()) throw new Error("Project changed");
    const tab = openWorkspaceLink(host, origin + pathname.split("/").map(encodeURIComponent).join("/"), true);
    if (!tab) throw new Error("Browser unavailable");
    tab.once("destroyed", close);
    return tab;
  } catch (error) { close(); throw error; }
}
