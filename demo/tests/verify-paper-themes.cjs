const assert = require("node:assert/strict");
const { chromium } = require(process.env.EM_PLAYWRIGHT_MODULE || "playwright-core");

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.EM_CHROME });
  try {
    const page = await browser.newPage({
      viewport: { width: 1140, height: 840 },
      reducedMotion: "reduce",
      acceptDownloads: true,
    });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.setDefaultTimeout(8500);
    const open = (scene) =>
      page.goto(new URL("demo/guide.html?scene=" + scene + "&theme=light", process.env.EM_DEMO_URL).href);
    const root = page.locator(".pp-root");
    const btn = (name, inView = root) => inView.getByRole("button", { name, exact: true });
    const beside = async (left, right) => {
      const a = await root.locator(left).first().boundingBox();
      const b = await root.locator(right).first().boundingBox();
      assert(a.x + a.width <= b.x + 1 && a.y < b.y + b.height && b.y < a.y + a.height, left + " beside " + right);
    };
    await page.addInitScript(() => localStorage.setItem("mibo.paper.appearance.v1", JSON.stringify({look:"cream",mode:"dark"})));
    const followsHost = async () => {
      await root.waitFor();
      assert.equal(await btn("外观主题").count(), 0);
      assert.equal(await root.getAttribute("data-dark"), "false");
      assert(await root.evaluate(el => {
        const local = getComputedStyle(el);
        return local.getPropertyValue("--pp-bg").trim() === getComputedStyle(document.documentElement).getPropertyValue("--color-content").trim();
      }));
    };
    await open("notes");
    await root.locator(".pp-editor").waitFor();
    await root.locator(".life-cover img").waitFor();
    await beside(".pp-list", ".pp-editor");
    await followsHost();
    await btn("整理").click();
    await btn("方格").click();
    await btn("完成").click();
    await root.locator('.pp-editor[data-stationery="grid"]').waitFor();
    assert((await root.locator(".pp-body").evaluate(el=>getComputedStyle(el).backgroundImage)).includes('linear-gradient'));
    const cover = await root.locator(".life-cover img").boundingBox();
    assert(cover.height > 40 && cover.width <= cover.height * 1.2);
    // Paging the toolbar must preserve both selection and formatting target.
    const format = root.getByRole("toolbar", { name: "格式" });
    const firstLine = root.locator(".pp-editor .tiptap p").first();
    await firstLine.click();
    // Wait for the editor to receive the browser's batched selectionchange.
    await page.evaluate(() => {
      document.addEventListener("selectionchange", () => (window.selectedText = window.getSelection().toString()));
    });
    for (let i = 0; i < 3; i++) await page.keyboard.press("Shift+ArrowLeft");
    await page.waitForFunction(() => window.selectedText?.length === 3);
    const selected = await page.evaluate(() => window.selectedText);
    await btn("更多格式工具").click();
    await page.waitForFunction(() => document.querySelector(".pp-editor [role=toolbar]").scrollLeft > 0);
    assert.equal(await page.evaluate(() => window.getSelection().toString()), selected);
    await btn("下划线", format).click();
    assert.equal(await firstLine.locator("u").innerText(), selected);
    await btn("返回",root.locator(".pp-editor")).click();
    await beside(".pp-list .life-heading", ".pp-list .life-dock");
    await btn("未完成").click();
    assert.equal(await root.locator(".pp-list-row").count(), 1);
    await btn("旅行").click();
    await root.locator(".pp-list-row").filter({ hasText: "沿海公路" }).waitFor();
    await btn("全部").click();
    await root.getByRole("textbox", {name:"搜索",exact:true}).click();
    await root.locator(".pp-search input").fill("橘子茶");
    assert.equal(await root.locator(".pp-list-row").count(), 1);
    await root.locator(".pp-search input").fill("");
    await open("ledger");
    await followsHost();
    await root.locator(".lg-ratio").waitFor();
    await beside(".lg-total", ".lg-entry");
    await beside(".lg-page > .life-heading", ".lg-page > .life-dock");
    await btn("隐藏金额").click();
    assert(!(await root.innerText()).includes("228"));
    assert(await btn("导出月报图片").isDisabled());
    await btn("显示金额").click();
    await btn("展开月报").click();
    await btn("环形").click();
    await root.locator(".lg-pie").waitFor();
    await beside(".lg-expanded .lg-total", ".lg-expanded .lg-days");
    await root.locator(".lg-expanded .lg-cats button").first().click();
    assert.equal(await root.locator(".lg-entry").count(), 2);
    await btn("查看全部").click();
    await btn("展开月报").click();
    await btn("折线").click();
    await root.locator(".lg-wave").waitFor();
    // The website intentionally intercepts anchor navigation. Check the actual
    // export Blob on that boundary without enabling downloads from a public demo.
    await page.evaluate(() => {
      document.addEventListener(
        "click",
        (event) => {
          const anchor = event.target.closest?.("a[download]");
          if (!anchor?.href.startsWith("blob:")) return;
          const image = new Image();
          image.onload = () => {
            window.lastReport = { name: anchor.download, width: image.naturalWidth, height: image.naturalHeight };
          };
          image.src = anchor.href;
        },
        true,
      );
    });
    await btn("导出月报图片").click();
    await page.waitForFunction(() => window.lastReport?.width);
    const file = await page.evaluate(() => window.lastReport);
    assert.match(file.name, /MiBo-\d{4}-\d{2}-CNY\.png/);
    assert.equal(file.width, 1080);
    assert(file.height > 1000);
    const bar = await root.locator(".lg-report-head").boundingBox();
    await page.mouse.move(bar.x + bar.width / 2, bar.y + 20);
    await page.mouse.down();
    await page.mouse.move(bar.x + bar.width / 2, bar.y + 120, { steps: 6 });
    await page.mouse.up();
    await root.locator(".lg-expanded").waitFor({ state: "hidden" });
    await open("journal");
    await followsHost();
    await root.locator(".pp-stage").waitFor();
    await beside(".pp-stage", ".journal-actions");
    const layers = root.locator(".pp-stage .pp-art > [data-layer]");
    const count = await layers.count();
    await btn("版式").click();
    assert.equal(await root.locator("dialog[open] small:visible").count(), 0);
    await btn("留白相纸").click();
    await btn("应用版式").click();
    await root.locator(".pp-stage .pp-art > [data-layer]").nth(count).waitFor();
    assert((await layers.count()) > count);
    await btn("撤销").click();
    assert.equal(await layers.count(), count);
    await btn("创作台").click();
    assert.equal(await root.locator(".journal-studio small:visible").count(), 0);
    await root.locator(".journal-idea").first().click();
    assert.match(await root.locator("dialog[open] textarea").inputValue(), /暖色水粉/);
    await btn("关闭", root.locator("dialog[open]")).click();
    await btn("下一个").click();
    await root.locator(".pp-stage").getByText("橘子茶").waitFor();
    await page.setViewportSize({ width: 390, height: 730 });
    const stage = await root.locator(".pp-stage").boundingBox();
    const tools = await root.locator(".journal-actions").boundingBox();
    assert(stage.y + stage.height <= tools.y);
    await page.evaluate(()=> document.documentElement.dataset.theme="dark");
    await page.locator('.pp-root[data-dark="true"]').waitFor();
    assert(await root.evaluate((el) => el.clientWidth + 1 >= el.scrollWidth));
    assert.deepEqual(errors, []);
    console.log("PASS notebook covers, shared host colors and individual note stationery, report, export, page layout and studio");
    await page.close();
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
