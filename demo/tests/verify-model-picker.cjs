const assert = require("node:assert/strict");
const { chromium } = require(process.env.EM_PLAYWRIGHT_MODULE || "playwright-core");

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.EM_CHROME });
  try {
    for (const [width, theme] of [[1280, "light"], [820, "dark"]]) {
      const page = await browser.newPage({ viewport: { width, height: 800 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(4500);
      await page.goto(new URL("demo/guide.html?scene=compose&theme=" + theme, process.env.EM_DEMO_URL).href);
      const button = page.locator(".composer-model-trigger:visible").first();
      await button.click();
      const popup = page.locator(".composer-model-popup");
      const output = popup.locator(".composer-model-output");
      await output.waitFor();
      const rect = await button.boundingBox(), menu = await popup.boundingBox();
      const offset = menu.x + menu.width / 2 - rect.x - rect.width / 2;
      const margins = await output.evaluate(el => {
        const style = getComputedStyle(el), parent = getComputedStyle(el.parentElement);
        return [parseFloat(style.borderTopWidth), parseFloat(style.marginTop), parseFloat(parent.paddingBottom)];
      });
      console.log(theme, {offset,margins});
      assert(Math.abs(offset) < 1);
      assert(margins[0] === 0 && Math.abs(margins[1]-16/3)<.05 && Math.abs(margins[2]-8/3)<.05);
      const rows = popup.locator("[data-model]");
      assert.equal(await rows.count(), await rows.locator("svg.lucide-chevron-right").count());
      await rows.first().hover();
      const levels = page.locator(".composer-model-levels");
      await levels.waitFor();
      const box = await levels.boundingBox();
      assert(box.x >= 8 && box.x + box.width <= width - 8);
      assert(box.x >= menu.x + menu.width || box.x + box.width <= menu.x);
      await page.keyboard.press("Escape");
      await popup.waitFor({state:"hidden"});
      await page.close();
    }
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
