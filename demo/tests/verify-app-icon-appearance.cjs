const assert=require('node:assert/strict');
const {chromium}=require(process.env.EM_PLAYWRIGHT_MODULE||'playwright-core');

(async()=>{
  const base=process.env.EM_DEMO_URL||'http://127.0.0.1:8794/';
  const sources=await fetch(new URL('demo/sources.json',base)).then(res=>res.json());
  if(sources.desktop==='v1.10.2'){
    console.log('SKIP unified icon preferences on the existing public renderer');
    return;
  }
  const browser=await chromium.launch({executablePath:process.env.EM_CHROME||undefined});
  try{
    for(const platform of ['mac','windows','linux']){
      const page=await browser.newPage({viewport:{width:780,height:700},reducedMotion:'reduce'});
      try{
        await page.goto(new URL('demo/index.html?scene=window&reference=app-icons&iconPlatform='+platform,base).href);
        const legacy=page.getByRole('switch',{name:'恢复旧版图标',exact:true});
        const dark=page.getByRole('switch',{name:'启用黑底图标',exact:true});
        await dark.waitFor();
        assert.equal(await legacy.getAttribute('aria-checked'),'false');
        assert.equal(await dark.getAttribute('aria-checked'),'false');
        assert.ok(await dark.evaluate(button=>{
          const section=button.closest('section');
          return section?.parentElement?.lastElementChild===section;
        }),'icon options must be the final appearance section');
        async function toggle(button){
          await button.click();
          if(platform==='windows')await page.getByRole('button',{name:'知道了'}).click();
        }
        await toggle(legacy);
        await toggle(dark);
        assert.equal(await legacy.getAttribute('aria-checked'),'true');
        assert.equal(await dark.getAttribute('aria-checked'),'true');
        await toggle(legacy);
        assert.equal(await legacy.getAttribute('aria-checked'),'false');
        assert.equal(await dark.getAttribute('aria-checked'),'true');
        await toggle(dark);
        assert.equal(await dark.getAttribute('aria-checked'),'false');
        console.log('PASS '+platform+' appearance icon controls at the bottom, default light, independent choices');
      }finally{await page.close();}
    }
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
