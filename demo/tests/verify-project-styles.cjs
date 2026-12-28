const { chromium } = require(process.env.EM_PLAYWRIGHT_MODULE || "playwright-core");
const assert = require("node:assert/strict");

// Exercise the real creation wizard. The template's initial device must not
// change the project's platform, or leak into the next template.
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.EM_CHROME });
  try {
    for (const [width, theme] of [
      [1330, "light"],
      [950, "dark"],
    ]) {
      const page = await browser.newPage({
        viewport: { width, height: 820 },
        reducedMotion: theme === "dark" ? "reduce" : "no-preference",
      });
      page.setDefaultTimeout(15000);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(new URL("demo/index.html?scene=create&theme=" + theme, process.env.EM_DEMO_URL).href);
      const dialog = page.getByRole("dialog", { name: "新建项目" });
  await dialog.getByRole("button",{name:/详细指引/}).click();
      const click = (name, area = dialog) => area.getByRole("button", { name, exact: true }).click();
      const scene = (id, device, area = dialog) =>
        area.locator(`.sc-page[data-style="${id}"][data-device="${device}"]`);
      await dialog.getByPlaceholder("例如：个人记账本").fill("今日创作计划");
      await click("下一步");
      await click("下一步");
      await click("赛博朋克");
      const desk = scene("tech", "web");
      await desk.locator("canvas").waitFor();
      if (theme === "light") {
        await desk.locator('[data-cyber-node="1"]').click();
        await desk.locator("[data-sc-diagnostic]").click();
        await desk.locator('[data-cyber-node="2"]').click();
        assert.equal(await desk.getAttribute("data-scan-station"), "1");
        assert.equal(await desk.locator("[data-nx-city]").innerText(), "法兰克福");
        await desk.locator("[data-journey-atlas-report]").click();
        assert.match(await desk.locator(".nx-report h2").innerText(), /新加坡.*SIN/);
        await page.keyboard.press("Escape");
        await desk.locator(".nx-report").waitFor({ state: "hidden" });
        await desk.locator('[data-sc-mission-tab="1"]').click();
        await desk.locator('[data-nx-select="0"]').click();
        assert.equal(await desk.locator("[data-nx-city]").innerText(), "东京");
      } else {
        await desk.locator('canvas[data-motion-state="paused"]').waitFor();
      }
      await desk.locator('[data-cyber-node="1"]').click();
      await click("霓虹");
      await desk.locator('[data-cyber-node="1"][aria-pressed=true]').waitFor();
      assert.equal(await desk.locator("[data-nx-city]").innerText(), "新加坡");
      await click("手机");
      await scene("tech", "mobile").waitFor();
      await click("玻璃拟态");
      await scene("glass", "web").waitFor();
      await click("液态玻璃");
      const music = scene("liquid-glass", "mobile");
      await music.waitFor();
      assert.equal(await music.getAttribute("data-effect"), "subtle");
      assert.equal(await music.locator(".ios-mini-player").getAttribute("data-liquid-profile"), "composer");
      assert.equal(await music.locator("[data-ios-selection]").getAttribute("data-liquid-profile"), "selection");
      assert.equal(await music.locator("[data-ios-search-open]").getAttribute("data-liquid-profile"), "button");
      await music.locator("[data-ios-scroll]").evaluate((node) => {
        node.scrollTop = 155;
      });
      const capture = await music.locator(".ios-mini-player").elementHandle();
      await click("半透磨砂");
      assert.equal(await music.getAttribute("data-effect"), "standard");
      assert(await capture.evaluate((node) => node.isConnected));
      assert.equal(await music.locator("[data-ios-scroll]").evaluate((node) => node.scrollTop), 155);
      await click("全透明");
      assert.equal(await music.locator("[data-ios-scroll]").evaluate((node) => node.scrollTop), 155);
      await dialog.locator(".creation-expand-button").click();
      const expanded = page.locator(".creation-preview-dialog");
      const player = scene("liquid-glass", "mobile", expanded);
      await player.locator("[data-ios-expand]").click();
      await click("半透磨砂", expanded);
      await player.locator("[data-ios-info]").click();
      await player.locator("[data-ios-queue-track]").nth(1).click();
      await player.locator(".ios-queue-view").waitFor({ state: "hidden" });
      assert(
        await player.locator("[data-ios-info]").evaluate((control) => control.ownerDocument.activeElement === control),
      );
      // A comparison does not reset the player or its selected track.
      const song = await player.locator("[data-ios-now-title]").first().textContent();
      await click("全透明", expanded);
      assert(await player.locator("[data-ios-player-overlay]").isVisible());
      assert.equal(await player.locator("[data-ios-now-title]").first().textContent(), song);
      assert(
        await player.locator("[data-ios-info]").evaluate((control) => control.ownerDocument.activeElement === control),
      );
      await page.keyboard.press("Escape");
      await player.locator("[data-ios-player-overlay]").waitFor({ state: "hidden" });
      assert(await expanded.isVisible());
      await expanded.getByRole("combobox").click();
      await expanded.getByRole("option", { name: "赛博朋克", exact: true }).click();
      const saved = scene("tech", "mobile", expanded);
      await saved.waitFor();
      assert.equal(await saved.getAttribute("data-effect"), "subtle");
      await page.keyboard.press("Escape");
      await expanded.waitFor({ state: "hidden" });
      await click("极简主义");
      assert.equal(await dialog.locator(".creation-scene-effects").count(), 0);
      await click("商务专业");
      const work = scene("business", "web");
      await work.locator("[data-sc-search]").fill("Maya");
      await click("看板");
      assert.equal(await work.locator("[data-sc-work-item]:visible").count(), 1);
      assert.equal(await work.locator('[data-lane="1"] small').innerText(), "1");
      await click("列表");
      assert.equal(await work.locator("[data-sc-search]").inputValue(), "Maya");
      await click("深色暗阶");
      const studio = scene("dark", "web");
      await click("混音台");
      const fader = studio.locator("[data-channel-gain]").first();
      await fader.press("End");
      assert.equal(await studio.locator(".studio-strip output").first().innerText(), "100%");
      await click("多轨");
      assert.equal(await studio.locator("[data-channel-gain]:visible").count(), 0);
      await click("混音台");
      assert.equal(await fader.inputValue(), "100");
      await click("Bento 网格");
      const board = scene("bento", "web");
      await board.locator(".dayboard-tasks label").first().click();
      await click("专注");
      assert(await board.locator(".dayboard-tasks input").first().isChecked());
      await board.locator("[data-sc-hour]").nth(1).click();
      await board.locator("[data-sc-hour]").first().click();
      assert(await board.locator(".dayboard-tasks input").first().isChecked());
      assert.equal(await board.locator("[data-sc-hour]").count(), 7);
      assert.deepEqual(errors, []);
      console.log("PASS project style layouts, controls and preview state", width, theme);
      await page.close();
    }
  } finally {
    await browser.close();
  }
})();
