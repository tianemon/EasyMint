const { chromium } = require(process.env.EM_PLAYWRIGHT_MODULE || "playwright-core");
const assert=require("node:assert/strict");
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.EM_CHROME});
 try{
  const origin=new URL(process.env.EM_DEMO_URL);
  for (const [width,theme] of [[1160,"light"],[390,"dark"]]){
   const page=await browser.newPage({viewport:{width,height:830},colorScheme:theme,reducedMotion:"reduce"});
   const errors=[];
   page.on("pageerror",e=>errors.push(e.message));
   if(process.env.MIBO_PREVIEW)page.on("console",msg=>{if(msg.type()==="error")console.warn(msg.text().slice(0,240))});
   page.setDefaultTimeout(9000);
   await page.route("**/*",r=>new URL(r.request().url()).origin===origin.origin?r.continue():r.abort());
   const button=(name,root=page)=>root.getByRole("button",{name,exact:true});
   const checkField=async(field)=>{
    await field.focus();
    const css=await field.evaluate(e=>{
      const s=getComputedStyle(e);
      return [s.outlineStyle,s.borderWidth,s.boxShadow];
    });
    assert.deepEqual(css,["none","0px","none"]);
   };
   try{
    await page.goto(new URL("demo/guide.html?scene=plugins&theme="+theme,origin).href);
    const dialog=page.locator("dialog.mibo-plugin-surface");
    await dialog.waitFor();
    const frame=dialog.frameLocator("iframe");
    const field=frame.getByRole("textbox",{name:"待整理的清单"});
    await field.fill("杭州\n苏州\n杭州");
    await checkField(field);
    assert.equal(await field.inputValue(),"杭州\n苏州\n杭州");
    await button("去重",frame).click();
    await frame.getByText("已移除 1 行",{exact:true}).waitFor();
    assert.equal(await frame.locator("pre").innerText(),"杭州\n苏州");
    assert.equal(await dialog.locator("iframe").getAttribute("sandbox"),"allow-scripts");
    assert.equal(await frame.locator("html").evaluate(e=>e.dataset.theme),theme);
    assert.equal(await frame.locator("html").evaluate(()=>!!window.electronAPI||!!window.mibo.rpc),false);
    if(process.env.MIBO_PREVIEW)await page.screenshot({path:process.env.MIBO_PREVIEW+"/list-"+width+".png"});
    await button("计数",frame).click();
    await frame.getByText("共 3 行",{exact:true}).waitFor();
    await button("返回",dialog).click();
    await dialog.waitFor({state:"detached"});
    await button("更多",page.locator(".mintbot-header")).click();
    assert.equal(await page.locator(".mibo-feature-tile").count(),7);
    assert(await page.locator(".mibo-feature-tile").evaluateAll(items=>items.every(item=>
      getComputedStyle(item.querySelector("svg")).color===getComputedStyle(item).color)));
    await button("单位换算").hover();
    if(process.env.MIBO_PREVIEW)await page.screenshot({path:process.env.MIBO_PREVIEW+"/grid-"+width+".png"});
    await button("单位换算").click();
    await frame.getByRole("spinbutton").fill("245");
    await checkField(frame.getByRole("spinbutton"));
    await frame.getByText("2.45",{exact:true}).waitFor();
    await button("关闭插件").click();
    await dialog.waitFor({state:"detached"});
    const composer=page.locator(".mintbot-window textarea:visible").last();
    await composer.fill("茶叶\n果汁\n茶叶");
    await button("插件操作",page.locator(".composer-send-controls")).click();
    await page.getByRole("menuitem",{name:"清单整理"}).click();
    await field.waitFor();
    assert.equal(await field.inputValue(),await composer.inputValue());
    await button("关闭插件").click();
    assert.equal(await page.locator(".mintbot-user-row").count(),0);
    assert.deepEqual(errors,[]);
   }catch(e){
    if(process.env.MIBO_PREVIEW)await page.screenshot({path:process.env.MIBO_PREVIEW+"/error-"+width+".png"});
    console.error(errors,(await page.locator("body").innerText()).slice(-500));throw e;
   }finally{await page.close()}
  }
  console.log("PASS MiBo plugin pages, native grid, composer input, dialog, theme and return");
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});

