const assert = require("node:assert/strict");
const { chromium } = require(process.env.EM_PLAYWRIGHT_MODULE || "playwright-core");
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.EM_CHROME });
  try {
    for (const [width, theme] of [
      [1200, "light"],
      [810, "dark"],
      [420, "light"],
    ]) {
      const page = await browser.newPage({ viewport: { width, height: 760 }, reducedMotion: "reduce" });
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.setDefaultTimeout(6500);
      const url = new URL("demo/guide.html?scene=projectplugins&theme=" + theme, process.env.EM_DEMO_URL);
      await page.route("**/*", (r) =>
        r
          .request()
          .url()
          .startsWith(url.origin + "/")
          ? r.continue()
          : r.abort(),
      );
      await page.goto(url.href);
      const card = page.locator(".ep-card").first();
      const item = card.getByRole("checkbox").first();
      await item.click();
      assert.equal(await item.getAttribute("aria-checked"), "true");
      await item.focus();
      await item.hover();
      assert.equal(await item.evaluate((e) => getComputedStyle(e).borderTopWidth), "0px");
      assert(await card.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
      await card.getByPlaceholder("补充要求").fill("重点检查回退逻辑");
      await card.locator(".ep-pin").click();
      await card.getByRole("button", { name: "取消固定" }).waitFor();
      if (width >= 810) {
        await page.locator(".sb-foot button[aria-label='项目页面']").click();
        await page.locator(".ep-panel").getByText("选择要复核的文件").click();
        assert.equal(
          await page.locator(".ep-panel").getByRole("checkbox").first().getAttribute("aria-checked"),
          "true",
        );
        const pinnedSubmit = page.locator(".ep-panel").getByText("交给 Mint 复核");
        assert(await pinnedSubmit.isEnabled());
        if (width === 810) {
          await pinnedSubmit.click();
          await page.locator(".ep-panel").waitFor({state:"detached"});
        } else await page.keyboard.press("Escape");
        await page.locator(".sb-foot button[aria-label='设置']").click();
        await page.getByText("插件", { exact: true }).first().click();
        const settings = page.locator(".ep-settings");
        assert.equal(await settings.locator("[aria-expanded=false]").count(), 1);
        const native=settings.getByText("read",{exact:true});
        assert.equal(await native.count(),0);
        await settings.getByText("显示内置工具").click();
        await native.waitFor();
        assert.equal(await settings.locator(".ep-tool").filter({has:native}).getByRole("switch").count(),0);
        await settings.getByText("显示内置工具").click();
        await native.waitFor({state:"detached"});
        await settings.getByText("高级设置").click();
        await settings.getByText("加载方式").first().waitFor();
        assert(await settings.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
        await settings.locator(".ep-box button").filter({ hasText: "清单整理" }).click();
        const frame = page.frameLocator(".ep-panel iframe");
        await frame.locator("textarea").fill("menu.html\nstyles.css\nmenu.html");
        await frame.getByText("去重", { exact: true }).click();
        await frame.getByText("已移除 1 行").waitFor();
        await page.locator(".ep-panel header button").click();
        const enabled=settings.getByRole("switch").last();
        await enabled.click();
        await settings.locator('[role="switch"][aria-checked="false"]').waitFor();
        await enabled.click();
        await settings.locator('[role="switch"][aria-checked="false"]').waitFor({state:"detached"});
        await page.getByText("返回主界面", { exact: true }).first().click();
      }
      if (width !== 810) await card.getByText("交给 Mint 复核").click();
      await page.locator(".msg-bubble-user").filter({ hasText: "menu.html" }).waitFor();
      await page.locator(".msg-bubble-user").filter({ hasText: "changes/menu-preview" }).waitFor();
      await page.locator(".msg-bubble-user").filter({ hasText: "重点检查回退逻辑" }).waitFor();
      assert.deepEqual(errors, []);
      await page.close();
    }
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
