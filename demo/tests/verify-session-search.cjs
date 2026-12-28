const assert = require("node:assert/strict");
const { chromium } = require(process.env.EM_PLAYWRIGHT_MODULE || "playwright-core");

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.EM_CHROME });
  try {
    for (const [theme, width, height] of [
      ["light", 1220, 790],
      ["dark", 820, 590],
      ["light", 420, 548],
    ]) {
      const page = await browser.newPage({ viewport: { width, height }, reducedMotion: "reduce" });
      page.setDefaultTimeout(8500);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      const target = new URL("demo/guide.html?scene=chatsearch&theme=" + theme, process.env.EM_DEMO_URL);
      await page.route("**/*", (route) =>
        route
          .request()
          .url()
          .startsWith(target.origin + "/")
          ? route.continue()
          : route.abort(),
      );
      await page.goto(target.href);
      const modal = page.getByRole("dialog", { name: "会话搜索" });
      const field = modal.getByRole("searchbox");
      const button = page.getByRole("button", { name: "会话搜索", exact: true });
      const row = (text) => modal.getByRole("option").filter({ hasText: text });
      await row("市集备货清单").locator("mark").waitFor();
      const box = await modal.boundingBox();
      assert(Math.abs(box.x + box.width / 2 - width / 2) < 1 && Math.abs(box.y + box.height / 2 - height / 2) < 1);
      assert.equal(await modal.evaluate((el) => getComputedStyle(el).backdropFilter), "blur(20px)");
      assert(await field.evaluate((f) => f === document.activeElement));
      assert(Math.abs(box.width - width * 0.75) < 1 && Math.abs(box.height - height * 0.75) < 1);
      assert.equal(await modal.getByRole("option").count(), 5);
      assert.equal(await modal.locator(".session-search-row svg").count(), 0);
      assert.equal((await row("市集备货清单").boundingBox()).height, 56);
      assert.equal((await row("海盐卷配方").boundingBox()).height, 36);
      assert.equal(await modal.locator("mark").count(), 5);
      assert(await modal.evaluate((el) => el.clientWidth >= el.scrollWidth));
      await row("市集备货清单").click();
      const located = page.locator("[data-chat-located=true]");
      await located.filter({ hasText: "先做两盘" }).waitFor();
      if (width >= 800) {
        const [left, right] = await Promise.all([
          button.boundingBox(),
          page.locator(".sb-menu-wrap button").first().boundingBox(),
        ]);
        assert(left.x + left.width <= right.x && left.y === right.y);
        assert.equal(right.x + right.width / 2 - left.x - left.width / 2, 24);
        await button.click();
        await row("海盐卷配方").waitFor();
        assert.equal(await field.inputValue(), "");
        // Confirming a Chinese IME candidate must not open a highlighted result.
        await field.fill("菜单");
        await row("做一张周末菜单").first().locator("mark").first().waitFor();
        await field.dispatchEvent("compositionstart", { data: "caidan" });
        await field.dispatchEvent("keydown", { key: "Enter", isComposing: true, bubbles: true });
        assert(await modal.isVisible());
        await field.dispatchEvent("compositionend", { data: "菜单" });
        await field.fill("完全没有的词");
        await modal.getByText("没有找到匹配的会话").waitFor();
        await field.fill("海盐卷");
        await row("合计 16 元").waitFor();
        await field.press("ArrowDown");
        assert.match(await modal.locator('[aria-selected="true"]').innerText(), /其他不变/);
        await field.press("ArrowUp");
        await field.press("Enter");
        await located.filter({ hasText: "合计 16 元" }).waitFor();
        await button.click();
        await field.fill("海盐卷配方");
        await row("海盐卷配方").locator("mark").click();
        await page.getByText("上次用了多少黄油？", { exact: false }).first().waitFor();
        await button.click();
        // A slow, obsolete response cannot replace the newer results.
        await page.evaluate(() => {
          const api = window.electronAPI;
          const conv = new Proxy(api.conv, {
            get(target, key) {
              if (key !== "search") return target[key];
              return (id, query) => {
                if (query === "模拟延迟")
                  return new Promise((resolve) => {
                    window.finishOldSearch = () => resolve({ hits: [], unavailable: 0 });
                  });
                return target.search(id, query);
              };
            },
          });
          window.electronAPI = new Proxy(api, {
            get(target, key) {
              return key === "conv" ? conv : target[key];
            },
          });
        });
        await field.fill("模拟延迟");
        await page.waitForFunction(() => typeof window.finishOldSearch === "function");
        await field.fill("黄油");
        await row("海盐卷配方").first().locator("mark").first().waitFor();
        await page.evaluate(async () => {
          window.finishOldSearch();
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        });
        assert.equal(await modal.getByRole("option").count(), 2);
        await field.press("Escape");
        await modal.waitFor({ state: "hidden" });
        await button.click();
        await modal.getByRole("button", { name: "关闭" }).click();
        await modal.waitFor({ state: "hidden" });
        await button.click();
        await page.mouse.click(2, height - 4);
        await modal.waitFor({ state: "hidden" });
      }
      assert.deepEqual(errors, []);
      console.log("PASS chat search", theme, width);
      await page.close();
    }
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
