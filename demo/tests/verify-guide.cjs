const assert = require("node:assert/strict");
const { chromium } = require(
  process.env.EM_PLAYWRIGHT_MODULE || "playwright-core",
);
const { code, result } = require("../guide/bakery.json");
const base = process.env.EM_DEMO_URL || "http://127.0.0.1:8794/";
(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.EM_CHROME,
    headless: true,
  });
  try {
    for (const width of [1440, 390]) {
      const page = await browser.newPage({
        viewport: { width, height: 950 },
        isMobile: width === 390,
        hasTouch: width === 390,
        reducedMotion: "reduce",
      });
      page.setDefaultTimeout(8000);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("console", (m) => {
        if (m.type() === "error") errors.push(m.text());
      });
      await page.route("**/*", (route) => {
        const req = route.request(),
          url = new URL(req.url());
        if (url.origin === new URL(base).origin) return route.continue();
        if (url.hostname === "api.github.com")
          return route.fulfill({
            json: { tag_name: require("../versions.json").desktop, assets: [] },
          });
        if (req.frame().parentFrame()) errors.push(url.origin);
        return route.abort();
      });
      await page.goto(new URL("#tour", base).href);
      await page.locator('[data-demo="menu"]').click();
      const child = page
        .frameLocator("#demo-player")
        .frameLocator(".demo-native");
      const menu = child.frameLocator("iframe");
      async function press(target, insideMenu = false) {
        const screen = page.locator("#demo-player");
        const btn = await target.evaluate((el) => {
          const b = el.getBoundingClientRect();
          return [b.left + b.width / 2, b.top + b.height / 2];
        });
        const inset = insideMenu
          ? await child
              .locator("iframe")
              .evaluate((el) => [
                el.getBoundingClientRect().left,
                el.getBoundingClientRect().top,
              ])
          : [0, 0];
        const frame = await screen.boundingBox(),
          scale = frame.width / 1400;
        const x = frame.x + (btn[0] + inset[0]) * scale,
          y = frame.y + (btn[1] + inset[1]) * scale;
        if (width === 390) await page.touchscreen.tap(x, y);
        else await page.mouse.click(x, y);
      }
      for (const [scene, total] of [
        ["menu", "合计 ¥18"],
        ["updated", "合计 ¥16"],
      ]) {
        if (scene === "updated")
          await page.locator("[data-demo=updated]").click();
        await child.locator("html[data-demo-scene=" + scene + "]").waitFor();
        if (scene === "updated") {
          const rows = child.locator(".msg-in-user");
          await rows.nth(1).locator(".lucide-forward").waitFor({ state: "attached" });
          assert.equal(await rows.first().locator(".lucide-forward").count(), 0);
          assert.doesNotMatch(await rows.nth(1).locator(".msg-bubble-user").textContent(), /MiBo 转发/);
        }
        await page
          .locator("#demo-player")
          .evaluate((el) =>
            el.scrollIntoView({ block: "center", behavior: "instant" }),
          );
        await page.waitForTimeout(400);
        for (const name of ["海盐卷", "红豆包"])
          await press(menu.getByRole("button", { name: "增加" + name }), true);
        assert.equal(await menu.locator("#sum").innerText(), total);
        await page.locator("#demo-reset").click();
        await menu.getByText("合计 ¥0", { exact: true }).waitFor();
        if (scene === "menu") {
          await page.locator("[data-demo=mobile]").click();
          const first = child.getByRole("heading", { name: "先连电脑" });
          await first.waitFor();
          await page
            .locator("#demo-player")
            .evaluate((el) =>
              el.scrollIntoView({ block: "center", behavior: "instant" }),
            );
          await page.waitForTimeout(400);
          for (let i = 1; i < 9; i++) {
            await press(child.getByRole("button", { name: "下一步" }));
            await child.getByText(i + 1 + " / 9", { exact: true }).waitFor();
          }
          await child.getByRole("heading", { name: "核对结果" }).waitFor();
          assert(
            (await child.locator("main p").textContent()).includes("16 元"),
          );
          await press(child.getByRole("button", { name: "重新体验" }));
          await first.waitFor();
        }
      }
      const available = await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      );
      assert(available);
      assert.deepEqual(errors, []);
      await page.close();
    }
    const p = await browser.newPage();
    await p.goto(new URL("demo/guide.html?scene=phone", base).href);
    await p.waitForFunction(() => window.demoStudio);
    await p.evaluate(() => window.demoStudio.pair("pc"));
    await p.getByText(code, { exact: true }).waitFor();
    const sources = await fetch(new URL("demo/sources.json", base)).then(res => res.json());
    if (sources.desktop !== "v1.10.2") {
      const footer = p.getByRole("button", { name: "拒绝" }).locator("..");
      for (const theme of ["light", "dark"]) {
        await p.evaluate(mode => { document.documentElement.dataset.theme = mode; }, theme);
        const layout = await footer.evaluate(element => {
          const style = getComputedStyle(element);
          return { line: style.borderTopWidth, top: parseFloat(style.paddingTop), bottom: parseFloat(style.paddingBottom) };
        });
        assert.equal(layout.line, "0px");
        assert(layout.top <= 4 && layout.bottom <= 12);
      }
    }
    await p.getByRole("button", { name: "拒绝" }).click();
    await p.getByText(code, { exact: true }).waitFor({ state: "hidden" });
    assert.equal(
      await p.evaluate(
        () => window.demoStudio.vals["mobileTerminal.listDevices"].length,
      ),
      0,
    );
    if (sources.desktop !== "v1.10.2") {
      const hint = p.getByRole("status").filter({ hasText: "项目迁移与连接手机需要 Windows 防火墙放行端口" });
      const notify = () => p.evaluate(() => window.demoStudio.fire("onFirewallHint", { port: 47777 }));
      await notify();
      await hint.waitFor();
      assert.equal(await hint.evaluate(element => getComputedStyle(element).getPropertyValue("-webkit-app-region")), "no-drag");
      await hint.getByRole("button", { name: "关闭" }).click();
      await hint.waitFor({ state: "hidden" });
      await p.clock.install();
      await notify();
      await hint.waitFor();
      await p.clock.fastForward(8500);
      await hint.waitFor({ state: "hidden" });
    }
    await p.goto(new URL("demo/guide.html?scene=dispatch", base).href);
    await p.getByText(result, { exact: true }).first().waitFor();
    console.log(
      "PASS guided desktop and phone, price change, reset, reject and fixture data",
    );
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
