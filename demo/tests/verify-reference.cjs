const {chromium}=require(process.env.EM_PLAYWRIGHT_MODULE||'playwright-core');
const assert=require('node:assert/strict');
(async()=>{const b=await chromium.launch({executablePath:process.env.EM_CHROME||undefined});try{
const p=await b.newPage({viewport:{width:1440,height:1000},reducedMotion:'reduce'});const errors=[];p.on('pageerror',e=>errors.push(e.message));p.on('console',m=>{if(m.type()==='error')errors.push(m.text())});await p.goto(new URL('demo/reference.html',process.env.EM_DEMO_URL||'http://127.0.0.1:8794/').href,{waitUntil:'domcontentloaded'});const frames=await p.locator('main iframe').all();
for(const el of frames){await el.scrollIntoViewIfNeeded();await el.contentFrame().locator('html[data-reference=true][data-demo-scene]').waitFor();assert(await el.evaluate(x=>x.inert&&getComputedStyle(x.parentElement).pointerEvents==='none'));}
await p.locator('#pin').scrollIntoViewIfNeeded();await p.frameLocator('#pin iframe').locator('[data-pin-id="demo-open-note"] .cursor-grab').waitFor();
await p.frameLocator('#pin iframe').locator('[data-pin-id="demo-folded-note"]').waitFor();
await p.locator('#mibo-setup').scrollIntoViewIfNeeded();await p.frameLocator('#mibo-setup iframe').getByText('按这个方案继续？').waitFor();
assert.deepEqual(errors,[]);console.log('PASS read-only gallery: '+frames.length+' examples');
if(process.env.EM_GALLERY_SCREENSHOT)await p.locator('#pin').screenshot({path:process.env.EM_GALLERY_SCREENSHOT});
}finally{await b.close()}})().catch(e=>{console.error(e);process.exitCode=1});
