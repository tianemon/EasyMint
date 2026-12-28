const assert = require("node:assert/strict");
const { chromium } = require(process.env.EM_PLAYWRIGHT_MODULE || "playwright-core");
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.EM_CHROME });
  try {
    for (const [width, height, theme] of [
      [1160, 800, "light"],
      [810, 650, "dark"],
      [420, 570, "light"],
    ]) {
      const page = await browser.newPage({ viewport: { width, height }, reducedMotion: "reduce" });
      page.setDefaultTimeout(5500);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      const url = new URL("demo/guide.html?scene=piimport&theme=" + theme, process.env.EM_DEMO_URL);
      await page.route("**/*", (r) =>
        r
          .request()
          .url()
          .startsWith(url.origin + "/")
          ? r.continue()
          : r.abort(),
      );
      await page.goto(url.href);
      const box = page.locator(".pi-transfer");
      try {
        await box.locator(".pi-entry").first().waitFor();
        await box.locator(".pi-list summary").first().click();
        const fast = box.getByRole("checkbox", { name: "studio-fast" });
        await fast.hover();
        await fast.focus();
        await page.keyboard.press("Space");
        assert.equal(await fast.getAttribute("aria-checked"), "false");
        await box.getByRole("button", { name: "另存", exact: true }).click();
        assert(
          await box.evaluate((el) => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1),
        );
        if (process.env.EM_PI_PROOF) await box.screenshot({ path: process.env.EM_PI_PROOF + "/" + width + ".png" });
        await box.locator("nav button").filter({ hasText: "项目" }).click();
        await box.getByText("重新定位").click();
        await box.getByText("/Demo/Relocated", { exact: true }).waitFor();
        await box.getByText("核对导入计划", { exact: true }).click();
        await box.getByText("确认导入").click();
        await box.getByText("导入结果", { exact: true }).waitFor();
        await box.getByText("完成", { exact: true }).click();
        await box.waitFor({ state: "detached" });
        assert.deepEqual(errors, []);
        console.log("PASS Pi import", width, theme);
      } catch (e) {
        console.error(errors.slice(0, 2), (await page.locator("body").innerText()).slice(-370));
        throw e;
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
