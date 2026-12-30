const assert = require("node:assert/strict");
const { chromium } = require(process.env.EM_PLAYWRIGHT_MODULE || "playwright-core");

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.EM_CHROME });
  try {
    for (const [theme, width] of [["light", 1200], ["dark", 920]]) {
      const page = await browser.newPage({ viewport: { width, height: 800 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(5000);
      const go = scene => page.goto(new URL("demo/guide.html?scene=" + scene + "&theme=" + theme, process.env.EM_DEMO_URL).href);
      const button = name => page.getByRole("button", { name }).first();
      const check = async (node, token) => {
        await node.waitFor();
        const [fill, expected, border] = await node.evaluate(async (el, name) => {
          await new Promise(requestAnimationFrame);
          await Promise.all(el.getAnimations().filter(a => a instanceof CSSTransition).map(a => a.finished.catch(() => {})));
          const sample = document.createElement("div");
          sample.style.backgroundColor = "var(--surface-" + name + ")";
          document.body.append(sample);
          const expected = getComputedStyle(sample).backgroundColor;
          sample.remove();
          const css = getComputedStyle(el);
          return [css.backgroundColor, expected, css.borderTopWidth];
        }, token);
        assert.notEqual(expected, "rgba(0, 0, 0, 0)");
        assert.equal(fill, expected, theme + " " + node + " should use " + token + ", got " + fill);
        assert.equal(border, "0px", String(node));
      };
      await go("chatsearch");
      await page.locator(".session-search-shade").waitFor();
      await page.keyboard.press("Escape");
      await page.locator(".session-search-shade").waitFor({ state: "hidden" });
      const menu = page.locator("[data-context-menu]");
      for (const target of [".session-item", ".msg-in-user"]) {
        await page.locator(target).first().click({ button: "right" });
        await check(menu, "panel");
        const item = menu.locator("button:not([aria-disabled]):not(:focus)").first();
        await item.hover();
        await check(item, "hover");
        if (target === ".session-item") {
          await page.keyboard.press("Home");
          await page.keyboard.press("ArrowDown");
          await check(menu.locator("button").nth(1), "focus");
          await page.keyboard.press("End");
          assert.equal(await menu.locator("[data-danger]:focus").count(), 1);
        }
        await page.keyboard.press("Escape");
        await menu.waitFor({ state: "hidden" });
      }
      await page.locator(".session-item").first().click({ button: "right" });
      await menu.locator("[data-danger]").click();
      const cancel = button("取消");
      await check(cancel.locator("../.."), "panel");
      await check(cancel, "inset");
      await cancel.click();
      for (const name of [/项目迁移/, /连接手机/, /定时任务/]) {
        await go("compose");
        await button("工具箱").click();
        await button(name).click();
        if (name.test("定时任务")) {
          await check(page.locator(".modal-card"), "panel");
          await check(page.locator(".modal-card .em-inset").first(), "inset");
          await button("新建计划").click();
          await check(page.locator("#schedule-description"), "inset");
        } else {
          await check(page.locator(".em-device-drawer .em-panel").first(), "panel");
          if (name.test("连接手机")) await check(page.locator(".em-device-drawer input[inputmode=numeric]").first(), "inset");
        }
      }
      await go("piimport");
      await check(page.locator(".pi-transfer"), "panel");
      await check(page.locator(".pi-transfer nav"), "inset");
      await check(page.locator(".pi-filter"), "inset");
      await page.close();
      console.log(theme, width, "secondary surfaces passed");
    }
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
