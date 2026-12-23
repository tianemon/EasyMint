const assert = require("node:assert/strict");
const { chromium } = require(process.env.EM_PLAYWRIGHT_MODULE || "playwright-core");
(async () => {
  const base = process.env.EM_DEMO_URL || "http://127.0.0.1:8794/";
  const { desktop } = await fetch(new URL("demo/sources.json", base)).then((r) => r.json());
  if (!process.env.EM_TEST_IMAGE_MODELS && ["v1.10.2", "v1.10.3", "v1.10.4"].includes(desktop)) {
    console.log("SKIP generation canvas on previous public release");
    return;
  }
  const browser = await chromium.launch({ executablePath: process.env.EM_CHROME });
  try {
    for (const width of [1000, 390]) {
      const page = await browser.newPage({
        viewport: { width, height: 850 },
        reducedMotion: width === 390 ? "reduce" : "no-preference",
      });
      page.setDefaultTimeout(5000);
      page.on("pageerror", (e) => console.error(e.message));
      await page.route("**/*", (r) =>
        new URL(r.request().url()).origin === new URL(base).origin ? r.continue() : r.abort(),
      );
      await page.goto(
        new URL("demo/guide.html?scene=compose&sample=image&theme=" + (width === 390 ? "dark" : "light"), base).href,
      );
      await page.waitForFunction(() => window.demoStudio);
      await page.evaluate(() => {
        window.demoStudio.turn.manual = true;
      });
      await page.locator("textarea.chat-input").first().fill("生成一张 1080p 的示例图");
      await page.getByRole("button", { name: "发送", exact: true }).first().click();
      await page.waitForFunction(() => window.demoStudio.turn.sent);
      const advance = () => page.evaluate(() => window.demoStudio.turn.advance());
      await advance();
      const canvas = page.locator(".generation-frame").first();
      try {
        await canvas.waitFor();
        await page.waitForTimeout(550);
        assert.equal(await canvas.locator("img").count(), 0);
        const before = await canvas.boundingBox();
        assert.ok(before.width > 120 && before.height > 60);
        assert.equal((await page.locator('svg path[d="M14 19h4"]').count()) > 0, true);
        assert.equal(await canvas.textContent(), "");
        const dots = canvas.locator(".generation-dots");
        assert.ok(before.width <= 320 && Math.abs(before.width / before.height - 16 / 9) < 0.01);
        const motion = await dots.getAttribute("data-motion");
        assert.ok(["bloom", "sweep", "fan", "curve"].includes(motion));
        const background = () => dots.evaluate((el) => [...el.getContext("2d").getImageData(0, 0, 1, 1).data]);
        const white = [249, 252, 249, 255],
          black = [12, 15, 20, 255];
        assert.deepEqual(await background(), width === 390 ? black : white);
        await page.evaluate(() => {
          document.documentElement.dataset.theme = "light";
        });
        assert.deepEqual(await background(), white);
        await page.evaluate(
          (mode) => {
            document.documentElement.dataset.theme = mode;
          },
          width === 390 ? "dark" : "light",
        );
        assert.deepEqual(await background(), width === 390 ? black : white);
        const snapshot = () => dots.evaluate((el) => el.toDataURL());
        const first = await snapshot();
        await page.waitForTimeout(width === 1000 ? 2300 : 300);
        assert.equal(await dots.getAttribute("data-motion"), motion);
        assert.equal((await snapshot()) === first, width === 390);
        assert.equal(await canvas.locator("img,svg").count(), 0);
        if (process.env.EM_CANVAS_QA)
          await page.screenshot({ path: process.env.EM_CANVAS_QA + "/pending-" + width + ".png" });
        await advance();
        const img = canvas.locator("img");
        await img.waitFor();
        await img.evaluate((el) => el.decode());
        await page.waitForFunction(() => document.querySelector(".generation-frame")?.dataset.ready === "true");
        const actual = await img.evaluate((el) => el.naturalWidth / el.naturalHeight);
        const resultBox = await canvas.boundingBox();
        assert.ok(Math.abs(resultBox.width / resultBox.height - actual) < 0.01);
        await advance();
        await page.waitForTimeout(550);
        assert.equal(await page.locator(".generation-dots,.em-delivery-footer,.em-asset-card").count(), 0);
        assert.equal(await page.locator(".generation-open img").count(), 1);
        if (process.env.EM_CANVAS_QA)
          await page.screenshot({ path: process.env.EM_CANVAS_QA + "/final-" + width + ".png" });
        await img.click();
        const modal = page.getByRole("dialog", { name: "generated.png" });
        await modal.locator("img").waitFor();
        const bounds = await modal.boundingBox();
        assert.equal(bounds.width, width);
        assert.equal(bounds.height, 850);
        assert.equal(await page.locator("#em-asset-preview img").count(), 0);
        if (process.env.EM_CANVAS_QA)
          await page.screenshot({ path: process.env.EM_CANVAS_QA + "/overlay-" + width + ".png" });
        await page.keyboard.press("Escape");
        await modal.waitFor({ state: "hidden" });
        await img.click();
        await modal.click({ position: { x: 15, y: 80 } });
        await modal.waitFor({ state: "hidden" });
        console.log("PASS image canvas, final, open", width);
      } catch (e) {
        console.error((await page.locator("body").innerText()).slice(-480));
        throw e;
      }
      await page.close();
    }
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
