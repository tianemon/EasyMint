import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { browserOnly, fixturePage } from './browser-fixture.mjs';

test(
  'mobile chat uses a small portrait canvas and opens only a finished image',
  { skip: browserOnly },
  async (t) => {
    const { build } = await import('esbuild');
    const root = fileURLToPath(new URL('..', import.meta.url));
    const { outputFiles } = await build({
      stdin: {
        resolveDir: root,
        loader: 'tsx',
        contents: `
 import {createRoot} from 'react-dom/client';
 import {MessageList} from './src/ui/components/MessageList';
 import {GenerationSource} from './src/core/generated-images';
 const app=createRoot(document.querySelector('main'));
 window.requests=[];
 const load=async id=>{
   window.requests.push(id);
   return [document.createElement('canvas').toDataURL('image/webp')];
 };
 window.render=done=>app.render(<GenerationSource.Provider value={load}><MessageList running={!done} messages={[
   {id:'m',role:'assistant',streaming:!done,blocks:[{kind:'tool',id:'sample',name:'generate_image',state:done?'done':'running',imagePath:done?'demo.webp':undefined,output:''}]},
   {id:'user',role:'user',text:'画一张壁纸'}
 ]}/></GenerationSource.Provider>);
 window.render(false);`,
      },
      bundle: true,
      write: false,
      jsx: 'automatic',
      define: { 'process.env.NODE_ENV': '"production"' },
    });
    const page = await fixturePage(t, {
      html: '<meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/style.css"><main></main><script src="/app.js"></script>',
      script: outputFiles[0].contents,
      css: readFileSync(root + '/src/styles/app.css'),
    }, { viewport: { width: 375, height: 740 }, isMobile: true });
    page.setDefaultTimeout(4500);
    await page.goto('http://desktop.test/');
    const canvas = page.locator('.generation-dots');
    await canvas.waitFor();
    const box = await canvas.boundingBox();
    assert.equal(box.width, 108);
    assert.equal(box.height, 192);
    assert.equal(await canvas.textContent(), '');
    assert.deepEqual(await page.evaluate(() => window.requests), []);
    await page.evaluate(() => window.render(true));
    const image = page.locator('.generated-open img');
    await image.waitFor();
    await image.evaluate((img) => img.decode());
    await image.click();
    await page.locator('dialog img').waitFor();
    assert.equal(await canvas.count(), 0);
    assert.deepEqual(await page.evaluate(() => window.requests), ['sample']);
  },
);
