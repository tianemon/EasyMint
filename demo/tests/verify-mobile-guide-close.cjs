const assert=require('node:assert/strict');
const {chromium}=require(process.env.EM_PLAYWRIGHT_MODULE||'playwright-core');

(async()=>{
  const base=process.env.EM_DEMO_URL||'http://127.0.0.1:8794/';
  const sources=await fetch(new URL('demo/sources.json',base)).then(res=>res.json());
  if(sources.desktop==='v1.10.2'){
    console.log('SKIP mobile-guide hover check on the unchanged public renderer');
    return;
  }
  const browser=await chromium.launch({executablePath:process.env.EM_CHROME||undefined});
  try{
    for(const mode of ['light','dark']){
      const page=await browser.newPage({viewport:{width:1200,height:800},reducedMotion:'reduce'});
      try{
        await page.goto(new URL('demo/index.html?scene=window&reference=mobile-guide',base).href);
        const guide=page.locator('.mobile-connection-guide');
        await guide.waitFor();
        await page.evaluate(theme=>document.documentElement.dataset.theme=theme,mode);
        const close=guide.locator('.mobile-connection-guide-close');
        await close.hover();
        const boxes=await close.evaluate(button=>{
          const outer=button.getBoundingClientRect(),icon=button.querySelector('svg').getBoundingClientRect();
          return {dx:icon.x+icon.width/2-outer.x-outer.width/2,dy:icon.y+icon.height/2-outer.y-outer.height/2,
            width:outer.width,height:outer.height,background:getComputedStyle(button).backgroundColor};
        });
        assert.ok(Math.abs(boxes.dx)<.5&&Math.abs(boxes.dy)<.5,JSON.stringify(boxes));
        assert.equal(boxes.width,28);assert.equal(boxes.height,28);
        assert.notEqual(boxes.background,'rgba(0, 0, 0, 0)');
        console.log('PASS '+mode+' mobile guide close icon centered in actual hover rectangle',JSON.stringify(boxes));
        await close.click();await guide.waitFor({state:'hidden'});
      }finally{await page.close();}
    }
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
