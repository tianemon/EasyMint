const assert=require("node:assert/strict");

// Use the actual desktop settings entry and its lazily loaded renderer.
async function verify(browser,base){
  const page=await browser.newPage({viewport:{width:1040,height:820}});
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.setDefaultTimeout(12_000);
  try {
    for(const [theme,width]of [["light",1040],["dark",386]]){
      await page.setViewportSize({width,height:820});
      await page.goto(new URL("demo/index.html?scene=window&reference=mibo-pet&theme="+theme,base).href);
      const button=name=>page.getByRole("button",{name,exact:true});
      await page.getByRole("switch",{name:"桌面常驻"}).click();
      await button("更换形象").click();
      const preview=page.locator(".mintbot-preview[data-pet=ready]");
      await preview.waitFor();
      await button("动作试演").click();
      const dialog=page.getByRole("dialog");
      const groups=[["动作",8],["表情",8],["编排",4],["道具",6]];
      for(const [label,count]of groups){
        await button(label).click();
        assert.equal(await dialog.locator("[data-pet-action]").count(),count);
      }
      await dialog.locator('[data-pet-action="hammer_crack"]').click();
      await preview.locator(".mibo-screen-effect").waitFor({state:"attached"});
      assert.equal(await page.locator("body > .mibo-screen-effect").count(),0);
      await button("编排").click();
      await dialog.locator('[data-pet-action="ponder"]').click();
      assert.equal(await page.locator(".mibo-screen-effect").count(),0);
      await dialog.locator(".mintbot-appearance-grid button").nth(1).click();
      await preview.waitFor();
      assert.equal(await preview.locator(":scope > canvas").count(),1);
      assert(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      assert(await dialog.locator(".mintbot-appearance-grid button").first().innerText().then(s=>s.includes("使用中")));
      await page.keyboard.press("Escape");
      await dialog.waitFor({state:"detached"});
      assert.equal(await page.locator(".mintbot-preview canvas").count(),0);
    }
    assert.deepEqual(errors,[]);
  }finally{await page.close();}
}
module.exports=verify;
if(require.main===module){
  const {chromium}=require(process.env.EM_PLAYWRIGHT_MODULE||"playwright-core");
  (async()=>{
    const browser=await chromium.launch({headless:true,executablePath:process.env.EM_CHROME||undefined});
    try{
      await verify(browser,process.env.EM_DEMO_URL);
      console.log("PASS desktop pet preview and scoped screen effects");
    }finally{await browser.close();}
  })().catch(e=>{console.error(e);process.exitCode=1;});
}
