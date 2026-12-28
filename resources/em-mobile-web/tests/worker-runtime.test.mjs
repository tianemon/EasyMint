// Exercise the actual dist and Content-Security-Policy with a module Worker.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { browserOnly, browserPage } from './browser-fixture.mjs';

const dist = fileURLToPath(new URL('../dist', import.meta.url));
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml' };

/** 起一个只托管 dist 的静态服务，并下发与 mobile-web-service.ts 同款 CSP。 */
function startStaticServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const pathname = (req.url || '/').split('?')[0];
      const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\//, '');
      const file = path.resolve(dist, rel);
      if (!file.startsWith(dist + path.sep) || !existsSync(file) || !statSync(file).isFile()) { res.writeHead(404).end(); return; }
      const csp = [
        "default-src 'self'", "script-src 'self'", "style-src 'self'",
        "img-src 'self' data: blob:", "connect-src 'self' ws://127.0.0.1:" + server.address().port,
        "frame-ancestors 'none'", "base-uri 'none'", "form-action 'none'",
      ].join('; ') + ';';
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream',
        'Content-Security-Policy': csp,
      }).end(readFileSync(file));
    });
    server.on('upgrade', (_request, socket) => socket.destroy());
    server.once("error", reject).listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

test('loads a real module Worker under the production CSP', { skip: browserOnly, timeout: 30000 }, async (t) => {
  assert.ok(existsSync(path.join(dist, 'index.html')), 'Build the mobile Web assets first');
  const { server, port } = await startStaticServer();
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const page = await browserPage(t);
  await page.addInitScript(() => {
    window.__workerLog = [];
    const Original = window.Worker;
    window.Worker = class extends Original {
      constructor(url, opts) {
        super(url, opts);
        window.__workerLog.push({ url: String(url), type: opts?.type });
      }
    };
  });
  await page.goto('http://127.0.0.1:' + port);
  const cred = {
    version: 1, pcId: 'pc-test', pcName: 'test-host', addresses: ['127.0.0.1'], port,
    deviceId: 'web-test', deviceName: 'Web', sharedSecret: Buffer.alloc(32, 7).toString('base64'),
  };
  const book = JSON.stringify({ version: 1, devices: [cred], activePcId: 'pc-test' });
  await page.evaluate((value) => new Promise((resolve, reject) => {
    const req = indexedDB.open('easymint-web-v1', 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains('kv')) req.result.createObjectStore('kv');
    };
    req.onsuccess = () => {
      const tx = req.result.transaction('kv', 'readwrite');
      tx.objectStore('kv').put(value, 'easymint.pc-devices.v1');
      tx.oncomplete = () => { req.result.close(); resolve(); };
      tx.onabort = () => reject(tx.error);
    };
    req.onerror = () => reject(req.error);
  }), book);

  const [worker, response] = await Promise.all([
    page.waitForEvent('worker', { predicate: w => /worker-[\w-]+\.js/.test(w.url()), timeout: 15_000 }),
    page.waitForResponse(r => /worker-[\w-]+\.js/.test(r.url()), { timeout: 15_000 }),
    page.reload(),
  ]);
  assert.equal(response.ok(), true);
  assert.equal(worker.url(), response.url());
  assert.equal(await worker.evaluate(() => self.location.href), worker.url());
  const log = await page.evaluate(() => window.__workerLog);
  assert.ok(log.some(entry => entry.type === 'module' && entry.url === worker.url()));
});
