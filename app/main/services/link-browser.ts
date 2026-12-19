import { registerWorkspaceLinks } from "./workspace-links";
import { randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { browserAction, observeBrowser, sendingBrowserKey } from './browser-actions';
import { localBrowserUrl, registerBrowserHost } from './browser-tools';
import { session, shell, WebContentsView, type BrowserWindow } from 'electron';
import type { BrowserCommand, BrowserState, BrowserTab } from '../../shared/link-browser';

function isWebLink(url: string): boolean {
  try { return ['http:', 'https:'].includes(new URL(url).protocol); }
  catch { return false; }
}

// No persistent profile, workspace preload, or access to the workspace's session.
function browserSession(id: string) {
  const isolated = session.fromPartition(`em-links-${id}`);
  isolated.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  isolated.setPermissionCheckHandler(() => false);
  return isolated;
}

type Page = { view: WebContentsView; tab: BrowserTab; owner?: string; allowPopupUntil: number };

function canNavigate(url: string, owner?: string) {
  if (!owner) return isWebLink(url);
  try { localBrowserUrl(url); return true; } catch { return false; }
}

export function installLinkBrowser(window: BrowserWindow, useSystem: () => boolean, project: () => string | undefined = () => undefined): (url: string) => void {
  const host = window.webContents;
  const pages = new Map<number, Page>();
  const profiles = new Map<string, Electron.Session>();
  function profileFor(owner?: string) {
    const existing = profiles.get(owner ?? '');
    if (existing) return existing;
    const profile = browserSession(randomUUID());
    profile.on('will-download', (event, item, source) => {
      const url = item.getURL();
      event.preventDefault();
      const page = source && pages.get(source.id);
      if (!page) return;
      page.tab.download = isWebLink(url) ? url : page.tab.url;
      page.tab.loading = false;
      publish();
    });
    profiles.set(owner ?? '', profile);
    return profile;
  }
  let active: number | null = null;
  let expanded = false;
  let attached: WebContentsView | undefined;
  const mount = new EventEmitter();

  // The renderer measures the drawer asynchronously. A selection alone does
  // not mean the native view is attached yet. Never wait through a switch.
  async function waitForView(page: Page, signal?: AbortSignal) {
    if (attached !== page.view && active === page.tab.id && expanded && !page.tab.error) {
      const timeout = AbortSignal.timeout(3000);
      await once(mount, 'changed', { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    }
    signal?.throwIfAborted();
    if (page.tab.error) throw new Error(page.tab.error);
    if (attached !== page.view) throw new Error('页面已收起或切换，请用 select 展开后操作');
  }

  function publish() {
    if (host.isDestroyed()) return;
    if (active !== null && pages.get(active)?.tab.error) detach();
    const state: BrowserState = { active, expanded, tabs: Array.from(pages.values(), page => page.tab) };
    host.send('link-browser:state', state);
  }

  function detach() {
    if (attached && !window.isDestroyed()) window.contentView.removeChildView(attached);
    attached = undefined;
    mount.emit('changed');
  }

  function select(id: number | null, show: boolean) {
    if (active !== id || !show) {
      const previous = active === null ? undefined : pages.get(active);
      if (previous) previous.allowPopupUntil = 0;
      detach();
    }
    active = id;
    expanded = show;
    publish();
  }

  function remove(id: number) {
    const page = pages.get(id);
    if (!page) return;
    const ids = [...pages.keys()];
    const index = ids.indexOf(id);
    pages.delete(id);
    if (page.owner && ![...pages.values()].some(other => other.owner === page.owner)) {
      const old = profiles.get(page.owner);
      profiles.delete(page.owner);
      old?.removeAllListeners('will-download');
      void old?.clearStorageData().catch(() => {});
    }
    if (active === id) select(ids[index + 1] ?? ids[index - 1] ?? null, expanded && pages.size > 0);
    else publish();
    if (!page.view.webContents.isDestroyed()) page.view.webContents.close({ waitForBeforeUnload: false });
  }

  function open(url: string, owner?: string) {
    if (!canNavigate(url, owner)) return;
    const profile = profileFor(owner);
    const view = new WebContentsView({ webPreferences: {
      session: profile, sandbox: true, contextIsolation: true, nodeIntegration: false,
      webSecurity: true, navigateOnDragDrop: false, disableDialogs: true,
    } });
    const wc = view.webContents;
    const id = wc.id;
    const tab: BrowserTab = { id, url, title: '', loading: true, back: false, forward: false };
    if (owner) { tab.agent = true; observeBrowser(wc); }
    const page: Page = { view, tab, owner, allowPopupUntil: 0 };
    pages.set(id, page);
    select(id, true);
    const refresh = () => {
      if (!pages.has(id) || wc.isDestroyed()) return;
      const current = wc.getURL();
      if (isWebLink(current)) tab.url = current;
      tab.title = wc.getTitle();
      tab.loading = wc.isLoadingMainFrame();
      tab.back = wc.navigationHistory.canGoBack();
      tab.forward = wc.navigationHistory.canGoForward();
      publish();
    };
    // Electron has no userGesture flag on HandlerDetails. Consume one short-lived
    // native activation, never a DOM event supplied by the page or a previous document.
    wc.on('before-mouse-event', (_event, mouse) => {
      if (mouse.type === 'mouseDown') page.allowPopupUntil = Date.now() + 800;
    });
    wc.setWindowOpenHandler(details => {
      if (page.allowPopupUntil >= Date.now() && active === id && expanded && !details.postBody && canNavigate(details.url, owner)) {
        page.allowPopupUntil = 0;
        setImmediate(() => { if (pages.has(id) && active === id && expanded) open(details.url, owner); });
      }
      return { action: 'deny' };
    });
    wc.on('will-navigate', event => { if (!canNavigate(event.url, owner)) event.preventDefault(); });
    wc.on('will-redirect', event => { if (event.isMainFrame && !canNavigate(event.url, owner)) event.preventDefault(); });
    wc.on('did-start-navigation', event => {
      if (event.isMainFrame) { page.allowPopupUntil = 0; tab.download = undefined; tab.error = undefined; refresh(); }
    });
    wc.on('did-navigate', refresh);
    wc.on('did-navigate-in-page', refresh);
    wc.on('page-title-updated', refresh);
    wc.on('did-stop-loading', refresh);
    wc.on('did-fail-load', (_event, code, description, failedUrl, main) => {
      if (!main || code === -3 || !pages.has(id)) return;
      tab.error = description || String(code);
      if (isWebLink(failedUrl)) tab.url = failedUrl;
      tab.loading = false;
      publish();
    });
    wc.on('render-process-gone', (_event, details) => {
      tab.error = details.reason;
      tab.loading = false;
      publish();
    });
    wc.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && input.key === 'Enter') page.allowPopupUntil = Date.now() + 800;
      if (input.type === 'keyDown' && input.key === 'Escape' && active === id && !sendingBrowserKey(wc)) {
        event.preventDefault();
        select(id, false);
        host.focus();
      }
    });
    wc.once('destroyed', () => remove(id));
    const loaded = wc.loadURL(url);
    void loaded.catch(() => { /* did-fail-load reports main-frame failures. */ });
    return { page, loaded };
  }

  function external(url: string) {
    void shell.openExternal(url).catch(() => {
      if (!host.isDestroyed()) host.send('link-browser:external-failed');
    });
  }

  // Scope commands to this workspace's top frame, never to web pages or previews.
  host.ipc.on('link-browser:command', (event, command: BrowserCommand) => {
    if (event.senderFrame !== host.mainFrame || !command) return;
    if (command.action === 'sync') return publish();
    if (command.action === 'open' && typeof command.url === 'string') return open(command.url);
    if (command.action === 'collapse' || command.action === 'expand') return select(active, command.action === 'expand');
    if (typeof command !== 'object' || !('id' in command)) return;
    const page = pages.get(command.id);
    if (!page) return;
    const { view, tab } = page;
    const wc = view.webContents;
    switch (command.action) {
      case 'bounds': {
        if (active !== tab.id || !expanded || tab.error) return;
        const { x, y, width, height } = command;
        if (![x,y,width,height].every(Number.isFinite) || width <= 0 || height <= 0) return;
        const dip = (value: number) => Math.round(value * host.getZoomFactor());
        view.setBounds({ x: dip(x), y: dip(y), width: dip(x + width) - dip(x), height: dip(y + height) - dip(y) });
        if (!attached) { window.contentView.addChildView(view); attached = view; mount.emit('changed'); }
        break;
      }
      case 'select': select(tab.id, true); break;
      case 'download': if (tab.download && isWebLink(tab.download)) external(tab.download); break;
      case 'dismissDownload': tab.download = undefined; publish(); break;
      case 'external': if (isWebLink(tab.url)) external(tab.url); break;
      case 'close': remove(tab.id); break;
      case 'back': if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack(); break;
      case 'forward': if (wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward(); break;
      case 'stop': wc.stop(); break;
      case 'reload':
        if (tab.error) {
          tab.error = undefined;
          publish();
          void wc.loadURL(tab.url).catch(() => { /* did-fail-load */ });
        } else wc.reload();
        break;
    }
  });

  const unregister = registerBrowserHost({ project, async run(owner, request, tabId, signal) {
    signal?.throwIfAborted();
    const scope = project();
    if (!scope || !owner) throw new Error('项目窗口已变化');
    const own = [...pages.values()].filter(item => item.owner === owner);
    if (request.action === 'tabs') return { text: JSON.stringify(own.map(({ tab }) => ({
      tabId: tab.id, title: tab.title, visible: expanded && active === tab.id, loading: tab.loading, error: tab.error,
    }))) };
    if (request.action === 'open') {
      const result = open(localBrowserUrl(request.url), owner);
      if (!result) throw new Error('无法打开项目页面');
      const { tab } = result.page;
      const cancel = () => remove(tab.id);
      signal?.addEventListener('abort', cancel, { once: true });
      const timeout = setTimeout(() => { if (pages.has(tab.id)) result.page.view.webContents.stop(); }, 20000);
      try {
        const loaded = await result.loaded.then(() => true, () => false);
        signal?.throwIfAborted();
        if (project() !== scope || !pages.has(tab.id)) throw new Error('项目或标签页已关闭');
        const wc = result.page.view.webContents;
        const message = !loaded || tab.error || tab.download || !canNavigate(wc.getURL(), owner) ? '未确认加载成功' : '已加载';
        return { text: `内置标签 ${tab.id}：${message}${tab.error ? ' · ' + tab.error : ''}`, tabId: tab.id };
      } finally {
        clearTimeout(timeout);
        signal?.removeEventListener('abort', cancel);
      }
    }
    const page = tabId === undefined && own.length === 1 ? own[0] : own.find(item => item.tab.id === tabId);
    if (!page) throw new Error('请用 tabs 查看当前会话标签并指定 tabId');
    const { tab, view } = page;
    const wc = view.webContents;
    switch (request.action) {
      case 'select':
        select(tab.id, true);
        await waitForView(page, signal);
        return { text: '已切换标签', tabId: tab.id };
      case 'close': remove(tab.id); return { text: '已关闭标签', tabId: tab.id };
      case 'back': case 'forward': {
        const h = wc.navigationHistory;
        if (request.action === 'back' && h.canGoBack()) h.goBack();
        else if (request.action === 'forward' && h.canGoForward()) h.goForward();
        else throw new Error('没有可前往的历史页面');
        return { text: '已请求导航', tabId: tab.id };
      }
      case 'reload': wc.reload(); return { text: '已请求刷新', tabId: tab.id };
    }
    if (tab.error || !canNavigate(wc.getURL(), owner)) throw new Error(tab.error || '项目页面不可用');
    if (request.action !== 'network' && request.action !== 'console' && attached !== view) await waitForView(page, signal);
    if (request.action === 'click') page.allowPopupUntil = Date.now() + 800;
    const result = await browserAction(wc, request, signal).catch(error => {
      page.allowPopupUntil = 0;
      throw error;
    });
    if (scope !== project() || !pages.has(tab.id)) throw new Error('项目或标签页已关闭');
    return { ...result, tabId: tab.id };
  } });
  let lastProject = project();
  host.on('did-navigate', () => { lastProject = project(); });
  host.on('did-navigate-in-page', (_event, _url, main) => {
    if (!main || lastProject === project()) return;
    lastProject = project();
    for (const { tab, owner } of pages.values()) if (owner) remove(tab.id);
  });
  function reset() {
    detach();
    const previous = [...pages.values()];
    pages.clear();
    active = null;
    expanded = false;
    for (const { view } of previous) if (!view.webContents.isDestroyed()) view.webContents.close();
    for (const [key, profile] of profiles) {
      if (!key) continue;
      profile.removeAllListeners('will-download');
      void profile.clearStorageData().catch(() => {});
      profiles.delete(key);
    }
  }
  host.on('did-start-navigation', event => { if (event.isMainFrame && !event.isSameDocument) reset(); });
  host.on('render-process-gone', reset);
  host.once('destroyed', () => {
    unregister();
    reset();
    for (const profile of profiles.values()) profile.removeAllListeners('will-download');
    profiles.clear();
  });
  function route(url: string, internal = false) {
    if (isWebLink(url)) {
      if (!internal && useSystem()) external(url);
      else return open(url)?.page.view.webContents;
    } else if (!internal && /^mailto:/i.test(url)) external(url);
  }
  registerWorkspaceLinks(host, route);
  return route;
}
