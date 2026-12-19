import type { WebContents } from 'electron';

// UI tabs belong to the initiating window, never to an agent's automation session.
const routes = new WeakMap<WebContents, (url: string, internal: boolean) => WebContents | undefined>();
export function registerWorkspaceLinks(host: WebContents, route: (url: string, internal: boolean) => WebContents | undefined) {
  routes.set(host, route);
  host.once('destroyed', () => routes.delete(host));
}
export function openWorkspaceLink(host: WebContents, url: string, internal = false) {
  const route = routes.get(host);
  if (!route || host.isDestroyed()) throw new Error('内置浏览器所在窗口已关闭');
  return route(url, internal);
}
