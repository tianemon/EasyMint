// EM_BROWSER_TEST=1 node --test tests/message-actions.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { browserOnly, fixturePage } from './browser-fixture.mjs';

const prompt = '用户原文\n正常换行\n' + '中文保留每一行\n'.repeat(24);
const answer = '助手原文 $x^2$\n\n```js\nconsole.log("copy");\n```';
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ioAAAAASUVORK5CYII=';
const doc = Buffer.from('附件正文\n');

test('project chat copies complete source even on an insecure HTTP origin; previews only attached bytes', { skip: browserOnly }, async (t) => {
  const { build } = await import('esbuild');
  const root = fileURLToPath(new URL('..', import.meta.url));
  const { outputFiles } = await build({
    stdin: { resolveDir: root, loader: 'tsx', contents: `
      import {createRoot} from 'react-dom/client';
      import {MessageList} from './src/ui/components/MessageList';
      window.copies = [];
      document.addEventListener('copy', (event) => {
        event.preventDefault();
        const target = document.activeElement;
        window.copies.push(target.value.slice(target.selectionStart, target.selectionEnd));
      });
      createRoot(document.querySelector('main')).render(<MessageList running={false} messages={[
        {id:'answer',role:'assistant',blocks:[{kind:'text',text:${JSON.stringify(answer)}}]},
        {id:'prompt',role:'user',text:${JSON.stringify(prompt)},createdAt:1700000000000,attachments:[
          {id:'image',kind:'image',name:'pixel.png',mimeType:'image/png',data:${JSON.stringify(png)}},
          {id:'document',kind:'doc',name:'notes.txt',data:${JSON.stringify(doc.toString('base64'))}},
          {id:'record',kind:'doc',name:'/fixture/private/history.txt'},
        ]},
      ]} />);
    ` }, bundle: true, write: false, jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' },
  });
  const css = ['tokens', 'app'].map((name) => readFileSync(`${root}/src/styles/${name}.css`)).join('\n') + '\nmain { height: 100% }';
  const html = '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/style.css"><main></main><script src="/app.js"></script>';
  // A non-loopback HTTP origin triggers the insecure clipboard path without exposing a LAN server.
  const page = await fixturePage(t, { html, css, script: outputFiles[0].contents }, { acceptDownloads: true });
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.goto('http://desktop.test/');
  assert.equal(await page.evaluate(() => window.isSecureContext), false);
  await page.getByRole('button', { name: '复制消息' }).click();
  assert.deepEqual(await page.evaluate(() => window.copies), [prompt]);
  await page.getByRole('button', { name: '复制回复' }).click();
  await page.getByRole('button', { name: '复制代码' }).click();
  assert.deepEqual(await page.evaluate(() => window.copies), [prompt, answer, 'console.log("copy");']);
  assert.equal(await page.locator('time').getAttribute('datetime'), new Date(1700000000000).toISOString());

  // No action or host path is shown if the server only sent attachment metadata.
  const card = page.locator('.user-attachment-doc').filter({ hasText: 'history.txt' });
  assert.equal(await card.evaluate((node) => node.tagName), 'DIV');
  assert.match(await card.innerText(), /仅附件记录/);
  assert.equal(await card.getAttribute('title'), 'history.txt');
  await page.locator('.user-bubble').getByRole('button', { name: '查看图片 pixel.png' }).click();
  let dialog = page.getByRole('dialog', { name: 'pixel.png' });
  await dialog.locator('img').waitFor();
  assert.equal(await dialog.locator('img').evaluate((image) => image.naturalWidth), 1);
  const [imageDownload] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('button', { name: '下载图片' }).click()]);
  assert.equal(imageDownload.suggestedFilename(), 'pixel.png');
  assert.deepEqual(readFileSync(await imageDownload.path()), Buffer.from(png, 'base64'));
  await dialog.getByRole('button', { name: '关闭' }).click();
  await dialog.waitFor({ state: 'hidden' });
  const [docDownload] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: '下载附件 notes.txt' }).click()]);
  assert.equal(docDownload.suggestedFilename(), 'notes.txt');
  assert.deepEqual(readFileSync(await docDownload.path()), doc);

  // Reject access like a restrictive webview: no fake success, full text stays selectable.
  await page.evaluate(() => { document.execCommand = () => false; });
  await page.getByRole('button', { name: '复制消息' }).click();
  dialog = page.getByRole('dialog', { name: '未能自动复制' });
  assert.equal(await dialog.getByRole('textbox', { name: '待复制的原文' }).inputValue(), prompt);
  assert.deepEqual(errors, []);
});
