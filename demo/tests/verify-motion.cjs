const assert = require("node:assert/strict");
const { chromium } = require(
  process.env.EM_PLAYWRIGHT_MODULE || "playwright-core",
);
const data = require("../guide/bakery.json");
const { typing, tracks, chapters, duration } = require("../film/guide.cjs");
const base = process.env.EM_DEMO_URL || "http://127.0.0.1:8794/";
async function run() {
  for (const [field, times] of Object.entries(typing)) {
    assert(
      times.length > 1 &&
        times.every(
          (t, i) => t > 0 && t < duration && (!i || t > times[i - 1]),
        ),
      field,
    );
  }
  assert.equal(typing.phone.length, data.request.length);
  assert.equal(typing.draft.length, data.prompt.length);
  assert(tracks.every(([t]) => chapters.some(([s]) => s === t)));
  const browser = await chromium.launch({
    executablePath: process.env.EM_CHROME,
    headless: true,
    args: ["--enable-unsafe-swiftshader", "--no-proxy-server"],
  });
  try {
    const page = await browser.newPage({
      viewport: { width: 1400, height: 900 },
      locale: "zh-CN",
      reducedMotion: "no-preference",
    });
    const errors = [];
    page.setDefaultTimeout(6500);
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("response", (r) => {
      if (r.status() >= 400) errors.push(r.url());
    });
    await page.route("**/*", (route) => {
      const u = new URL(route.request().url());
      if (
        u.origin === new URL(base).origin ||
        ["blob:", "data:"].includes(u.protocol)
      )
        return route.continue();
      errors.push(u.origin);
      return route.abort();
    });
    await page.goto(new URL("demo/guide.html?scene=compose", base).href);
    await page.waitForFunction(() => window.demoStudio);
    const input = page.locator("textarea.chat-input").first();
    await input.click();
    for (const part of data.prompt.split("\n")) {
      if (await input.inputValue()) await page.keyboard.press("Shift+Enter");
      await page.keyboard.insertText(part);
      assert((await input.inputValue()).endsWith(part));
    }
    assert.equal(await input.inputValue(), data.prompt);
    await page.evaluate(() => (window.demoStudio.turn.manual = true));
    await page
      .getByRole("button", { name: "发送", exact: true })
      .first()
      .click();
    await page.waitForFunction(() => window.demoStudio.turn.sent);
    await page.locator(".msg-bubble-user").first().waitFor();
    const advance = () => page.evaluate(() => window.demoStudio.turn.advance());
    for (let i = 0; i < 4; i++) assert(await advance());
    await page
      .getByText(data.answer.slice(0, 2), { exact: true })
      .first()
      .waitFor();
    const file = page.getByText(data.file, { exact: true }).first();
    assert.equal(await file.count(), 0, "No link before the reply reaches it");
    let packets = 2;
    while (await advance()) assert(++packets < 64);
    assert.equal(packets, typing.reply.length);
    await file.click();
    const menu = page.frameLocator("iframe");
    await menu.locator("#sum").waitFor();
    assert.equal(await menu.locator("#sum").textContent(), "合计 ¥0");
    await menu.getByRole("button", { name: "增加海盐卷", exact: true }).click();
    assert.equal(await menu.locator("#sum").textContent(), "合计 ¥8");
    assert(
      await menu
        .locator("main")
        .evaluate((el) =>
          el
            .getAnimations({ subtree: true })
            .some((a) => a.animationName === "lift"),
        ),
    );
    await page.goto(new URL("demo/guide.html?scene=mobile", base).href);
    await page.getByText("先连电脑", { exact: true }).waitFor();
    for (let i = 0; i < 6; i++)
      await page.getByRole("button", { name: "下一步" }).click();
    const source = (filename) =>
      page.waitForFunction((name) => {
        const img = document.querySelector("figure img");
        return (
          img?.currentSrc.endsWith(name) &&
          img.complete &&
          img.naturalWidth === 810
        );
      }, filename);
    await source("/phone/typing.webp");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await source("/phone/ask.webp");
    assert.deepEqual(errors, []);
    console.log(
      "PASS progressive desktop input and reply, native menu reaction and Android motion preference",
    );
  } finally {
    await browser.close();
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
