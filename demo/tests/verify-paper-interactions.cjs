const assert = require("node:assert/strict");
const { chromium } = require(process.env.EM_PLAYWRIGHT_MODULE || "playwright-core");

async function check(browser, theme, reduce) {
  const page = await browser.newPage({
    viewport: { width: 1140, height: 740 },
    reducedMotion: reduce ? "reduce" : "no-preference",
  });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const root = page.locator(".pp-root");
  const button = (name, within = root) => within.getByRole("button", { name, exact: true });
  const open = async (scene) => {
    await page.goto(new URL("demo/guide.html?scene=" + scene + "&theme=" + theme, process.env.EM_DEMO_URL).href);
    await page.locator('html[data-demo-scene="' + scene + '"]').waitFor();
    await settled();
  };
  const settled = () => page.waitForFunction(() => !document.documentElement.hasAttribute("data-pp-motion"));
  const style = (el) =>
    el.evaluate(async (node) => {
      await Promise.allSettled(node.getAnimations().map((a) => a.finished));
      const s = getComputedStyle(node);
      return {
        fill: s.backgroundColor,
        color: s.color,
        opacity: s.opacity,
        border: s.borderWidth,
        shadow: s.boxShadow,
        outline: s.outlineStyle,
      };
    });
  const states = async (el) => {
    await page.mouse.move(2, 2);
    const idle = await style(el);
    await el.hover();
    const hover = await style(el);
    assert.notEqual(hover.fill, idle.fill);
    await page.mouse.down();
    const pressed = await style(el);
    assert.notDeepEqual(pressed, hover);
    await page.mouse.move(2, 2);
    await page.mouse.up();
    await page.keyboard.press("Tab");
    await el.focus();
    const focus = await style(el);
    assert.notDeepEqual(focus, idle);
    for (const state of [idle, hover, pressed, focus]) {
      assert.equal(state.border, "0px");
      assert.equal(state.outline, "none");
      assert.equal(state.shadow, "none");
    }
  };
  await page.addInitScript(() => {
    window.paperFlights = [];
    document.addEventListener("animationstart", (e) => {
      if (e.pseudoElement === "::view-transition-group(paper-card)")
        window.paperFlights.push(document.documentElement.dataset.ppMotion);
    });
  });
  const checkFlights = async () => {
    const flights = await page.evaluate(() => window.paperFlights);
    if (reduce) assert.deepEqual(flights, []);
    else if (await page.evaluate(() => !!document.startViewTransition)) {
      assert(flights.includes("open") && flights.includes("return"), JSON.stringify(flights));
    }
  };

  await open("notes");
  await button("返回",root.locator(".pp-editor")).click();
  await root.locator(".pp-editor").waitFor({ state: "hidden" });
  await settled();
  const card = root.locator(".pp-list-row").nth(1);
  await states(card);
  if (!reduce && (await page.evaluate(() => !!document.startViewTransition))) {
    // Back can arrive before Chromium has captured the source frame.
    await card.evaluate((el) => {
      el.click();
      document.querySelector(".mintbot-paper-navigation button").click();
    });
    await settled();
    assert(await card.isVisible());
    assert.equal(await root.locator(".pp-editor").count(), 0);
  }
  await card.click();
  await root.locator(".pp-editor").waitFor();
  await settled();
  await checkFlights();
  await button("交给 MiBo", root.locator(".pp-editor")).click();
  await button("提醒我").click();
  const repeat = button("重复");
  await repeat.click();
  const menu = root.getByRole("listbox", { name: "重复" });
  await menu.waitFor();
  const edges = await menu.evaluate((node) => {
    const rows = node.querySelectorAll('[role="option"]');
    const box = node.getBoundingClientRect(),
      first = rows[0].getBoundingClientRect(),
      last = rows[rows.length - 1].getBoundingClientRect();
    const s = getComputedStyle(node);
    return [
      s.overflow,
      s.borderWidth,
      parseFloat(s.borderRadius),
      first.left - box.left,
      first.top - box.top,
      box.right - first.right,
      box.bottom - last.bottom,
    ];
  });
  assert.deepEqual(edges.slice(0, 2), ["hidden", "0px"]);
  assert(edges[2] > 0 && edges.slice(3).every((gap) => Math.abs(gap) < 1), edges.join(","));
  if (theme === "dark") {
    assert(await menu.evaluate((node) =>
      getComputedStyle(node).backgroundColor !== getComputedStyle(node.closest("dialog")).backgroundColor,
    ));
  }
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden" });
  assert(await repeat.evaluate((e) => e === document.activeElement));
  await page.keyboard.press("ArrowDown");
  await menu.waitFor();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  assert.equal(await repeat.innerText(), "每周");
  await page.keyboard.press("Escape");
  await root.locator("dialog").waitFor({ state: "hidden" });

  await open("ledger");
  await button("选择").click();
  const entries = root.locator(".lg-entry .lg-row");
  await entries.nth(1).click();
  await entries.first().click();
  await root.getByText("已选 2 笔账单").waitFor();
  await entries.first().click();
  await root.getByText("已选 1 笔账单").waitFor();
  await button("取消").click();
  await states(button("记一笔"));
  await states(root.locator(".lg-entry .lg-row").first());
  await states(button("展开月报"));
  for (let i = 0; i < 7; i++) {
    await button("记一笔").click();
    await root.getByLabel("金额", { exact: true }).fill("10");
    await button("保存").click();
    await root
      .locator(".lg-entry")
      .nth(3 + i)
      .waitFor();
  }
  await page.setViewportSize({ width: 1140, height: 470 });
  const list = root.locator(".lg-page > .lg-scroll");
  const before = await list.evaluate((e) => {
    e.scrollTop = 210;
    return e.scrollTop;
  });
  assert(before > 0);
  const head = root.locator(".lg-report-head");
  await button("展开月报").click();
  await head.waitFor();
  await settled();
  const box = await head.boundingBox();
  const drag = async (distance) => {
    const x = box.x + box.width / 2,
      y = box.y + 20;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + distance, { steps: 4 });
  };
  await page.evaluate(() => {
    window.snapBack = [];
    document.addEventListener("transitionrun", (e) => {
      if (e.target.matches(".lg-expanded") && e.propertyName === "transform") window.snapBack.push(e.propertyName);
    });
  });
  await drag(42);
  assert((await head.boundingBox()).y - box.y > 25);
  await page.mouse.up();
  await style(root.locator(".lg-expanded"));
  assert(Math.abs((await head.boundingBox()).y - box.y) < 1);
  assert.equal(await page.evaluate(() => window.snapBack.length), reduce ? 0 : 1);
  await drag(78);
  await page.mouse.move(box.x + box.width / 2, box.y + 27, { steps: 3 });
  await page.mouse.up();
  await style(root.locator(".lg-expanded"));
  assert(Math.abs((await head.boundingBox()).y - box.y) < 1);
  await drag(98);
  await page.mouse.up();
  await list.waitFor();
  await settled();
  assert.equal(await list.evaluate((e) => e.scrollTop), before);
  await checkFlights();
  await button("展开月报").click();
  await head.waitFor();
  await root.locator(".lg-expanded .lg-category").first().click();
  await list.waitFor();
  assert.equal(await list.evaluate((e) => e.scrollTop), 0);
  await button("查看全部").click();
  await open("journal");
  await button("翻阅").click();
  const book = button("小摊日记");
  await book.waitFor();
  await settled();
  await book.click();
  await button("冬日阳光").waitFor();
  await settled();
  await button("冬日阳光").click();
  await root.locator(".pp-stage").waitFor();
  await settled();
  await checkFlights();
  await button("翻阅").click();
  await button("新建手账").click();
  await root.getByLabel("手账名称").fill("海边");
  await page.locator(".journal-first-page").getByText("图文随笔").waitFor();
  assert.equal(await button("海边").getAttribute("aria-pressed"), "true");
  await button("空白").click();
  assert.equal(await button("空白").getAttribute("aria-pressed"), "true");
  await root.locator(".journal-options summary").click();
  await button("方形").click();
  await button("素纸").click();
  await button("创建").click();
  const canvas = root.locator(".pp-stage svg.pp-art");
  await canvas.waitFor();
  assert.equal(await canvas.getAttribute("viewBox"), "0 0 1200 1200");
  await button("查看册页").click();
  await button("新建一页").click();
  await root.locator(".journal-options summary").click();
  for (const label of ["方形", "素纸"]) assert.equal(await button(label).getAttribute("aria-pressed"), "true");
  await button("创建").click();
  await root.getByText("02 / 02").waitFor();
  await button("翻阅").click();
  await button("海边").locator(".pp-cover-label").waitFor();
  assert.deepEqual(errors, []);
  await page.close();
  console.log("PASS paper focus, press, picker, transition, rebound and list restoration", theme, { reduce });
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.EM_CHROME });
  try {
    await check(browser, "light", false);
    await check(browser, "dark", true);
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
