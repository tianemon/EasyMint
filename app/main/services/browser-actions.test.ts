// @vitest-environment happy-dom
import { EventEmitter } from 'node:events';
import { beforeEach, expect, it, vi } from 'vitest';
import { browserAction, observeBrowser, sendingBrowserKey } from './browser-actions';

function profile() {
  return { webRequest: { onCompleted: vi.fn(), onErrorOccurred: vi.fn() } };
}
function page(session = profile()) {
  const events = new EventEmitter();
  const native = Object.assign(events, {
    session, isDestroyed: () => false, isLoadingMainFrame: (): boolean => false, getURL: () => 'https://example.org/',
    sendInputEvent: vi.fn(), capturePage: async () => ({ isEmpty: () => false, toPNG: () => Buffer.from('png') }),
    executeJavaScriptInIsolatedWorld: vi.fn(async (world: number, scripts: Electron.WebSource[]) => {
      expect(world).toBeGreaterThan(999);
      // Run the actual serialized script, not the TypeScript function in module scope.
      return (0, eval)(scripts[0]!.code);
    }),
  });
  const wc = native as unknown as Electron.WebContents;
  observeBrowser(wc);
  return { wc, native };
}
async function firstRef(wc: Electron.WebContents) {
  const { text } = await browserAction(wc, { action: 'snapshot' });
  return text.match(/\[([\d-]+)\]/)![1]!;
}

beforeEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '<h1>Welcome</h1><button>Save</button>';
  vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([new DOMRect(0, 0, 100, 40)] as unknown as DOMRectList);
  vi.spyOn(Element.prototype, 'checkVisibility').mockReturnValue(true);
  vi.spyOn(document, 'elementFromPoint').mockImplementation(() => document.querySelector('button,input,a'));
});

it('binds refs to nodes, rejects stale snapshots, relabels, overlays and replacement nodes', async () => {
  const { wc, native } = page();
  const button = document.querySelector('button')!;
  const clicked = vi.fn();
  document.body.onclick = clicked;
  const old = await firstRef(wc);
  const ref = await firstRef(wc);
  const click = () => browserAction(wc, { action: 'click', ref });
  await expect(browserAction(wc, { action: 'click', ref: old })).rejects.toThrow(/snapshot/);
  expect((await click()).text).toBe('已触发点击');
  vi.mocked(document.elementFromPoint).mockReturnValueOnce(document.body);
  await expect(click()).rejects.toThrow(/snapshot/);
  button.innerText = 'Delete';
  await expect(click()).rejects.toThrow(/snapshot/);
  button.innerText = 'Save';
  button.replaceWith(button.cloneNode(true));
  await expect(click()).rejects.toThrow(/snapshot/);
  expect(clicked).toHaveBeenCalledTimes(1);
  native.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true });
  await expect(click()).rejects.toThrow(/失效/);
});

it('treats input as literal data and omits password values', async () => {
  document.body.innerHTML = '<h1>Login</h1><input aria-label="Password" type="password" value="secret">';
  const { wc } = page();
  const field = document.querySelector('input')!;
  const changed = vi.fn();
  field.addEventListener('input', changed);
  const text = `\");document.body.remove();//\nsecret`;
  const ref = await firstRef(wc);
  const receipt = await browserAction(wc, { action: 'type', ref, text });
  expect(receipt.text).toContain('不一致');
  expect(receipt.text).not.toContain('secret');
  expect(field.value).toBe(text.replace('\n', ''));
  expect(changed).toHaveBeenCalledOnce();
  const result = await browserAction(wc, { action: 'snapshot' });
  expect(result.text).toContain('h1 Login');
  expect(result.text).toContain('Password');
  expect(result.text).not.toContain('secret');
});

it('rejects executable links, arbitrary actions, shortcuts and pre-aborted input', async () => {
  document.body.innerHTML = '<a href="javascript:void(0)">Link</a>';
  const { wc, native } = page();
  const ref = await firstRef(wc);
  await expect(browserAction(wc, { action: 'click', ref })).rejects.toThrow();
  await expect(browserAction(wc, { action: 'eval' as never })).rejects.toThrow();
  await expect(browserAction(wc, { action: 'press', key: 'Cmd+V' })).rejects.toThrow();
  await expect(browserAction(wc, { action: 'press', key: 'Tab' }, AbortSignal.abort())).rejects.toThrow();
  expect(native.sendInputEvent).not.toHaveBeenCalled();
});

it('routes bounded metadata to the originating page and clears on document navigation', async () => {
  const session = profile();
  const { wc, native } = page(session);
  const other = page(session);
  observeBrowser(wc);
  expect(session.webRequest.onCompleted).toHaveBeenCalledOnce();
  const request = { webContents: wc, url: 'https://secret@example.org/secret?q=secret', method: 'POST', resourceType: 'xhr', responseHeaders: { cookie: 'secret' } };
  session.webRequest.onCompleted.mock.calls[0]![0]({ ...request, statusCode: 201 });
  session.webRequest.onErrorOccurred.mock.calls[0]![0](request);
  expect((await browserAction(wc, { action: 'network' })).text).toBe('POST https://example.org xhr 201\nPOST https://example.org xhr failed');
  expect((await browserAction(other.wc, { action: 'network' })).text).toBe('暂无记录');
  for (let i = 0; i < 90; i++) native.emit('console-message', { level: 'error', lineNumber: i, message: 'secret' });
  const lines = (await browserAction(wc, { action: 'console' })).text.split('\n');
  expect(lines).toHaveLength(80);
  expect(lines[0]).toBe('error L10');
  native.emit('did-start-navigation', { isMainFrame: true });
  expect((await browserAction(wc, { action: 'network' })).text).toBe('暂无记录');
});

it('waits for did-stop-loading for reads only, removing listeners on cancellation', async () => {
  const { wc, native } = page();
  native.isLoadingMainFrame = () => true;
  const controller = new AbortController();
  const waiting = browserAction(wc, { action: 'snapshot' }, controller.signal);
  controller.abort();
  await expect(waiting).rejects.toThrow();
  expect(native.listenerCount('did-stop-loading')).toBe(0);
  await expect(browserAction(wc, { action: 'press', key: 'Tab' })).rejects.toThrow(/加载/);
  const ready = firstRef(wc);
  native.isLoadingMainFrame = () => false;
  native.emit('did-stop-loading');
  expect(await ready).toMatch(/^\d+-1$/);
});

it('uses native key events and PNG capture; limits scrolling', async () => {
  const { wc, native } = page();
  await browserAction(wc, { action: 'press', key: 'Tab' });
  expect(native.sendInputEvent.mock.calls.map(([e]) => e.type)).toEqual(['keyDown', 'keyUp']);
  expect((await browserAction(wc, { action: 'screenshot' })).png).toBe('cG5n');
  await expect(browserAction(wc, { action: 'scroll', deltaY: Infinity })).rejects.toThrow();
  await browserAction(wc, { action: 'scroll', deltaY: 100 });
});

it('reports the value accepted by the control without dictating what the agent should enter', async () => {
  document.body.innerHTML = '<input type="number">';
  const { wc } = page();
  const ref = await firstRef(wc);
  const type = (text: string) => browserAction(wc, { action: 'type', ref, text });
  expect((await type('bad')).text).toContain('不一致');
  expect((await type('42')).text).toContain('与请求一致');
  document.querySelector('input')!.addEventListener('input', () => document.body.replaceChildren());
  expect((await type('23')).text).toContain('未确认');
});

it('scopes key dispatch to one webContents and clears the marker even on failure', async () => {
  const { wc, native } = page();
  const other = page().wc;
  native.sendInputEvent.mockImplementation(() => {
    expect(sendingBrowserKey(wc)).toBe(true);
    expect(sendingBrowserKey(other)).toBe(false);
  });
  const press = () => browserAction(wc, { action: 'press', key: 'Escape' });
  expect((await press()).text).toBe('已发送按键');
  expect(sendingBrowserKey(wc)).toBe(false);
  native.sendInputEvent.mockImplementationOnce(() => { throw new Error('dispatch failed'); });
  await expect(press()).rejects.toThrow('dispatch failed');
  expect(sendingBrowserKey(wc)).toBe(false);
});
