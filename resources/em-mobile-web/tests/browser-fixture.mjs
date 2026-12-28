import { after } from 'node:test';

export const browserOnly = process.env.EM_BROWSER_TEST === '1' ? false : 'Run npm run test:browser for a headless page';
let browser;

// The browser suite imports the cases in one process. newPage isolates cookies,
// IndexedDB, downloads and workers in a separate context for each test.
export async function browserPage(t, options) {
  const { launchHeadless } = await import('../../../demo/headless.mjs');
  browser ??= await launchHeadless();
  const page = await browser.newPage(options);
  t.after(() => page.close());
  return page;
}

after(async () => { await browser?.close(); });

export async function fixturePage(t, { html, script, css }, options = {}) {
  const page = await browserPage(t, { viewport: { width: 375, height: 640 }, ...options });
  const files = new Map([
    ['/', ['text/html; charset=utf-8', html]],
    ['/app.js', ['text/javascript', script]],
    ['/style.css', ['text/css', css]],
  ]);
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    const file = files.get(url.pathname);
    if (url.origin !== 'http://desktop.test' || file?.[1] == null) return route.abort();
    return route.fulfill({
      contentType: file[0],
      body: typeof file[1] === 'string' ? file[1] : Buffer.from(file[1]),
      headers: { 'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:" },
    });
  });
  return page;
}
