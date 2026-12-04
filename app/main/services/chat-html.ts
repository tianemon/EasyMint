import { readFile, stat } from "node:fs/promises";
import { MAX_PAGE_STATE_BYTES, type PageState } from "../../shared/page-state";
import { INLINE_PAGE_CHANNEL, MAX_INLINE_HTML_BYTES } from "../../shared/chat-assets";
import { parse, parseFragment, serialize, type DefaultTreeAdapterMap } from "parse5";

function external(value: string): boolean {
  return !!value.trim() && !/^(?:data:|blob:|#)/i.test(value.trim());
}

/** Read candidate URLs before descriptors. A comma inside a data URL is part of the URL. */
export function imageSetUrls(value: string): string[] {
  const urls: string[] = [];
  const space = /[\t\n\f\r ]/;
  let position = 0;
  while (position < value.length) {
    while (value[position] === "," || space.test(value[position] ?? "")) position++;
    const start = position;
    while (position < value.length && !space.test(value[position]!)) position++;
    const url = value.slice(start, position);
    if (url) urls.push(url.replace(/,+$/, ""));
    if (url.endsWith(",")) continue;
    let parentheses = 0;
    while (position < value.length) {
      const char = value[position++];
      if (char === "," && parentheses === 0) break;
      if (char === "(") parentheses++;
      if (char === ")" && parentheses > 0) parentheses--;
    }
  }
  return urls;
}

const linkedImageSet = (value: string) => imageSetUrls(value).some(external);
/** Validate static dependencies at publication. The preview's own CSP also applies to script-created requests. */
export async function htmlDelivery(file: string, inline: boolean): Promise<{ currentFile?: boolean }> {
  if ((await stat(file)).size > MAX_INLINE_HTML_BYTES) {
    if (inline) throw new Error("Inline HTML exceeds the 16 MiB preview limit");
    return { currentFile: true };
  }
  const source = new TextDecoder("utf-8", { fatal: true }).decode(await readFile(file));
  return htmlDeliverySource(source, inline);
}

export function htmlDeliverySource(source: string, inline: boolean): { currentFile?: boolean } {
  if (!source.trim()) throw new Error("The HTML file is empty");
  const tree = parse(source);
  function needsResource(node: DefaultTreeAdapterMap["node"]): boolean {
    if ("tagName" in node) {
      const attr = (name: string) => node.attrs.find((a) => a.name === name)?.value ?? "";
      const css =
        node.tagName === "style"
          ? node.childNodes.map((c) => ("value" in c ? c.value : "")).join("")
          : attr("style");
      if (/@import\s|url\(\s*['"]?(?!data:|blob:|#)[\w./]/i.test(css)) return true;
      if (
        ["script", "img", "source", "video", "audio", "iframe", "embed"].includes(node.tagName) &&
        external(attr("src"))
      )
        return true;
      if (["img", "source"].includes(node.tagName) && linkedImageSet(attr("srcset"))) return true;
      if (node.tagName === "link" && linkedImageSet(attr("imagesrcset"))) return true;
      if (node.tagName === "video" && external(attr("poster"))) return true;
      if (["image", "use"].includes(node.tagName) && external(attr("href"))) return true;
      if (node.tagName === "input" && attr("type").toLowerCase() === "image" && external(attr("src")))
        return true;
      if (
        node.tagName === "link" &&
        /stylesheet|preload|modulepreload/i.test(attr("rel")) &&
        external(attr("href"))
      )
        return true;
      if (node.tagName === "object" && external(attr("data"))) return true;
    }
    return "childNodes" in node && node.childNodes.some(needsResource);
  }
  const linked = needsResource(tree);
  if (inline && linked)
    throw new Error(
      "This page needs other files. Inline its resources or publish a file card without inline display.",
    );
  return linked ? { currentFile: true } : {};
}

/** Install before the author's first script, including on a cold reopen. Escape
 * HTML's script terminators even when JSON came from the same page yesterday. */
function widgetBootstrap(state: PageState | null) {
  const initial = JSON.stringify(state)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
  return `<script>(()=>{
    const channel=${JSON.stringify(INLINE_PAGE_CHANNEL)};
    let current=${initial}, confirmed=current, serial=0, lastConfirmed=0;
    let gesture=0, selecting=false;
    const recordChoice=e=>{
      if(!e.isTrusted || (e.type==='keydown'&&(e.ctrlKey||e.metaKey||e.altKey||e.key==='Tab'||e.key==='Escape'))) return;
      const token=++gesture;
      selecting=true;
      setTimeout(()=>{if(gesture===token) selecting=false},0);
    };
    for(const type of ['click','input','change','submit','keydown']) addEventListener(type,recordChoice,true);
    const pending=new Map();
    const notify=()=>dispatchEvent(new CustomEvent('openai:set_globals',{detail:{globals:{widgetState:current}}}));
    window.openai={
      get widgetState(){return structuredClone(current)},
      async setWidgetState(value){
        if(!value || typeof value!=='object' || Array.isArray(value)) throw new Error('Invalid widget state');
        const raw=JSON.stringify({modelContent:value.modelContent??null,privateContent:value.privateContent??null});
        if(new TextEncoder().encode(raw).length>${MAX_PAGE_STATE_BYTES}) throw new Error('Widget state exceeds 16 KiB');
        if(pending.size>=64) throw new Error('Too many outstanding widget updates');
        const id=++serial;
        const next=JSON.parse(raw);
        const userSelection=selecting && Object.hasOwn(value,'modelContent') &&
          JSON.stringify(next.modelContent)!==JSON.stringify(current?.modelContent??null);
        current=next;
        return new Promise((resolve,reject)=>{
          pending.set(id,{resolve,reject,state:current});
          parent.postMessage({channel,type:'state',id,raw,userSelection},'*');
        });
      }
    };
    addEventListener('message',e=>{
      const msg=e.data;
      if(e.source!==parent || msg?.channel!==channel || msg.type!=='state-result') return;
      const write=pending.get(msg.id);
      if(!write) return;
      pending.delete(msg.id);
      if(msg.ok){
        if(msg.id>lastConfirmed){lastConfirmed=msg.id;confirmed=write.state}
        write.resolve();
      } else {
        if(msg.id===serial){current=confirmed;notify()}
        write.reject(new Error('Widget state could not be saved'));
      }
    });
    addEventListener('DOMContentLoaded',notify,{once:true});
  })();</script>`;
}

/** The opaque frame reports layout, focus and explicitly supplied JSON. It has no preload, file
 * API or clipboard bridge. The original HTML and its saved version stay intact. */
export function inlineHtml(source: string, state?: PageState | null): string {
  const tree = parse(source);
  const html = tree.childNodes.find(
    (n): n is DefaultTreeAdapterMap["element"] => "tagName" in n && n.tagName === "html",
  );
  const child = (tag: string) =>
    html?.childNodes.find(
      (n): n is DefaultTreeAdapterMap["element"] => "tagName" in n && n.tagName === tag,
    );
  const head = child("head"),
    body = child("body");
  if (!head || !body) return source;
  const schemeMeta = head.childNodes.find(
    (n) =>
      "tagName" in n &&
      n.tagName === "meta" &&
      n.attrs.some((a) => a.name === "name" && a.value.toLowerCase() === "color-scheme"),
  );
  const declared =
    schemeMeta && "attrs" in schemeMeta
      ? (schemeMeta.attrs
          .find((a) => a.name === "content")
          ?.value.toLowerCase()
          .split(/\s+/) ?? [])
      : [];
  if (!schemeMeta || (declared.includes("light") && declared.includes("dark"))) {
    // Lower specificity and earlier source order preserve styles chosen by the page author.
    const fallback = "<style>:where(html){color-scheme:var(--em-inline-appearance,light dark)}</style>";
    head.childNodes.unshift(...parseFragment(fallback).childNodes);
  }
  if (!schemeMeta)
    head.childNodes.unshift(
      ...parseFragment('<meta name="color-scheme" content="light dark">').childNodes,
    );
  if (state !== undefined) head.childNodes.unshift(...parseFragment(widgetBootstrap(state)).childNodes);
  const helper = [
    "(()=>{const channel=" + JSON.stringify(INLINE_PAGE_CHANNEL) + ";let height=-1;",
    "const send=(type,extra)=>parent.postMessage({channel,type,...extra},'*');",
    "const measure=()=>{const b=document.body;if(!b)return;const s=getComputedStyle(b);",
    "const h=Math.ceil(Math.max(b.offsetHeight,b.scrollHeight)+(parseFloat(s.marginTop)||0)+(parseFloat(s.marginBottom)||0));",
    "if(h>0&&h!==height){height=h;send('size',{height:h});}};",
    "let lastOver=-Infinity;const over=()=>{lastOver=performance.now();send('enter',{});};",
    "addEventListener('pointerover',e=>{if(e.isTrusted)over();},true);",
    "addEventListener('pointermove',e=>{if(e.isTrusted&&performance.now()-lastOver>120)over();},true);",
    "document.documentElement.addEventListener('pointerleave',()=>{lastOver=-Infinity;send('leave',{});});",
    "for(const type of ['pointerdown','keydown']) addEventListener(type,e=>{if(e.isTrusted)send('inspect',{})},true);",
    "addEventListener('message',e=>{if(e.source!==parent||e.data?.channel!==channel||e.data.type!=='measure')return;",
    "if(e.data.scheme==='light'||e.data.scheme==='dark')document.documentElement.style.setProperty('--em-inline-appearance',e.data.scheme);",
    "height=-1;measure();});",
    "new ResizeObserver(measure).observe(document.body);addEventListener('load',measure);measure();})();",
  ].join("");
  body.childNodes.push(...parseFragment("<script>" + helper + "</script>").childNodes);
  const result = serialize(tree);
  return tree.childNodes.some((n) => n.nodeName === "#documentType")
    ? result
    : "<!doctype html>" + result;
}
