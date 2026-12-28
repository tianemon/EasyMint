const {chromium}=require(process.env.EM_PLAYWRIGHT_MODULE||'playwright-core');
const assert=require('node:assert/strict');
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.EM_CHROME});
 try{
  const base=process.env.EM_DEMO_URL||'http://127.0.0.1:8794/';
  for(const width of [980,390]){
    const page=await browser.newPage({viewport:{width,height:840},colorScheme:width===390?'dark':'light'});
    const errors=[];page.on("pageerror",e=>errors.push(e.message));
    page.setDefaultTimeout(4000);
    await page.route("**/*",route=>new URL(route.request().url()).origin===new URL(base).origin?route.continue():route.abort());
    await page.goto(new URL("demo/index.html?scene=window&reference=mibo-plugins&theme="+(width===390?"dark":"light"),base).href);
    const root=page.locator(".mp-panel");
    await root.getByText("按行去重",{exact:false}).first().waitFor();
    if(process.env.MIBO_PREVIEW)await page.screenshot({path:process.env.MIBO_PREVIEW+"/"+width+".png"});
    assert.equal(await root.getByText("会话池",{exact:false}).count(),0);
    const count=await root.getByRole("switch").count();
    await root.getByText("显示内置工具",{exact:true}).click();
    await root.getByText("会话池",{exact:false}).first().waitFor();
    assert.equal(await root.getByRole("switch").count(),count);
    const name=root.getByRole("switch",{name:"按行去重",exact:true});
    assert((await name.boundingBox()).width < 80);
    await name.click();
    assert.equal(await name.getAttribute("aria-checked"),"false");
    await name.click();
    const mode=root.getByRole("button",{name:"按行去重 · 调用方式",exact:true});
    const advanced=root.getByRole("button",{name:"高级设置",exact:true});
    assert.equal(await advanced.getAttribute("aria-expanded"),"false");
    assert.equal(await root.locator('[aria-haspopup="listbox"]').count(),0);
    assert.equal(await mode.count(),0);
    await advanced.click();
    await mode.click();
    await page.getByRole("option",{name:"代码模式"}).click();
    assert.equal(await root.getByRole("switch",{name:"代码模式"}).getAttribute("aria-checked"),"true");
    const group=root.getByRole("switch",{name:"MiBo 自建"});
    await group.focus();await page.keyboard.press("Space");
    assert(await mode.isDisabled());
    await group.click();assert.match(await mode.innerText(),/代码模式/);
    await advanced.click();
    assert.equal(await mode.count(),0);
    assert.equal(await root.getByRole("switch",{name:"代码模式"}).count(),0);
    await root.getByRole("textbox").fill("word_count");
    assert.equal(await root.locator(".mp-item").count(),1);
    assert(await root.evaluate(node=>node.scrollWidth<=node.clientWidth+1));
    assert.deepEqual(errors,[]);
    await page.close();
  }
  console.log("PASS MiBo plugin mode, read-only catalog and toggles");
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
