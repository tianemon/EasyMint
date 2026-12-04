import path from "node:path";
import { realpath, stat } from "node:fs/promises";
import { parse, serialize, type DefaultTreeAdapterMap } from "parse5";
import { assetFormat } from "../../shared/chat-assets";
import { FILE_READ_HINTS } from "../../shared/file-read";
import { isPathWithinDirectory, resolveHome } from "../utils/paths";
import { previewMime } from "./asset-preview-service";
import { imageSetUrls } from "./chat-html";
import { canonicalPolicyPath, protectedControlPaths, protectedCredentialPaths, protectedWriteRoots } from "./permission/access-policy";
import { readProjectTextFile } from "./project-file-open";

export interface ProjectPageResource {
  file: string;
  mime: string;
  identity: { dev: number; ino: number };
}

export interface ProjectPagePreview {
  entry: string;
  html: string;
  files: ReadonlyMap<string, ProjectPageResource>;
}

type Kind = "style" | "image" | "media" | "css-url";
type Reference = { url: string; kind: Kind };
const baseOrigin = "https://project-page.invalid";
const resourceLimit = 256;
const lookupLimit = 1024;
const cssParseLimit = 4 * 1024 * 1024;
const cssQuotedPath = String.raw`(?:"[^"]*"|'[^']*')`;
const cssPath = String.raw`(?:${cssQuotedPath}|[^'"()\s]+)`;
const cssReferences = new RegExp(
  String.raw`@import\s+(?:url\(\s*(?<importUrl>${cssPath})\s*\)|(?<importFile>${cssQuotedPath}))|url\(\s*(?<asset>${cssPath})\s*\)`,
  "gi",
);

export function projectPagePathname(pathname: string): string | undefined {
  if (!pathname.startsWith("/")) return;
  try {
    const segments = pathname.slice(1).split("/").map(decodeURIComponent);
    if (segments.some(s => !s || s === "." || s === ".." || /[/\0]/.test(s) || (process.platform === "win32" && s.includes("\\")))) return;
    return "/" + segments.map(encodeURIComponent).join("/");
  } catch {
    return undefined;
  }
}

function sameProjectPath(url: string, from: string): string | undefined {
  const reference = url.trim();
  if (!reference || /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)|\\/i.test(reference)) return;
  const resolved = URL.parse(reference, baseOrigin + from);
  return resolved?.origin === baseOrigin ? projectPagePathname(resolved.pathname) : undefined;
}

function* stylesheetReferences(source: string): Iterable<Reference> {
  const text = source.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const { groups } of text.matchAll(cssReferences)) {
    const url = groups?.importUrl ?? groups?.importFile ?? groups?.asset;
    if (url) yield { url: url.replace(/^['"]|['"]$/g, ""), kind: groups?.asset ? "css-url" : "style" };
  }
}

function prepareHtml(source: string): { html: string; references: Reference[] } {
  const document = parse(source, { scriptingEnabled: false });
  const references: Reference[] = [];
  const nodes: DefaultTreeAdapterMap["node"][] = [document];
  const shouldKeep = (node: DefaultTreeAdapterMap["childNode"]) => {
    if (!("tagName" in node)) return true;
    // Resource hints and automatic navigation have no role in the local preview.
    if (node.tagName === "script" || node.tagName === "base") return false;
    if (node.tagName === "meta" && node.attrs.some(a => a.name === "http-equiv" && a.value.trim().toLowerCase() === "refresh")) return false;
    if (node.tagName !== "link") return true;
    const rel = node.attrs.find(a => a.name === "rel")?.value.trim().toLowerCase();
    return rel === "stylesheet" || rel === "icon" || rel === "shortcut icon";
  };
  while (nodes.length) {
    const node = nodes.pop()!;
    if ("childNodes" in node) {
      node.childNodes = node.childNodes.filter(shouldKeep);
      for (const child of node.childNodes) nodes.push(child);
    }
    if (!("tagName" in node)) continue;
    const attr = (name: string) => node.attrs.find(a => a.name === name)?.value ?? "";
    const add = (url: string, kind: Kind) => {
      if (url && references.length < lookupLimit) references.push({ url, kind });
    };
    const src = attr("src");
    if (node.tagName === "img" || node.tagName === "input" && attr("type").toLowerCase() === "image") add(src, "image");
    if (node.tagName === "video" || node.tagName === "audio" || node.tagName === "source") add(src, "media");
    if (node.tagName === "video") add(attr("poster"), "image");
    if (node.tagName === "image" || node.tagName === "use") add(attr("href"), "image");
    if (node.tagName === "img" || node.tagName === "source") {
      for (const url of imageSetUrls(attr("srcset"))) add(url, "image");
    }
    if (node.tagName === "link") {
      const rel = attr("rel").toLowerCase().split(/\s+/);
      if (rel.includes("stylesheet")) add(attr("href"), "style");
      if (rel.includes("icon")) add(attr("href"), "image");
    }
    const style = node.tagName === "style"
      ? node.childNodes.map(child => "value" in child ? child.value : "").join("")
      : attr("style");
    if (style && references.length < lookupLimit) {
      for (const { url, kind } of stylesheetReferences(style)) {
        add(url, kind);
        if (references.length >= lookupLimit) break;
      }
    }
  }
  return { html: serialize(document, { scriptingEnabled: false }), references };
}

function matches(kind: Kind, mime: string): boolean {
  switch (kind) {
    case "style": return mime === "text/css";
    case "image": return mime.startsWith("image/");
    case "media": return mime.startsWith("audio/") || mime.startsWith("video/");
    case "css-url": return mime.startsWith("font/") || mime.startsWith("image/");
  }
}

export async function projectPagePreview(projectRoot: string, input: string): Promise<ProjectPagePreview> {
  const lexicalRoot = path.resolve(projectRoot);
  const root = await realpath(lexicalRoot);
  const requested = path.resolve(lexicalRoot, resolveHome(input));
  if (!isPathWithinDirectory(lexicalRoot, requested) && !isPathWithinDirectory(root, requested))
    throw new Error(FILE_READ_HINTS["outside-project"]);
  const protectedPaths = [...protectedCredentialPaths(), ...protectedWriteRoots(), ...protectedControlPaths(root)]
    .map(file => canonicalPolicyPath(file, root));
  const allowed = (file: string) => isPathWithinDirectory(root, file) &&
    !protectedPaths.some(protectedPath => isPathWithinDirectory(protectedPath, file));
  const originalRoot = isPathWithinDirectory(lexicalRoot, requested) ? lexicalRoot : root;
  const relative = path.relative(originalRoot, requested);
  const entry = "/" + relative.split(path.sep).map(encodeURIComponent).join("/");
  const file = await realpath(requested);
  if (!allowed(file)) throw new Error(FILE_READ_HINTS["outside-project"]);
  if (assetFormat(file)?.[0] !== "page") throw new Error(FILE_READ_HINTS.unsupported);
  const data = await readProjectTextFile(file, allowed);
  if (!data.ok) throw new Error(FILE_READ_HINTS[data.reason]);
  const { html, references } = prepareHtml(data.content);
  const files = new Map<string, ProjectPageResource>();
  const checked = new Set<string>();
  let remainingCss = cssParseLimit;

  async function collect(references: Iterable<Reference>, from: string) {
    for (const { url, kind } of references) {
      if (files.size >= resourceLimit || checked.size >= lookupLimit) return;
      const pathname = sameProjectPath(url, from);
      if (!pathname || files.has(pathname)) continue;
      const lookup = `${kind}:${pathname}`;
      if (checked.has(lookup)) continue;
      checked.add(lookup);
      const candidate = path.join(root, ...pathname.slice(1).split("/").map(decodeURIComponent));
      const resolved = await realpath(candidate).catch(() => undefined);
      if (!resolved || !allowed(resolved)) continue;
      const mime = (previewMime(resolved) ?? assetFormat(resolved)?.[1])?.split(";")[0];
      if (!mime || !matches(kind, mime)) continue;
      const identity = await stat(resolved).catch(() => undefined);
      if (!identity?.isFile()) continue;
      files.set(pathname, { file: resolved, mime, identity });
      if (kind !== "style" || identity.size > remainingCss) continue;
      const style = await readProjectTextFile(resolved, allowed);
      if (!style.ok) continue;
      remainingCss -= Buffer.byteLength(style.content);
      await collect(stylesheetReferences(style.content), pathname);
    }
  }

  await collect(references, entry);
  return { entry, html, files };
}
