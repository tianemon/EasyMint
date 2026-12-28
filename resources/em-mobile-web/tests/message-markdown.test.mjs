// Exercise the shipped timeline and streaming components in a real browser under the production self-only CSP.
// EM_BROWSER_TEST=1 node --test tests/message-markdown.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import { browserOnly, fixturePage } from './browser-fixture.mjs';

test('both speakers and streaming use Markdown with native math under the terminal CSP', {skip: browserOnly}, async (t) => {
  const { build } = await import('esbuild');
  const root = fileURLToPath(new URL('..',import.meta.url));
  const source = '## 结果\n\n> **说明** $x^2$\n\n- [文档](https://example.org)\n- 预算 $5 到 $10\n\n|A|B|\n|-|-|\n|1|2|\n\n`$literal$`\n\n$$\\frac{1}{2}$$';
  const {outputFiles} = await build({stdin:{resolveDir:root,loader:'tsx',contents:`
    import {createRoot} from 'react-dom/client';
    import {MessageList} from './src/ui/components/MessageList';
    const root = createRoot(document.querySelector('main'));
    const text=${JSON.stringify(source)};
    window.draw=(running=false,partial=false)=>root.render(<MessageList running={running} messages={[
      {id:'answer',role:'assistant',blocks:[{kind:'text',text:partial?'$$\\\\frac{1}{2}':text}],streaming:running},
      {id:'prompt',role:'user',text:text+'\\n\\n![隐藏图](https://example.org/pixel)'},
    ]}/>);
    window.draw();`},bundle:true, write:false,jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'}});
  const html = '<!doctype html><meta charset="utf-8"><main></main><script src="/app.js"></script>';
  const page = await fixturePage(t, { html, script: outputFiles[0].contents });
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.goto('http://desktop.test/');
  await page.locator('.message-column math').first().waitFor();
  for (const prefix of ['.user-bubble','.turn-view']) {
    const bubble=prefix==='.turn-view'?page.locator('.msg-row').last():page.locator(prefix);
    assert.equal(await bubble.locator('h2').innerText(),'结果');
    assert.equal(await bubble.locator('blockquote strong').innerText(),'说明');
    assert.equal(await bubble.locator('math mfrac').count(),1);
    assert.equal(await bubble.locator('math msup').count(),1);
    assert.equal(await bubble.locator('table td').first().innerText(),'1');
    assert.equal(await bubble.locator('code').innerText(),'$literal$');
    assert.equal(await bubble.locator('li a').getAttribute('href'),'https://example.org');
    assert.match(await bubble.innerText(),/预算 \$5 到 \$10/);
  }
  assert.equal(await page.locator('.user-bubble img').count(),0);
  await page.evaluate(()=>window.draw(true,true));
  await page.waitForFunction(()=>document.querySelector('.plain-preview')?.textContent.includes('$$'));
  assert.equal(await page.locator('.plain-preview math').count(),0);
  await page.evaluate(()=>window.draw(true,false));
  await page.locator('.plain-preview math mfrac').waitFor({state:'attached'});
  assert.deepEqual(errors,[]);
});
