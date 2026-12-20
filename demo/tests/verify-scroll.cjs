const assert=require('node:assert/strict');
const {chromium}=require(process.env.EM_PLAYWRIGHT_MODULE||'playwright-core');
(async()=>{const browser=await chromium.launch({executablePath:process.env.EM_CHROME||undefined});
 try{
  for(const viewport of [{width:1440,height:720},{width:1000,height:650},{width:390,height:844}]){
   const page=await browser.newPage({viewport,reducedMotion:'reduce'});
   try{
    await page.route('https://api.github.com/**',route=>route.fulfill({json:{tag_name:require('../versions.json').desktop,assets:[]}}));
    await page.goto(new URL('#tour',process.env.EM_DEMO_URL||'http://127.0.0.1:8794/').href);
    const child=page.frameLocator('#demo-player');
    await child.locator('html[data-demo-scene=window]').waitFor();
    for(const scene of ['pin','window','mibo','window','mibo']){
     const button=page.locator('[data-demo='+scene+']');
     await button.scrollIntoViewIfNeeded();
     if(viewport.width>1000)await page.evaluate(()=>{
      scrollBy(0,document.querySelector('[data-reel]').getBoundingClientRect().top-95);
     });
     const before=await page.evaluate(()=>scrollY);
     await button.click();
     await child.locator('html[data-demo-scene='+scene+']').waitFor();
     if(scene==='mibo'){
      await child.getByRole('button',{name:'让 Mint 帮我配置 MiBo'}).waitFor();
      assert.equal(await button.evaluate(el=>document.activeElement===el),true);
     }
     const after=await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(scrollY)))));
     assert(Math.abs(before-after)<=1,`${viewport.width}px ${scene}: ${before} → ${after}`);
    }
   }finally{await page.close();}
  }
  console.log('PASS MiBo and neighboring entries preserve scroll and navigation focus at three widths');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
