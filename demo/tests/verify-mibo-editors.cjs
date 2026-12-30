const assert = require("node:assert/strict");
const {chromium} = require(process.env.EM_PLAYWRIGHT_MODULE || "playwright-core");
(async () => {
  const browser = await chromium.launch({executablePath:process.env.EM_CHROME});
  try {
    for (const [width,theme] of [[1240,"light"],[920,"dark"]]) {
      const page=await browser.newPage({viewport:{width,height:800},reducedMotion:"reduce"});
      page.setDefaultTimeout(6000);
      const button=name=>page.getByRole("button",{name,exact:true}).first();
      await page.goto(new URL("demo/guide.html?scene=dispatch&sample=mibo-editors&theme="+theme,process.env.EM_DEMO_URL).href);
      await button("设置").click();
      await button("MiBo").click();
      for (const [section,title] of [["常规设置","MiBo 记忆"],["个性化设置","工作规则"]]) {
        await button(section).click();
        const summary=page.locator("summary").filter({hasText:title}).first();
        const details=summary.locator("..");
        const field=details.locator("textarea");
        await summary.click();
        await field.waitFor();
        const initial=await field.inputValue();
        await field.fill("临时草稿");
        await summary.click();
        await field.waitFor({state:"hidden"});
        await summary.focus();
        await page.keyboard.press("Enter");
        assert.equal(await field.inputValue(),"临时草稿");
        await details.getByRole("button",{name:"取消",exact:true}).click();
        await field.waitFor({state:"hidden"});
        await summary.click();
        assert.equal(await field.inputValue(),initial);
        assert(await field.evaluate(el=>el.clientHeight>60 && getComputedStyle(el).backgroundColor!=="rgba(0, 0, 0, 0)"));
      }
      await page.close();
    }
    console.log("PASS MiBo memory and rules: fold, keyboard, cancel, field surface");
  } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1});
