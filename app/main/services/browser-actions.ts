import { once } from 'node:events';

export type BrowserAction = {
  action: 'snapshot' | 'click' | 'type' | 'press' | 'scroll' | 'screenshot' | 'console' | 'network';
  ref?: string;
  text?: string;
  key?: string;
  deltaY?: number;
};

type Observation = { console: string[]; network: string[]; snapshot?: string };
const observations = new WeakMap<Electron.WebContents, Observation>();
const sessions = new WeakSet<Electron.Session>();
let sequence = 0;
// before-input-event runs synchronously inside sendInputEvent. Only the host's
// own dispatch should bypass the drawer shortcut, never a later physical key.
const sendingKey = new WeakSet<Electron.WebContents>();
export function sendingBrowserKey(wc: Electron.WebContents) { return sendingKey.has(wc); }

function append(lines: string[], line: string) {
  lines.push(line);
  if (lines.length > 80) lines.shift();
}

// Electron allows only one listener per webRequest event. The dedicated browser
// session owns these slots; dispatch by originating WebContents, never by URL.
export function observeBrowser(wc: Electron.WebContents): void {
  if (observations.has(wc)) return;
  const state: Observation = { console: [], network: [] };
  observations.set(wc, state);
  wc.on('did-start-navigation', event => {
    if (!event.isMainFrame) return;
    state.snapshot = undefined;
    if (!event.isSameDocument) {
      state.console.length = 0;
      state.network.length = 0;
    }
  });
  wc.on('console-message', event => {
    // Even a seemingly ordinary log message may be document.cookie or a token.
    append(state.console, `${event.level} L${event.lineNumber}`);
  });
  const session = wc.session;
  if (sessions.has(session)) return;
  sessions.add(session);
  function record(d: Electron.OnCompletedListenerDetails | Electron.OnErrorOccurredListenerDetails) {
    const target = d.webContents && observations.get(d.webContents);
    if (!target || !/^https?:\/\//i.test(d.url)) return;
    const method = /^(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS)$/.test(d.method) ? d.method : 'OTHER';
    append(target.network, `${method} ${new URL(d.url).origin} ${d.resourceType} ${'statusCode' in d ? d.statusCode : 'failed'}`);
  }
  session.webRequest.onCompleted(record);
  session.webRequest.onErrorOccurred(record);
}

// Serialized into a private Chromium world. Keep this function self-contained;
// no page globals, selectors, expressions or URLs supplied by the caller.
function pageAction(input: BrowserAction, version: string) {
  type Entry = { element: HTMLElement; signature: string };
  const world = globalThis as typeof globalThis & { emRefs?: Map<string, Entry> };
  const stale = '目标已变化、不可用或被遮挡，请重新 snapshot';
  const visible = (el: HTMLElement) => el.isConnected && el.ownerDocument === document &&
    !el.closest('[hidden],[inert],[aria-hidden="true"]') && el.getClientRects().length > 0 &&
    el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  const clean = (s: string) => s.replace(/\s+/g, ' ').trim();
  const describe = (el: HTMLElement) => {
    const field = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
    const label = el.getAttribute('aria-label') || (field ? el.labels?.[0]?.innerText || el.placeholder : el.innerText) || el.title || '';
    return clean(`${el.getAttribute('role') || el.localName} ${field ? el.type : ''} ${label}`);
  };
  const signature = (el: HTMLElement) => JSON.stringify([describe(el), el.id, el.getAttribute('name'),
    el.closest('a')?.href, el.closest('form')?.action, el.getAttribute('formaction'), el.getAttribute('aria-checked'),
    el instanceof HTMLInputElement ? el.checked : null, el instanceof HTMLButtonElement ? el.type : null]);
  const safeTarget = (el: Element) => {
    const link = el.closest('a,area');
    const form = el instanceof HTMLButtonElement || el instanceof HTMLInputElement ? el.form : el.closest('form');
    const submit = form && Array.from(form.elements).find(field => field.matches('button:not([type]),button[type=submit],input[type=submit],input[type=image]'));
    return [link?.getAttribute('href'), link?.getAttributeNS('http://www.w3.org/1999/xlink', 'href'),
      form?.getAttribute('action'), el.getAttribute('formaction'), submit?.getAttribute('formaction')].every(url =>
      url == null || ['http:', 'https:'].includes(new URL(url, document.baseURI).protocol));
  };
  if (input.action === 'snapshot') {
    const refs = world.emRefs = new Map<string, Entry>();
    const lines: string[] = [];
    const selector = 'a[href],button,input,textarea,select,summary,[contenteditable=true],[role=button],[role=link],[role=checkbox],[role=tab],[role=menuitem],[tabindex]';
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    let size = 0;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (size >= 18000 || refs.size >= 300) { lines.push('… 已截断'); break; }
      let line = '';
      if (node instanceof HTMLElement && node.matches(selector) && visible(node)) {
        const ref = `${version}-${refs.size + 1}`;
        refs.set(ref, { element: node, signature: signature(node) });
        line = `[${ref}] ${describe(node).slice(0, 200)}${node.matches(':disabled,[aria-disabled=true]') ? ' (disabled)' : ''}`;
      } else if (node.nodeType === Node.TEXT_NODE) {
        const parent = node.parentElement;
        const text = clean(node.textContent || '');
        if (!text || !parent || parent.closest(`${selector},script,style,noscript,option`) || !visible(parent)) continue;
        const heading = parent.closest('h1,h2,h3,h4,h5,h6');
        line = (heading ? `${heading.localName} ` : '') + text.slice(0, 600);
      }
      if (line) { lines.push(line); size += line.length + 1; }
    }
    return lines.join('\n') || '页面无可读内容';
  }
  if (input.action === 'scroll') {
    window.scrollBy({ top: input.deltaY, behavior: 'instant' });
    return `scrollY=${window.scrollY}`;
  }
  if (input.action === 'press') {
    const active = document.activeElement;
    return active && !active.matches('iframe,frame,embed,object') && safeTarget(active) ? 'OK' : null;
  }
  const entry = world.emRefs?.get(input.ref!);
  if (!entry) return stale;
  const el = entry.element;
  const valid = () => visible(el) && !el.matches(':disabled,[aria-disabled=true],input[type=file]') &&
    signature(el) === entry.signature && safeTarget(el);
  if (!valid()) return stale;
  el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
  const r = el.getBoundingClientRect();
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  if (!hit || !el.contains(hit) || !valid()) return stale;
  if (input.action === 'click') {
    el.click();
    return 'OK';
  }
  if (!(el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement &&
    ['text', 'search', 'email', 'tel', 'url', 'number', 'password'].includes(el.type))) || el.readOnly) return '目标不是可编辑文本框';
  el.focus();
  if (document.activeElement !== el || !valid() || el.readOnly) return stale;
  el.value = input.text!;
  el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  if (!el.isConnected) return 'detached';
  if (el.value !== input.text) return 'changed';
  return 'OK';
}

const keys = new Set(['Enter', 'Tab', 'Escape', 'Backspace', 'Delete', 'Space', 'Up', 'Down', 'Left', 'Right', 'Home', 'End', 'PageUp', 'PageDown']);

export async function browserAction(wc: Electron.WebContents, input: BrowserAction, signal?: AbortSignal): Promise<{text: string; png?: string}> {
  signal?.throwIfAborted();
  const state = observations.get(wc);
  if (!state || wc.isDestroyed() || !/^https?:\/\//i.test(wc.getURL())) throw new Error('当前网页不可用');
  const { action, ref, text, key, deltaY = 600 } = input;
  if (action === 'console' || action === 'network') return { text: state[action].join('\n') || '暂无记录' };
  // loadURL resolves on did-finish-load, just before did-stop-loading. Allow
  // that transition for reads; never queue an input across navigation.
  if ((action === 'snapshot' || action === 'screenshot') && wc.isLoadingMainFrame()) {
    const timeout = AbortSignal.timeout(3000);
    await once(wc, 'did-stop-loading', { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    signal?.throwIfAborted();
    if (wc.isDestroyed() || !/^https?:\/\//i.test(wc.getURL())) throw new Error('当前网页不可用');
  }
  if (wc.isLoadingMainFrame()) throw new Error('网页正在加载，请稍后重试');
  if (action === 'screenshot') {
    const image = await wc.capturePage();
    signal?.throwIfAborted();
    if (image.isEmpty()) throw new Error('截图为空');
    return { text: '当前视口截图', png: image.toPNG().toString('base64') };
  }
  switch (action) {
    case 'snapshot': state.snapshot = String(++sequence); break;
    case 'type':
    case 'click':
      if (!state.snapshot || typeof ref !== 'string' || !ref.startsWith(`${state.snapshot}-`)) throw new Error('编号失效，请重新 snapshot');
      if (action === 'type' && (typeof text !== 'string' || text.length > 20000)) throw new Error('需要不超过 20000 字符的 text');
      break;
    case 'press': if (!key || !keys.has(key)) throw new Error('不支持该按键'); break;
    case 'scroll': if (!Number.isFinite(deltaY) || Math.abs(deltaY) > 10000) throw new Error('滚动距离无效'); break;
    default: throw new Error('不支持该操作');
  }
  const args = JSON.stringify({ action, ref: action === 'click' || action === 'type' ? ref : undefined,
    text: action === 'type' ? text : undefined, deltaY: action === 'scroll' ? deltaY : undefined });
  const code = `(${pageAction.toString()})(${args},${JSON.stringify(state.snapshot ?? '')})`;
  const result: unknown = await wc.executeJavaScriptInIsolatedWorld(1001, [{ code }]);
  signal?.throwIfAborted();
  if (typeof result !== 'string') throw new Error('当前页面无法执行该操作');
  if (action === 'press' && key) {
    sendingKey.add(wc);
    try {
      wc.sendInputEvent({ type: 'keyDown', keyCode: key });
      if (key === 'Enter' || key === 'Space') wc.sendInputEvent({ type: 'char', keyCode: key === 'Enter' ? '\r' : ' ' });
      wc.sendInputEvent({ type: 'keyUp', keyCode: key });
    } finally { sendingKey.delete(wc); }
    return { text: '已发送按键' };
  }
  if (action === 'type' || action === 'click') {
    if (result === 'OK') return { text: action === 'click' ? '已触发点击' : '已输入，控件当前值与请求一致' };
    if (result === 'detached') return { text: '已发送输入，页面已替换控件，未确认最终值' };
    if (result === 'changed') return { text: '已发送输入，控件当前值与请求不一致' };
    throw new Error(result);
  }
  return { text: result };
}
