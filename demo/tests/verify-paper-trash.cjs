const assert = require("node:assert/strict");
const {chromium} = require(process.env.EM_PLAYWRIGHT_MODULE || 'playwright-core');

(async () => {
 const browser = await chromium.launch({executablePath:process.env.EM_CHROME});
 try {
  const page = await browser.newPage({viewport:{width:1150,height:820},reducedMotion:"reduce"});
  const root = page.locator(".pp-root"), dialog = root.locator("dialog[open]");
  const click = (name, parent = root) => parent.getByRole("button",{name,exact:true}).first().click();
  const open = async scene => {
    await page.goto(new URL("demo/guide.html?scene="+scene+"&theme=dark",process.env.EM_DEMO_URL).href);
    await root.waitFor();
  };
  page.setDefaultTimeout(6500);
  async function empty() {
    await click("清空回收站");
    await click("取消",dialog);
    await click("清空回收站");
    await click("永久删除",dialog);
    await dialog.waitFor({state:'hidden'});
    await root.getByRole("button",{name:"清空回收站"}).waitFor({state:"hidden"});
  }
  await open("notes");
  const context=async selector=>{
    await root.locator(selector).first().click({button:"right"});
    await root.locator(".life-dropdown[open]").waitFor();
  };
  await context(".pp-list-row");
  await click("移到回收站",dialog);
  await click("移到回收站",dialog);
  await click("更多",root.locator(".pp-list"));
  await click("回收站",dialog);
  await empty();
  await open("journal");
  await click("翻阅");
  await context("[data-journal-id]");
  await click("移到回收站",dialog);
  await click("取消",dialog);
  await context("[data-journal-id]");
  await click("移到回收站",dialog);
  await click("移到回收站",dialog);
  const header = root.locator(".life-heading");
  await click("更多",header);
  const trigger = header.getByRole("button",{name:"更多",exact:true});
  const anchor = await trigger.boundingBox();
  const menu = await dialog.boundingBox();
  assert(menu.width < 220 && menu.height < 90 && Math.abs(menu.x+menu.width-anchor.x-anchor.width)<10);
  await page.keyboard.press("Escape");
  await dialog.waitFor({state:"hidden"});
  await click("更多",header);
  await page.mouse.click(8,8);
  await dialog.waitFor({state:"hidden"});
  await click("更多",header);
  await click("回收站",dialog);
  await empty();
  await open("library");
  await context(".lib-entry button");
  await click("移入回收站",dialog);
  await click("移入回收站",dialog);
  await click("更多");
  await click("回收站",dialog);
  await empty();
  assert.equal(await root.locator(".lib-entry").count(),0);
  await open("ledger");
  await context(".lg-entry .lg-row");
  await click("作废",dialog);
  await click("作废",dialog);
  await root.locator(".lg-entry").nth(2).waitFor({state:"hidden"});
  assert.equal(await root.locator(".lg-entry").count(),2);
  console.log("PASS all recycle confirmations, cancel and clear with isolated fixtures");
 } finally {await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
