const { chromium } = require(process.env.EM_PLAYWRIGHT_MODULE || "playwright-core");
const assert = require("node:assert/strict");

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.EM_CHROME, headless: true });
  const base = process.env.EM_DEMO_URL;
  try {
    for (const [width, theme] of [
      [1280, "light"],
      [400, "dark"],
    ]) {
      const page = await browser.newPage({ viewport: { width, height: 850 }, reducedMotion: "reduce" });
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.setDefaultTimeout(10000);
      const button = (root, label) => root.getByRole("button", { name: label, exact: true });
      const open = (scene) => page.goto(new URL("demo/guide.html?scene=" + scene + "&theme=" + theme, base).href);
      await open("dispatch");
      const toolbar = page.locator(".mintbot-header");
      await button(toolbar, "更多").focus();
      await page.keyboard.press("Enter");
      const grid = page.locator(".mibo-more-grid");
      await grid.waitFor();
      assert.equal(await grid.locator("button").count(), 2);
      await button(grid, "手账").hover();
      const box = await grid.boundingBox();
      assert(box.x >= 0 && box.x + box.width <= width);
      await page.keyboard.press("Escape");
      await grid.waitFor({ state: "hidden" });
      assert(await button(toolbar, "更多").evaluate((b) => document.activeElement === b));
      await button(toolbar, "更多").click();
      await button(grid, "笔记").click();
      await page.locator(".pp-list-row").first().click();
      const editor = page.locator(".pp-editor");
      const task = editor.locator('input[type="checkbox"]').nth(1);
      await task.check();
      await button(editor, "交给 MiBo").click();
      const modal = page.locator("dialog[open]");
      await button(modal, "提醒我").click();
      await modal.locator("textarea").fill("记得带纸袋");
      await button(modal, "提交").click();
      await modal.getByText("已安排", { exact: true }).waitFor();
      await button(modal, "关闭").click();
      await button(toolbar, "返回").click();
      await button(page.locator(".pp-list .pp-nav"), "新建笔记").click();
      await editor.locator(".pp-title").fill("明天的计划");
      await editor.locator(".tiptap").click();
      await page.keyboard.insertText("去菜市场买花");
      await button(editor, "加粗").click();
      await page.keyboard.insertText("和面粉");
      assert.equal(await editor.locator(".tiptap").textContent(), "去菜市场买花和面粉");
      assert.equal(await editor.locator(".tiptap strong").innerText(), "和面粉");
      await page.keyboard.down("Shift");
      await page.keyboard.press("ArrowLeft");
      await page.keyboard.press("ArrowLeft");
      await page.keyboard.up("Shift");
      await button(editor, "交给 MiBo").click();
      assert.equal(await modal.locator("textarea").inputValue(), "面粉");
      await button(modal, "关闭").click();
      await editor.locator(".tiptap").click();
      await button(editor, "待办清单").click();
      await editor.locator('li[data-checked="false"]').waitFor();
      await button(toolbar, "返回").click();
      await page.locator(".pp-list-row").filter({ hasText: "明天的计划" }).click();
      assert((await editor.innerText()).includes("去菜市场买花"));
      await open("journal");
      const stage = page.locator(".pp-stage");
      await stage.waitFor();
      const layers = stage.locator(".pp-art > [data-layer]");
      const count = await layers.count();
      const flower = layers.nth(3);
      const position = await flower.getAttribute("transform");
      // A tap opens the layer toolbar, resizing the stage without editing the page.
      await flower.click({ delay: 100 });
      await button(page, "编辑").waitFor();
      assert.equal(await flower.getAttribute("transform"), position);
      assert(await button(page, "撤销").isDisabled());
      const flowerBox = await flower.boundingBox();
      const x = flowerBox.x + flowerBox.width / 2;
      const y = flowerBox.y + flowerBox.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x - 48, y + 21, { steps: 6 });
      await page.mouse.up();
      const moved = await flower.boundingBox();
      assert(Math.abs(moved.x - flowerBox.x + 48) < 1 && Math.abs(moved.y - flowerBox.y - 21) < 1);
      await button(page, "撤销").click();
      assert.equal(await flower.getAttribute("transform"), position);
      await button(page, "试贴").first().click();
      await button(page, "贴上").click();
      assert.equal(await layers.count(), count + 1);
      await button(page, "撤销").click();
      assert.equal(await layers.count(), count);
      await button(page, "重做").click();
      assert.equal(await layers.count(), count + 1);
      await button(page, "素材").click();
      await button(modal, "票根").click();
      await button(page, "编辑").click();
      await modal.locator("textarea").fill("19:50");
      await button(modal, "完成").click();
      await stage.getByText("19:50").waitFor();
      await button(page, "给 MiBo 留言").click();
      const paper = await stage.locator("svg.pp-art").boundingBox();
      await page.mouse.move(paper.x + 12, paper.y + 16);
      await page.mouse.down();
      await page.mouse.move(paper.x + paper.width * 0.32, paper.y + paper.height * 0.27, { steps: 5 });
      const outline = await stage.locator("g[data-helper] > rect").boundingBox();
      assert(outline.width > 35 && outline.height > 35);
      await page.mouse.up();
      await modal.locator("textarea").fill("这里加一枚小太阳");
      await button(modal, "完成").click();
      await button(modal, "请 MiBo 绘制").click();
      await button(page, "试贴").first().waitFor();
      assert.equal(await page.locator(".pp-root").evaluate((el) => el.scrollWidth > el.clientWidth), false);
      assert.deepEqual(errors, []);
      await page.close();
    }
    console.log("PASS MiBo more grid, notes, checklist, reminder, journal edits, annotated proof and undo");
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
