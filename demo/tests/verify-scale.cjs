const {chromium}=require(process.env.EM_PLAYWRIGHT_MODULE||'playwright-core');
const assert=require('node:assert/strict');
const base=process.env.EM_DEMO_URL||'http://127.0.0.1:8794/';
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.EM_CHROME||undefined});
 try{
  const page=await browser.newPage({viewport:{width:1440,height:1050},reducedMotion:'reduce'});
  await page.route('https://api.github.com/**',route=>route.fulfill({json:{tag_name:require('../versions.json').desktop,assets:[]}}));
  for(const gallery of [false,true]){
   await page.goto(new URL(gallery?'demo/reference.html#pin':'#tour',base).href);
   if(!gallery)await page.locator('[data-demo=pin]').click();
   const iframe=page.locator(gallery?'#pin iframe':'#demo-player');
   const sidebar=iframe.contentFrame().locator('.sidebar');
   const composer=iframe.contentFrame().locator('.input-bar');
   await sidebar.waitFor();await composer.waitFor();
   const baseline=await sidebar.evaluate(el=>el.getBoundingClientRect().width);
   const barWidth=await composer.evaluate(el=>el.getBoundingClientRect().width);
   for(const width of [1440,1100,1024,800,390]){
    await page.setViewportSize({width,height:1050});
    await iframe.evaluate(el=>new Promise((resolve,reject)=>{
     const start=performance.now();
     const loop=()=>{const frame=el.getBoundingClientRect(),slot=el.parentElement.getBoundingClientRect();
      if(Math.abs(frame.width-slot.width)<1&&Math.abs(frame.height-slot.height)<1)resolve();
      else if(performance.now()-start>1500)reject(new Error('Frame does not fit its slot'));
      else requestAnimationFrame(loop);};
     loop();
    }));
    const inner=await sidebar.evaluate(el=>[innerWidth,innerHeight,el.getBoundingClientRect().width]);
    assert.deepEqual(inner,[1400,900,baseline]);
    assert.equal(await composer.evaluate(el=>el.getBoundingClientRect().width),barWidth);
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
   }
  }
  console.log('PASS: both pages fit proportionally at five sizes; child viewport and layout unchanged');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
