import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { browserOnly, fixturePage } from './browser-fixture.mjs';

test(
  'project cards stay outside folded steps, save inputs in order, echo results, and fall back for older hosts',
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
    import {CardSource} from './src/core/project-cards';
    const app=createRoot(document.querySelector('main'));
    const receipt={state:'stored',uiId:'demo',revision:2,fallback:'选择要检查的文件'};
    const card={...receipt,version:0,values:{},root:{type:'column',title:'检查结果',children:[
      {type:'bars',items:[{id:'files',label:'可用文件',value:2}]},
      {type:'checklist',id:'files',items:[{id:'a',label:'menu.html'},{id:'b',label:'styles.css'}]},
      {type:'input',id:'note',title:'补充要求'},
      {type:'button',action:'submit',title:'交给 Mint'},
      {type:'button',action:'recheck',title:'重新检查'},
    ]}};
    window.requests=[];
    const host={
      watch:(id,fn)=>{window.remote=()=>{card.version++;card.values.note='电脑上已更新';fn()};return ()=>{}},
      request:async q=>{
        window.requests.push(q);
        if(q.action==='card')return structuredClone(card);
        if(card.version!==q.version)throw Error('版本已过期');
        if(q.action==='select'){
          await new Promise(r=>setTimeout(r,60));card.version++;card.values=q.values;
        }
        if(q.action==='submit')return {submitted:true};
        if(q.action==='act')card.receipt='重新检查完成';
        return structuredClone(card);
      }
    };
    const messages=[{id:'a',role:'assistant',blocks:[
      {kind:'tool',id:'abc',state:'done',name:'render_ui',output:JSON.stringify(receipt)},
      {kind:'text',phase:'final_answer',text:'选好后可以提交。'}
    ]},{id:'q',role:'user',text:'检查文件'}];
    window.show=enabled=>app.render(<CardSource.Provider value={enabled?host:null}><MessageList running={false} messages={messages}/></CardSource.Provider>);
    window.show(true);
  `,
      },
      bundle: true,
      write: false,
      jsx: 'automatic',
      define: { 'process.env.NODE_ENV': '"production"' },
    });
    const page = await fixturePage(
      t,
      {
        html: '<meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/style.css"><main></main><script src="/app.js"></script>',
        script: outputFiles[0].contents,
        css: ['styles/tokens.css', 'styles/app.css', 'ui/components/project-cards.css']
          .map((f) => readFileSync(root + '/src/' + f, 'utf8'))
          .join('\n'),
      },
      { viewport: { width: 360, height: 770 }, isMobile: true },
    );
    page.setDefaultTimeout(5000);
    await page.goto('http://desktop.test/');
    const panel = page.locator('.remote-project-card');
    await panel.getByText('可用文件').waitFor();
    await panel.getByRole('checkbox', { name: 'menu.html' }).click();
    await panel.getByRole('textbox').fill('检查手机显示');
    await panel.getByRole('button', { name: '交给 Mint' }).click();
    await panel.getByText('已发到当前会话').waitFor();
    const requests = await page.evaluate(() => window.requests);
    assert.deepEqual(requests.filter((q) => q.action === 'select').at(-1).values, {
      files: ['a'],
      note: '检查手机显示',
    });
    assert.deepEqual(
      requests.filter((q) => q.action === 'submit'),
      [{ uiId: 'demo', revision: 2, version: 2, action: 'submit', path: [3] }],
    );
    await panel.getByRole('button', { name: '重新检查' }).click();
    await panel.getByText('重新检查完成').waitFor();
    await page.evaluate(() => window.remote());
    await page.waitForFunction(
      () => document.querySelector('.remote-project-card textarea').value === '电脑上已更新',
    );
    assert(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    await page.evaluate(() => window.show(false));
    await panel.getByText('选择要检查的文件').waitFor();
    assert.equal(await panel.getByRole('button').count(), 0);
  },
);
