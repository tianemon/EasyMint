import { assetByteRange } from "./asset-byte-range";
import { MAX_INLINE_HTML_BYTES } from "../../shared/chat-assets";
import { readPageState, savePageState } from "./page-state-store";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { Readable } from "node:stream";
import { inlineHtml } from "./chat-html";
import { projectPagePathname, type ProjectPagePreview } from "./project-page-preview";
import { protocol } from "electron";

const prefix = "em-asset://preview/";
const projectPagePrefix = "em-asset://page-";
interface Lease {
  file: string;
  mime: string;
  owner: number;
  stateFile?: string;
  identity?: { dev: number; ino: number };
  valid: () => boolean;
}
const leases = new Map<string, Lease>();
type PageOwner = Pick<Lease, "owner" | "valid">;
const pluginPages=new Map<string,PageOwner & {html:string}>();
export function leasePluginPage(html:string,scope:PageOwner) {
  const url="em-asset://project-plugin/"+randomUUID();
  pluginPages.set(url,{...scope,html});
  return url;
}
const pages = new Map<string, ProjectPagePreview & PageOwner>();

export function registerAssetScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: "em-asset",
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true,
      },
    },
  ]);
}
export function leaseAsset(lease: Lease): string {
  const url = prefix + randomUUID();
  leases.set(url, lease);
  return url;
}
export function leaseProjectPage(page: ProjectPagePreview, owner: PageOwner): string {
  const origin = projectPagePrefix + randomUUID();
  pages.set(origin, { ...page, ...owner });
  return origin + page.entry;
}
export function releaseAsset(owner: number, url?: string): void {
  if (url) {
    if(pluginPages.get(url)?.owner===owner)pluginPages.delete(url);
    if (leases.get(url)?.owner === owner) leases.delete(url);
    const grant = lookupPage(url);
    if (grant?.page.owner === owner && url === grant.origin + grant.page.entry) pages.delete(grant.origin);
  } else {
    for(const [key,page] of pluginPages)if(page.owner===owner)pluginPages.delete(key);
    for (const [key, lease] of leases) if (lease.owner === owner) leases.delete(key);
    for (const [origin, page] of pages) if (page.owner === owner) pages.delete(origin);
  }
}
export function ownsHtmlLease(owner: number, url: string): boolean {
  const lease = leases.get(url);
  return !!lease && lease.owner === owner && lease.mime === "text/html" && lease.valid();
}
export function saveLeasedPageState(owner: number, url: string, raw: string) {
  const lease = leases.get(url);
  if (!lease?.stateFile || !ownsHtmlLease(owner, url)) throw new Error("Invalid page state grant");
  return savePageState(lease.stateFile, raw);
}
const pagePolicy =
  "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'";

function lookupPage(url: string) {
  if (!url.startsWith(projectPagePrefix)) return;
  const parsed = URL.parse(url);
  if (!parsed || parsed.username || parsed.password || parsed.port) return;
  const origin = `em-asset://${parsed.hostname}`;
  const page = pages.get(origin);
  const pathname = projectPagePathname(parsed.pathname);
  if (page && pathname) return { origin, page, pathname };
}

function staticPageResponse(req: Request, html: string, origin: string): Response {
  return new Response(req.method === "HEAD" ? null : html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": [
        "sandbox", "default-src 'none'", "script-src 'none'", "connect-src 'none'",
        "frame-src 'none'", "form-action 'none'", "base-uri 'none'",
        `style-src 'unsafe-inline' ${origin}`, `img-src data: ${origin}`,
        `media-src data: ${origin}`, `font-src data: ${origin}`,
      ].join("; "),
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "X-DNS-Prefetch-Control": "off",
    },
  });
}

/** Serve only opaque grants. Chromium can seek without buffering an entire movie in IPC. */
export async function assetResponse(req: Request): Promise<Response> {
  if (req.method !== "GET" && req.method !== "HEAD") return new Response(null, { status: 403 });
  const plugin=pluginPages.get(req.url);
  if(plugin){
    if(!plugin.valid()){pluginPages.delete(req.url);return new Response(null,{status:403});}
    return new Response(req.method==="HEAD"?null:plugin.html,{headers:{
      "Content-Type":"text/html; charset=utf-8","Content-Security-Policy":pagePolicy,
      "Referrer-Policy":"no-referrer","Cache-Control":"no-store","X-Content-Type-Options":"nosniff",
    }});
  }
  const project = lookupPage(req.url);
  const inline = !project && req.url.endsWith("?inline");
  let lease: Lease | undefined;
  if (project) {
    const { origin, page, pathname } = project;
    if (!page.valid()) return new Response(null, { status: 403 });
    if (pathname === page.entry) return staticPageResponse(req, page.html, origin);
    const resource = page.files.get(pathname);
    if (resource) lease = { ...resource, owner: page.owner, valid: () => page.valid() && pages.get(origin) === page };
  } else {
    lease = leases.get(inline ? req.url.slice(0, -7) : req.url);
  }
  if (!lease?.valid()) return new Response(null, { status: 403 });
  try {
    if ((await realpath(lease.file)) !== lease.file) return new Response(null, { status: 403 });
    const file = await open(lease.file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    let streaming = false;
    try {
      const stat = await file.stat();
      if (
        !stat.isFile() ||
        (lease.identity && (lease.identity.dev !== stat.dev || lease.identity.ino !== stat.ino)) ||
        (await realpath(lease.file)) !== lease.file ||
        !lease.valid()
      )
        return new Response(null, { status: 403 });
      const headers = new Headers({
        "Content-Type":
          lease.mime.startsWith("text/") || lease.mime === "image/svg+xml"
            ? lease.mime + "; charset=utf-8"
            : lease.mime,
        "Accept-Ranges": "bytes",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store",
        "Access-Control-Allow-Origin": "*",
        "Content-Security-Policy":
          lease.mime === "text/html"
            ? pagePolicy
            : "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox",
      });
      if (inline) {
        if (lease.mime !== "text/html" || stat.size > MAX_INLINE_HTML_BYTES)
          return new Response(null, { status: 400 });
        return new Response(
          req.method === "HEAD"
            ? null
            : inlineHtml(
                await file.readFile("utf8"),
                lease.stateFile ? await readPageState(lease.stateFile) : undefined,
              ),
          {
            headers,
          },
        );
      }
      let start = 0,
        end = stat.size - 1;
      const range = req.headers.get("range");
      if (range) {
        const bounds = assetByteRange(range, stat.size);
        if (!bounds) return new Response(null, {status: 416, headers: {"Content-Range": "bytes */" + stat.size}});
        ({start, end} = bounds);
        headers.set("Content-Range", "bytes " + start + "-" + end + "/" + stat.size);
      }
      headers.set("Content-Length", String(end - start + 1));
      const init = { headers, status: range ? 206 : 200 };
      if (req.method === "HEAD" || !stat.size) return new Response(null, init);
      const stream = file.createReadStream({ start, end, autoClose: true });
      const abort = () => stream.destroy();
      req.signal.addEventListener("abort", abort, { once: true });
      stream.once("close", () => req.signal.removeEventListener("abort", abort));
      if (req.signal.aborted) abort();
      streaming = true;
      return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array<ArrayBuffer>>, init);
    } finally {
      if (!streaming) await file.close();
    }
  } catch {
    return new Response(null, { status: 404 });
  }
}
export function installAssetProtocol(): void {
  protocol.handle("em-asset", assetResponse);
}
