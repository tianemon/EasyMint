const assert = require("node:assert/strict");
const { chromium } = require(process.env.EM_PLAYWRIGHT_MODULE || "playwright-core");
(async () => {
  const base = process.env.EM_DEMO_URL;
  const { desktop } = await fetch(new URL("demo/sources.json", base)).then((res) => res.json());
  if (!process.env.EM_TEST_IMAGE_MODELS && ["v1.10.2", "v1.10.3", "v1.10.4"].includes(desktop)) return;
  const browser = await chromium.launch({ executablePath: process.env.EM_CHROME });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(7000);
    page.on("pageerror", (e) => console.error(e.message));
    await page.goto(new URL("demo/guide.html?scene=dispatch&sample=image", base).href);
    await page.locator("canvas.generation-dots").waitFor();
    const photo = page.locator('button[aria-label^="mibo-image-"] img');
    await photo.waitFor();
    assert.equal(await page.locator("canvas.generation-dots").count(), 0);
    assert.equal(await page.locator(".mibo-delivery-card").count(), 0);
    await photo.click();
    await page.locator("[role=dialog] img.em-asset-image").waitFor();
    await page.keyboard.press("Escape");
    for (const name of ["设置", "MiBo", "模型与工具"])
      await page.getByRole("button", { name, exact: true }).first().click();
    const provider = page.getByLabel("默认生图供应商").first();
    await provider.waitFor();
    const card=page.locator("div.bg-surface-alt").filter({has:provider}).last();
    await card.getByRole("button",{name:"从 EasyMint 导入"}).click();
    await card.getByRole("button",{name:"确认导入"}).click();
    await card.getByText("已添加，未启用").waitFor();
    assert.match(await provider.innerText(),/选择生图供应商/);
    await card.getByRole("button",{name:"从 EasyMint 导入"}).click();
    await card.getByText("没有可新增的兼容配置").waitFor();
    await provider.click();
    assert.equal(await page.getByRole("option",{name:/示例生图/}).count(),1);
    await page.getByRole("option",{name:/示例生图/}).first().click();
    assert.match(await provider.innerText(),/示例生图/);
    console.log("PASS MiBo image generation, attachment preview and optional import");
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
