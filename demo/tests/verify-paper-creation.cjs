// Worktree only. The demo uses the real renderer with an in-memory replica.
const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium } = require(process.env.EM_PLAYWRIGHT_MODULE || "playwright-core");

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.EM_CHROME });
  try {
    const page = await browser.newPage({ viewport: { width: 1300, height: 810 }, reducedMotion: "reduce" });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.setDefaultTimeout(6000);
    const open = (scene) =>
      page.goto(new URL("demo/guide.html?scene=" + scene + "&theme=light", process.env.EM_DEMO_URL).href);
    const root = page.locator(".pp-root"),
      editor = root.locator(".pp-editor"),
      groups = root.locator(".note-folders");
    const button = (name, scope = root) => scope.getByRole("button", { name, exact: true });
    const dialog = root.locator(".pp-dialog[open]");
    const back = () => button("返回", editor).click();
    await open("notes");
    await back();
    const rows = root.locator("[data-note-id]");
    const oldCount = await rows.count();
    for (const text of ["", "  ", "试写"]) {
      await button("新建笔记").click();
      await editor.waitFor();
      assert.equal(await page.locator(".mintbot-paper-navigation button").isVisible(), false);
      assert.equal(await rows.count(), oldCount);
      if (text) await editor.locator(".tiptap").fill(text);
      if (text === "试写") {
        await rows.nth(oldCount).waitFor();
        await editor.locator(".tiptap").fill("");
      }
      await back();
      await rows.nth(oldCount).waitFor({ state: "detached" });
      assert.equal(await rows.count(), oldCount);
    }
    for (const checkpoint of ["background", "sync"]) {
      await button("新建笔记").click();
      await editor.locator(".pp-title").fill("短暂写下的标题");
      if (checkpoint === "sync") await button("立即同步", editor).click();
      else
        await page.evaluate(() => {
          Object.defineProperty(document, "hidden", { configurable: true, value: true });
          document.dispatchEvent(new Event("visibilitychange"));
          delete document.hidden;
          document.dispatchEvent(new Event("visibilitychange"));
        });
      await editor.locator(".pp-sync").filter({ hasText: "已同步" }).waitFor();
      await editor.locator(".pp-title").fill("");
      await back();
      await rows.nth(oldCount).waitFor({ state: "detached" });
      assert.equal(await rows.count(), oldCount);
    }
    await button("分组").click();
    await button("新建分组", groups).click();
    await dialog.getByRole("textbox").fill("周六");
    await button("保存", dialog).click();
    await groups.waitFor({ state: "hidden" });
    await root.getByText("还没有笔记").waitFor();
    await root.locator(".pp-empty .lucide-notebook-pen").waitFor();
    await button("新建笔记").click();
    await editor.locator(".pp-title").fill("集市清单");
    await editor.locator(".tiptap").fill("醋和桂花糕");
    await back();
    const row = rows.filter({ hasText: "集市清单" });
    await row.waitFor();
    assert.equal(await rows.count(), 1);
    await button("分组").click();
    await button("周六", groups).click({ button: "right" });
    await button("置顶", root.locator(".life-dropdown")).click();
    await groups.locator("h2").filter({ hasText: "置顶" }).waitFor();
    await button("更多 · 周六", groups).click();
    await button("重命名").click();
    await dialog.getByRole("textbox").fill("周末");
    await button("保存", dialog).click();
    await button("周末", groups).click();
    await row.click({ button: "right" });
    await button("移动到分组").click();
    await button("未分类", groups).click();
    await row.waitFor({ state: "hidden" });
    await button("分组").click();
    await button("全部笔记", groups).click();
    // Drag over the left edge and into the drawer without releasing the note.
    const card = await row.boundingBox();
    const trigger = await button("分组").boundingBox();
    await page.mouse.move(card.x + card.width * 0.7, card.y + 22);
    await page.mouse.down();
    await page.mouse.move(trigger.x + 12, trigger.y + 16, { steps: 16 });
    await page.mouse.move(trigger.x + 14, trigger.y + 16);
    const target = await button("周末", groups).boundingBox();
    await page.mouse.move(target.x + 46, target.y + 12, { steps: 9 });
    await page.mouse.move(target.x + 66, target.y + 20, { steps: 4 });
    await groups.locator('[data-drop="true"]').waitFor();
    await page.mouse.up();
    await groups.waitFor({ state: "hidden" });
    await button("分组").click();
    await button("周末", groups).locator("small").filter({ hasText: "1" }).waitFor();
    await button("更多 · 周末", groups).click();
    await button("删除分组").click();
    await button("删除分组", dialog).click();
    await button("周末", groups).waitFor({ state: "hidden" });
    await button("未分类", groups).click();
    await row.click();
    await editor.getByText("醋和桂花糕").waitFor();

    await open("journal");
    await button("翻阅").click();
    await button("新建手账").click();
    assert.equal(await dialog.locator("[data-template]").count(), 10);
    await dialog.getByLabel("手账名称", { exact: true }).fill("一站春天");
    await dialog.locator("textarea").fill("那天在路上，遇见了一场小雨。");
    await button("沿途车票", dialog).click();
    await button("创建", dialog).click();
    const svg = root.locator(".pp-stage .pp-art");
    await svg.getByText("一站春天").waitFor();
    const picture = svg
      .locator(":scope > g[data-layer]")
      .filter({ has: page.locator("clipPath") })
      .first();
    const frame = await picture.getAttribute("transform");
    await picture.click();
    await button("编辑").click();
    const photo = path.resolve(__dirname, "../../assets/visual-photos/architecture.webp");
    await dialog.locator('input[type="file"]').setInputFiles(photo);
    await dialog.locator(".pp-prop-preview image").waitFor();
    await button("完成", dialog).click();
    const image = svg
      .locator(":scope > g[data-layer]")
      .filter({ has: page.locator("image") })
      .first();
    await image.waitFor();
    assert.equal(await image.getAttribute("transform"), frame);
    // The offline guide prevents navigation. Decode the real PNG before it discards the link.
    await page.evaluate(() => {
      document.addEventListener(
        "click",
        async (e) => {
          const link = e.target.closest("a[download]");
          if (!link) return;
          const frame = new Image();
          frame.src = link.href;
          await frame.decode();
          window.exportedPage = [link.download, frame.naturalWidth, frame.naturalHeight];
        },
        true,
      );
    });
    await button("保存高清 PNG").click();
    await page.waitForFunction(() => window.exportedPage);
    assert.deepEqual(await page.evaluate(() => window.exportedPage), ["一站春天.png", 2160, 2880]);
    await page.keyboard.press("Escape");
    await button("撤销").click();
    await picture.waitFor();
    assert.equal(await svg.locator("image").count(), 0);
    await button("版式").click();
    assert.equal(await button("海边", dialog).count(), 0);
    assert.equal(await button("鲜橘", dialog).count(), 0);
    await button("图文随笔", dialog).click();
    await button("鲜橘", dialog).click();
    await button("应用版式", dialog).click();
    await svg.locator('path[fill="#F5E7C4"]').first().waitFor();
    await button("版式").click();
    assert.equal(await button("鲜橘", dialog).getAttribute("aria-pressed"), "true");
    await button("关闭", dialog).click();
    await button("撤销").click();
    await svg.locator('rect[fill="#FAF1D9"]').first().waitFor();
    await button("新建一页").click();
    await button("夜幕放映", dialog).click();
    await dialog.locator('input[type="file"]').setInputFiles(photo);
    await dialog.locator(".journal-live image").waitFor();
    await button("创建", dialog).click();
    await root.getByText("02 / 02").waitFor();
    await svg.locator("image").waitFor();
    const uri = await svg.locator("image").getAttribute("href");
    assert.ok(uri.startsWith("data:image/webp"));
    await button("版式").click();
    await dialog.getByText(/换版式时保留/).waitFor();
    assert.equal(await button("海边", dialog).count(), 0);
    await button("花草图鉴", dialog).click();
    await svg.locator('rect[fill="#FAF6E8"]').first().waitFor();
    assert.ok((await svg.locator("image").getAttribute("href")) === uri);
    await button("撤销").click();
    await svg.locator('rect[fill="#172234"]').first().waitFor();
    assert.ok((await svg.locator("image").getAttribute("href")) === uri);
    await button("新建一页").click();
    await button("关闭", dialog).click();
    await root.getByText("02 / 02").waitFor();
    assert.deepEqual(errors, []);
    console.log("PASS note drafts, groups, drag, journal templates, photos, export and undo");
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
