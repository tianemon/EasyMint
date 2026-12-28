const assert = require("node:assert/strict");
const {chromium} = require(process.env.EM_PLAYWRIGHT_MODULE || "playwright-core");
(async () => {
  const browser = await chromium.launch({executablePath:process.env.EM_CHROME});
  try {
    for (const [width,theme] of [[1240,"light"],[810,"dark"]]) {
      const page=await browser.newPage({viewport:{width,height:800},reducedMotion:"reduce"});
      const errors=[];
      page.on("pageerror",e=>{errors.push(e.message);console.error(e.message);});
      page.setDefaultTimeout(6500);
      await page.goto(new URL("demo/guide.html?scene=skills&theme="+theme,process.env.EM_DEMO_URL).href);
      const panel=page.locator(".em-skills-panel");
      const toggle=name=>panel.getByRole("switch",{name,exact:true});
      const design=toggle("ui-ux-pro-max");
      await design.waitFor();
      assert.equal(await design.getAttribute("aria-checked"),"false");
      await design.hover();
      await design.focus();
      await design.press("Space");
      await panel.locator('[aria-label="ui-ux-pro-max"][aria-checked=true]').waitFor();
      await toggle("发现外部生态 skill").click();
      await toggle("mobile-preview").click();
      await panel.getByText("仅用户调用",{exact:true}).waitFor();
      assert(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      await panel.getByText("恢复推荐配置").click();
      await page.getByRole("button",{name:"恢复推荐配置"}).last().click();
      await toggle("mobile-preview").waitFor({state:"detached"});
      assert.equal(await design.getAttribute("aria-checked"),"false");
      assert.deepEqual(errors,[]);
      await page.close();
    }
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
