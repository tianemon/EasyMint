// Check the actual desktop renderer, including panels mounted outside the trigger's DOM tree.
const assert = require("node:assert/strict");
const { chromium } = require(process.env.EM_PLAYWRIGHT_MODULE || "playwright-core");
(async () => {
  const browser = await chromium.launch({executablePath:process.env.EM_CHROME});
  try {
    for (const [theme,width] of [["light",1280],["dark",920]]) {
      const page = await browser.newPage({viewport:{width,height:850},reducedMotion:"reduce"});
      page.setDefaultTimeout(6000);
      const go = scene => page.goto(new URL("demo/guide.html?scene="+scene+"&theme="+theme,process.env.EM_DEMO_URL).href);
      const button = name => page.getByRole("button",{name,exact:true}).first();
      const settle = node => node.evaluate(el=>Promise.all(el.getAnimations()
        .filter(a=>a instanceof CSSTransition && a.playState==="running").map(a=>a.finished.catch(()=>{}))));
      const fill = async selector => {
        const node=page.locator(selector).first();
        await node.waitFor();
        await settle(node);
        return node.evaluate(el=>getComputedStyle(el).backgroundColor);
      };
      const capture = async name => {
        if(process.env.EM_SURFACE_PREVIEW)await page.screenshot({path:process.env.EM_SURFACE_PREVIEW+'/'+name+'-'+theme+'.png'});
      };
      await go("compose");
      const trigger = page.locator(".composer-model-trigger:visible").first();
      await trigger.click();
      const base=await fill(".main-area"), panel=await fill(".composer-model-popup");
      const composer=await fill(".input-card");
      assert.equal(await fill(".composer-model-trigger"),panel);
      assert.equal(await fill(".sidebar"),panel);
      await page.locator(".composer-model-models button").first().hover();
      assert.equal(await fill(".composer-model-levels"),panel);
      const selected=await fill('.composer-model-models [aria-selected="true"]');
      assert.equal(await fill('.composer-model-levels [aria-selected="true"]'),selected);
      assert.equal(new Set([base,panel,selected,composer]).size,4);
      await capture("composer");
      await go("dispatch&sample=mibo-editors");
      await button("设置").click();
      await button("MiBo").click();
      await button("常规设置").click();
      assert.equal(await fill(".em-settings-workspace"),base);
      assert.equal(await fill(".em-settings-sidebar"),panel);
      assert.equal(await fill("#mintbot-settings-name"),panel);
      await button("模型与工具").click();
      const select=page.locator("#mintbot-host-search");
      await select.scrollIntoViewIfNeeded();
      await page.mouse.move(0,0);
      assert.equal(await fill(".mibo-tool-group"),panel);
      const inset=await fill("#mintbot-host-key-tavily");
      assert.notEqual(inset,panel);
      assert.equal(await fill("#mintbot-host-search"),inset);
      assert.equal(await fill(".mibo-tool-group .settings-action"),inset);
      await select.click();
      assert.equal(await fill(".em-settings-options"),panel);
      assert.equal(await fill('.em-settings-options [aria-selected="true"]'),selected);
      assert.notEqual(await page.locator(".em-settings-options").evaluate(el=>getComputedStyle(el).boxShadow),"none");
      await capture("settings");
      await page.keyboard.press("Escape");
      await go("ledger");
      assert.equal(await fill(".pp-root"),base);
      assert.equal(await fill(".lg-total"),panel);
      await page.close();
      console.log("PASS",theme,{base,panel,inset,composer,selected});
    }
  } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1});
