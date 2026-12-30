const assert = require("node:assert/strict");
const { chromium } = require(process.env.EM_PLAYWRIGHT_MODULE || "playwright-core");

(async () => {
  const base = process.env.EM_DEMO_URL;
  const sources = await fetch(new URL("demo/sources.json", base)).then(r => r.json());
  if (sources.desktop === "v1.10.2") {
    console.log("SKIP portrait picker on the previous public renderer");
    return;
  }
  const browser = await chromium.launch({ executablePath: process.env.EM_CHROME });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(6000);
    await page.goto(new URL("demo/guide.html?scene=dispatch", base).href);
    const launcher = page.locator(".mintbot-launcher .mintbot-line-portrait");
    await page.locator(".mintbot-chat-avatar").first().click();
    const colors = page.locator('[role="dialog"] .mintbot-color-portrait');
    await colors.first().waitFor();
    assert.equal(await colors.count(), 6);
    for (const item of await colors.all()) {
      assert(await item.evaluate(async el => {
        const css = getComputedStyle(el);
        const image = new Image();
        image.src = css.backgroundImage.slice(5,-2);
        await image.decode();
        return image.naturalWidth > 0 && css.borderRadius === "0px" && css.backgroundColor === "rgba(0, 0, 0, 0)";
      }));
    }
    const options = page.locator('[role="dialog"] .mintbot-line-portrait');
    await options.first().waitFor();
    assert.equal(await options.count(), 6);
    for (const option of await options.all()) {
      const id = await option.getAttribute("data-avatar");
      assert.ok((await option.getAttribute("style")).includes(id + "-open.svg"));
    }
    await page.locator('[role="dialog"] .mintbot-line-portrait[data-avatar="teacher"]').click();
    await page.locator('.mintbot-launcher [style*="teacher-open.svg"]').waitFor({state:"attached"});
    await page.keyboard.press("Escape");
    await page.locator(".session-item").first().click();
    await page.locator('.mintbot-launcher [style*="teacher-open.svg"]').waitFor({state:"attached"});
    assert.equal(await launcher.getAttribute("data-avatar"), "teacher");
    console.log("PASS MiBo portrait picker and stable sidebar portrait");
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
