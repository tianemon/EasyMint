const assert = require("node:assert/strict");
const { chromium } = require(process.env.EM_PLAYWRIGHT_MODULE || "playwright-core");

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.EM_CHROME });
  try {
    for (const [theme, width, platform] of [["light", 1280, "darwin"], ["dark", 880, "darwin"], ["dark", 1280, "win32"]]) {
      const page = await browser.newPage({ viewport: { width, height: 760 }, screen: { width: 1280, height: 800 } });
      page.setDefaultTimeout(4500);
      page.on("pageerror", e => console.error(e.message));
      const win = platform === "win32";
      const initial = win ? 15 : 22;
      const maximum = win ? 20 : 28;
      const minimum = win ? 10 : 15;
      const pixels = percent => Math.round(1280 * percent / 100);
      if (win) await page.addInitScript(() => {
        Object.defineProperty(window, "electronAPI", {
          configurable: true,
          set(api) {
            Object.defineProperty(window, "electronAPI", {
              configurable: true, writable: true,
              value: new Proxy(api, { get: (target, key) => key === "platform" ? "win32" : target[key] }),
            });
          },
        });
      });
      await page.goto(new URL("demo/guide.html?scene=bakery&theme=" + theme, process.env.EM_DEMO_URL).href);
      const handle = page.locator(".sb-resizer");
      await handle.waitFor();
      const percent = () => handle.evaluate(el => Number(el.getAttribute("aria-valuenow")));
      assert.equal(await percent(), initial);
      const card = page.locator(".input-card").first();
      const checkWidth = async rail => {
        const { width: actual } = await card.boundingBox();
        assert.equal((await page.locator(".sidebar").first().boundingBox()).width, rail);
        const target = 0.65 * (width - pixels(initial));
        const expected = Math.min(target, width - rail - 64);
        assert.ok(Math.abs(actual - expected) < 0.1, `expected ${expected}, got ${actual}`);
      };
      await checkWidth(pixels(initial));
      const box = await handle.boundingBox();
      await page.mouse.move(box.x + 4, box.y + 120);
      await page.mouse.down();
      await page.mouse.move(box.x + 120, box.y + 120, { steps: 6 });
      assert.equal(await percent(), maximum);
      await checkWidth(pixels(maximum));
      await handle.evaluate(el => el.releasePointerCapture(1));
      await page.mouse.move(box.x + 122, box.y + 120);
      await page.mouse.up();
      assert.equal(await percent(), maximum);
      await checkWidth(pixels(maximum));
      await page.reload();
      assert.equal(await percent(), maximum);
      await handle.dblclick();
      assert.equal(await percent(), initial);
      await handle.press("ArrowRight");
      assert.equal(await percent(), initial + 1);
      await checkWidth(pixels(initial + 1));
      await handle.press("Home");
      assert.equal(await percent(), minimum);
      await checkWidth(pixels(minimum));
      if (win) {
        const menu = page.getByRole("menu");
        await page.keyboard.press("Alt+h");
        await menu.getByText("EasyMint 使用手册").waitFor();
        await page.keyboard.press("ArrowRight");
        await menu.getByText("设置…").waitFor();
        await page.keyboard.press("Escape");
        await menu.waitFor({ state: "hidden" });
        await page.keyboard.press("F10");
        await menu.getByText("设置…").waitFor();
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("Enter");
        await page.locator("[data-settings-workspace]").waitFor();
      } else {
        assert.equal(await page.getByRole("menubar").count(), 0);
      }
      await page.close();
    }
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
