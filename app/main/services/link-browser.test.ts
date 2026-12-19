import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { shell, session, type BrowserWindow } from 'electron';
import { createBrowserTools } from './browser-tools';
import { installLinkBrowser } from './link-browser';
import type { BrowserCommand, BrowserState } from '../../shared/link-browser';

vi.mock('electron', () => ({
  shell: { openExternal: vi.fn().mockResolvedValue(undefined) },
  session: { fromPartition: vi.fn(() => Object.assign(new EventEmitter(), {
    setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, clearStorageData: async () => {},
    webRequest: { onCompleted() {}, onErrorOccurred() {} },
  })) },
  WebContentsView: class FakeView {
    static next = 1;
    constructor(options: { webPreferences: { session: Electron.Session } }) {
      Object.assign(this.webContents, { session: options.webPreferences.session, getURL: () => 'http://localhost:4321/' });
    }
    setBounds = vi.fn();
    webContents = Object.assign(new EventEmitter(), {
      id: ++FakeView.next, setWindowOpenHandler: vi.fn(), isDestroyed: () => false,
      loadURL: vi.fn().mockResolvedValue(undefined), close: vi.fn(),
    });
  },
}));

it('routes only web links, scopes commands to the workspace, detaches without closing and tears down all tabs', () => {
  let system = false;
  let state!: BrowserState;
  const host = Object.assign(new EventEmitter(), {
    id: 1, ipc: new EventEmitter(), mainFrame: {}, isDestroyed: () => false, getZoomFactor: () => 1,
    send: (_name: string, value: BrowserState) => { state = value; },
  });
  const contentView = { addChildView: vi.fn(), removeChildView: vi.fn() };
  const open = installLinkBrowser({ webContents: host, contentView, isDestroyed: () => false } as unknown as BrowserWindow, () => system);
  const send = (command: BrowserCommand, senderFrame = host.mainFrame) => host.ipc.emit('link-browser:command', { senderFrame }, command);
  const first = 'https://example.org/#section';
  open(first);
  const id = state.active!;
  const bounds = { action: 'bounds', id, x: 400, y: 80, width: 600, height: 500 } as const;
  send(bounds);
  const view = contentView.addChildView.mock.calls[0][0];
  send({ action: 'collapse' });
  send(bounds);
  expect(contentView.removeChildView).toHaveBeenCalledWith(view);
  expect(contentView.addChildView).toHaveBeenCalledTimes(1);
  expect(view.webContents.close).not.toHaveBeenCalled();
  send({ action: 'expand' });
  send(bounds);
  expect(contentView.addChildView).toHaveBeenLastCalledWith(view);
  expect(view.webContents.loadURL).toHaveBeenCalledTimes(1);
  open('https://example.org/second');
  expect(state.tabs).toHaveLength(2);
  send({ action: 'external', id }, {});
  expect(shell.openExternal).not.toHaveBeenCalled();
  send({ action: 'external', id });
  expect(shell.openExternal).toHaveBeenCalledWith(first);
  const second = state.active!;
  send({ ...bounds, id: second });
  const next = contentView.addChildView.mock.calls.at(-1)![0];
  send({ action: 'close', id });
  expect(view.webContents.close).toHaveBeenCalledOnce();
  expect(state.active).toBe(second);
  system = true;
  open('file:///invalid');
  open('javascript:void(0)');
  open('https://example.org/third');
  expect(shell.openExternal).toHaveBeenCalledTimes(2);
  expect(shell.openExternal).toHaveBeenLastCalledWith('https://example.org/third');
  host.emit('destroyed');
  expect(next.webContents.close).toHaveBeenCalledOnce();
});

it('isolates agent tabs and rejects unsolicited popups, with explicit download and external failure feedback', async () => {
  vi.clearAllMocks();
  const send = vi.fn();
  const host = Object.assign(new EventEmitter(), { id: 7, ipc: new EventEmitter(), mainFrame: {}, isDestroyed: () => false, getZoomFactor: () => 1, send });
  const contentView = { addChildView: vi.fn(), removeChildView: vi.fn() };
  let project = '/workspace';
  const open = installLinkBrowser({ webContents: host, contentView, isDestroyed: () => false } as unknown as BrowserWindow,
    () => false, () => project);
  const state = (): BrowserState => send.mock.calls.filter(([name]) => name === 'link-browser:state').at(-1)![1];
  const command = (input: BrowserCommand) => host.ipc.emit('link-browser:command', { senderFrame: host.mainFrame }, input);
  const [preview, browser] = createBrowserTools(project);
  const call = (tool: typeof browser, input: object, owner = 'a') => tool.execute('id', input, undefined, undefined,
    { sessionManager: { getSessionId: () => owner } } as never);
  try {
    open('https://example.org/');
    const manual = state().active!;
    await call(preview, { url: 'http://localhost:4321/' });
    const id = state().active!;
    await expect(call(browser, { action: 'close', tabId: manual })).rejects.toThrow('tabId');
    await expect(call(browser, { action: 'close', tabId: id }, 'b')).rejects.toThrow('tabId');
    const bounds = { action: 'bounds', id, x: 1, y: 1, width: 500, height: 300 } as const;
    const selected = vi.fn();
    const pending = call(browser, { action: 'select', tabId: id }).then(selected);
    command({ ...bounds, id: manual });
    await new Promise(resolve => setImmediate(resolve));
    expect(selected).not.toHaveBeenCalled();
    command(bounds);
    await pending;
    expect(selected).toHaveBeenCalledOnce();
    command({ action: 'collapse' });
    const superseded = call(browser, { action: 'select', tabId: id });
    command({ action: 'select', id: manual });
    await expect(superseded).rejects.toThrow('切换');
    const resumed = call(browser, { action: 'select', tabId: id });
    command(bounds);
    await resumed;
    const wc = contentView.addChildView.mock.calls[0][0].webContents;
    const popup = wc.setWindowOpenHandler.mock.calls[0][0];
    const url = 'http://localhost:4321/next';
    popup({ url });
    await new Promise(resolve => setImmediate(resolve));
    expect(state().tabs).toHaveLength(2);
    wc.emit('before-mouse-event', {}, { type: 'mouseDown' });
    popup({ url }); popup({ url });
    await new Promise(resolve => setImmediate(resolve));
    expect(state().tabs).toHaveLength(3);
    expect(session.fromPartition).toHaveBeenCalledTimes(2);
    const preventDefault = vi.fn();
    wc.session.emit('will-download', { preventDefault }, { getURL: () => url }, wc);
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(state().tabs.find(tab => tab.id === id)?.download).toBe(url);
    expect(shell.openExternal).not.toHaveBeenCalled();
    vi.mocked(shell.openExternal).mockRejectedValueOnce(new Error('fixture'));
    command({ action: 'download', id });
    await new Promise(resolve => setImmediate(resolve));
    expect(send).toHaveBeenCalledWith('link-browser:external-failed');
    project = '/different';
    host.emit('did-navigate-in-page', {}, '', true);
    expect(state().tabs.map(tab => tab.id)).toEqual([manual]);
    await expect(call(browser, { action: 'tabs' })).rejects.toThrow('项目窗口');
  } finally { host.emit('destroyed'); }
});
