const { chromium } = require(process.env.EM_PLAYWRIGHT_MODULE || "playwright-core");
const assert = require("node:assert/strict");

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.EM_CHROME });
  try {
    for (const [width, theme] of [[1250, "light"], [390, "dark"]]) {
      const page = await browser.newPage({ viewport: { width, height: 750 } });
      page.setDefaultTimeout(6000);
      const errors = [];
      page.on("pageerror", e => errors.push(e.message));
      await page.goto(new URL("demo/index.html?scene=create&theme=" + theme, process.env.EM_DEMO_URL).href);
      const button = name => page.getByRole("button", { name, exact: typeof name === "string" });
      const choice = button(/直接新建/);
      await choice.waitFor();
      await page.waitForTimeout(280);
      assert.notEqual(await choice.evaluate(el => getComputedStyle(el.closest("section")).backgroundColor), "rgba(0, 0, 0, 0)");
      if (process.env.EM_PROJECT_PROOF) await page.locator(".project-mini").screenshot({path:process.env.EM_PROJECT_PROOF+"/choose-"+theme+".png"});
      await choice.hover();
      await choice.focus();
      const rect = await choice.boundingBox();
      assert(rect.width / rect.height > .8 && rect.width / rect.height < 1.2);
      assert(await choice.evaluate(el => el.closest("section").scrollWidth <= el.closest("section").clientWidth));
      await choice.press("Enter");
      await page.getByRole("textbox", { name: "项目名称" }).fill("星舟");
      if (process.env.EM_PROJECT_PROOF) await page.locator(".project-mini").screenshot({path:process.env.EM_PROJECT_PROOF+"/direct-"+theme+".png",animations:"disabled"});
      await button("项目目录").click();
      await page.getByText("/demo/项目/星舟", { exact:true }).waitFor();
      await button("创建项目").click();
      await page.locator(".project-mini").waitFor({state:"detached"});
      if (width > 600) {
        const open = async () => { await button("项目菜单").click(); await button("工作目录").click(); };
        await open();
        await button("添加目录").click();
        await button(/移除目录/).waitFor();
        if (process.env.EM_PROJECT_PROOF) await page.locator(".project-mini").screenshot({path:process.env.EM_PROJECT_PROOF+"/folders.png",animations:"disabled"});
        await page.locator(".project-mini").getByRole("button",{name:"关闭"}).click();
        await page.locator(".sb-action").filter({hasText:"文件"}).click();
        await page.getByText("星舟移动端", {exact:true}).click();
        await open();
        await button(/移除目录/).click();
        await button(/移除目录/).waitFor({state:"detached"});
        await page.getByText("星舟移动端", {exact:true}).waitFor({state:"detached"});
      }
      assert.deepEqual(errors, []);
      await page.close();
    }
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
