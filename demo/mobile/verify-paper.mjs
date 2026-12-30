// Exercise the shipped WebView and paired client together, without a device,
// account or live storage. Run after scripts/build-mibo-paper.mjs --check.
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { launchHeadless } from "../headless.mjs";
import { paperSample } from "../guide/paper.js";

const mobile = path.resolve(process.env.EM_MOBILE_REPO || path.join(import.meta.dirname, "../../../EasyMintMobile"));
const bundle = await build({
  entryPoints: [path.join(mobile, "src/mibo/paper/client.ts")],
  bundle: true,
  write: false,
  platform: "node",
  format: "esm",
});
const { PaperClient } = await import(
  "data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64")
);
const skinBundle = await build({
  stdin:{contents:'export * from "./src/theme/paper"; export * from "./src/theme/tokens";',resolveDir:mobile},
  write:false, format:"esm", platform:"node", bundle:true
});
const {withMobilePalette,lightColors,darkColors} = await import(
  "data:text/javascript;base64," + Buffer.from(skinBundle.outputFiles[0].contents).toString("base64")
);
const browser = await launchHeadless();
const errors = [];
let full = false;
let stored;
const client = new PaperClient(
  {
    async load() {
      return structuredClone(stored);
    },
    async save(next) {
      if (full) throw new Error("Test write failure");
      stored = structuredClone(next);
      return true;
    },
  },
  () => crypto.randomUUID(),
);
const rpc = paperSample(
  () => {},
  () => {},
  { notes: true, journal: true, ledger: true, library: true },
);
client.connect(async (request) => rpc(request), "test");

async function editor(section, dark = false) {
  const page = await browser.newPage({
    viewport: { width: 390, height: 790 },
    hasTouch: true,
    isMobile: true,
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(15000);
  page.on("pageerror", (error) => errors.push(error.message));
  const theme = dark ? darkColors : lightColors;
  const colors = {content: theme.content,card:theme.card,"text-primary":theme.textPrimary,
    "text-secondary":theme.textSecondary,"text-muted":theme.textMuted,"surface-alt":theme.surfaceAlt,
    "surface-hover":theme.surfaceHover,"text-inverse":theme.textInverse};
  const send = (msg) => page.evaluate((m) => window.receivePaper(m), msg);
  let unsubscribe;
  await page.exposeFunction("paperBridge", async (raw) => {
    const msg = JSON.parse(raw);
    if (msg.type === "ready") {
      unsubscribe = client.subscribe(() => {
        const view = client.view();
        void send({ type: "view", view, order: view.items.map((item) => item.id) }).catch(error => {
          if (!page.isClosed()) errors.push(error.message);
        });
      });
      await send({ type: "init", section, appearance: { dark, colors }, view: client.view() });
    } else if (msg.type === "command") {
      const reply = { type: "result", id: msg.id };
      try {
        reply.value = msg.action.type === "computer-plans" ? [{
          title:"电脑任务示例",kind:"reminder",state:"active",id:"test",revision:1,schedule:{repeat:"daily",timeZone:"Asia/Shanghai",time:"09:00"}
        }] : await client.command(msg.action);
      } catch (e) {
        reply.error = e.message;
      }
      await send(reply);
    }
  });
  await page.addInitScript(() => {
    window.ReactNativeWebView = { postMessage: window.paperBridge };
  });
  const url = pathToFileURL(path.join(mobile, "assets/mibo-pages.html"));
  await page.route("**/mibo-pages.html", async route => route.fulfill({ contentType:"text/html",
    body:withMobilePalette((await import("node:fs")).readFileSync(url,"utf8")) }));
  await page.goto(url.href);
  const root = page.locator('.pp-root[data-mobile="true"]');
  await root.waitFor();
  const button = (name) => root.getByRole("button", { name, exact: true }).first();
  const close = async () => {
    unsubscribe();
    await page.close();
  };
  return { page, root, button, close, back: () => send({ type: "back" }) };
}

try {
  await client.sync();
  async function hold(entry,selector,label,confirm=false){
    const row=entry.root.locator(selector).first();
    await row.scrollIntoViewIfNeeded();
    const box=await row.boundingBox();
    const touch=await entry.page.context().newCDPSession(entry.page);
    await touch.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[{x:box.x+22,y:box.y+box.height/2}]});
    await entry.root.locator(".life-dropdown[open]").waitFor({timeout:2000});
    await touch.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
    await touch.detach();
    await entry.button(label).tap({timeout:2500});
    await entry.root.locator(".pp-dialog[open]").waitFor({timeout:2500});
    if(confirm)await entry.root.locator(".pp-dialog").getByRole("button",{name:label,exact:true}).tap();
    else await entry.back();
    await entry.root.locator("dialog[open]").waitFor({state:"hidden"});
  }
  const first = await editor("notes");
  const beforeBlank=client.view().items.length;
  await first.button("新建笔记").tap();
  await first.root.locator(".pp-title").fill("   ");
  await first.back();
  await first.root.locator(".pp-editor").waitFor({state:"hidden"});
  assert.equal(client.view().items.length,beforeBlank);
  client.connect(undefined,"test");
  for (const way of ["background","sync"]) {
    await first.button("新建笔记").tap();
    await first.root.locator(".pp-title").fill("短暂写下的标题");
    await first.root.locator(".pp-editor .pp-sync").filter({hasText:"已存本机，待同步"}).waitFor();
    if (way==="sync") await first.button("立即同步").tap();
    else await first.page.evaluate(()=>{
      Object.defineProperty(document,"hidden",{configurable:true,value:true});
      document.dispatchEvent(new Event("visibilitychange"));
      delete document.hidden;
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await first.root.locator(".pp-title").fill("");
    await first.back();
    await first.root.locator(".pp-editor").waitFor({state:"hidden"});
    await client.sync();
    assert.equal(client.view().items.length,beforeBlank);
    assert.equal(Object.keys(stored.copies).length,beforeBlank);
  }
  client.connect(async request=>rpc(request),"test");
  await client.sync();
  await first.button("分组").tap();
  await first.button("新建分组").tap();
  await first.root.getByLabel("文件夹名称").fill("随手记");
  await first.button("保存").tap();
  await first.root.locator(".pp-empty .lucide-notebook-pen").waitFor();
  await first.button("新建笔记").tap();
  await first.root.locator(".tiptap").fill("随手记下的一句话");
  await first.root.locator(".pp-editor .pp-nav").getByRole("button",{name:"返回"}).tap();
  await first.root.locator(".pp-list-row").filter({hasText:"随手记下的一句话"}).waitFor();
  await first.button("分组").tap();
  await first.root.locator(".note-folders .note-group").filter({hasText:"随手记"}).getByText("1",{exact:true}).waitFor();
  if(process.env.EM_PAPER_SHOTS) await first.page.screenshot({path:path.join(process.env.EM_PAPER_SHOTS,"folders.png")});
  await first.button("全部笔记").tap();
  await hold(first,".pp-list-row","移到回收站");
  const beforeCount=await first.root.locator(".pp-list-row").count();
  await hold(first,".pp-list-row","移到回收站",true);
  await first.root.locator(".pp-list-row").nth(beforeCount-1).waitFor({state:"hidden"});
  await first.button("更多").tap();
  await first.button("回收站").tap();
  await first.root.locator(".pp-list-row").first().tap();
  await first.back();
  await first.root.locator(".pp-list-row").nth(beforeCount-1).waitFor();
  await first.root.locator(".pp-list-row").first().tap();
  const title = first.root.locator(".pp-title");
  await title.waitFor();
  await first.button("整理").tap();
  await first.button("点阵").tap();
  await first.button("完成").tap();
  await first.root.locator('.pp-editor[data-stationery="dots"]').waitFor();
  await first.root.locator("dialog[open]").waitFor({state:"hidden"});
  await client.sync();
  assert(Object.values(stored.copies).some(i => i.doc.stationery === "dots"));
  full = true;
  await title.fill("测试草稿");
  await first.root.locator(".pp-draft-errors").waitFor();
  await first.close();

  const second = await editor("notes", true);
  await second.root.locator(".pp-list-row").first().tap();
  assert.equal(await second.root.locator(".pp-title").inputValue(), "测试草稿");
  assert.equal(await second.root.locator(".pp-editor").getAttribute("data-stationery"), "dots");
  assert.equal(await second.root.getAttribute("data-dark"), "true");
  full = false;
  await second.root.locator(".pp-draft-errors button").first().tap();
  await second.root.locator(".pp-draft-errors").waitFor({ state: "hidden" });
  assert(Object.values(stored.copies).some((item) => item.doc.title === "测试草稿"));
  await second.button("整理").tap();
  await second.button("文件夹").tap();
  await second.root.getByRole("listbox").waitFor();
  await second.back();
  await second.root.getByRole("listbox").waitFor({ state: "hidden" });
  assert(await second.root.locator("dialog[open]").isVisible());
  await second.back();
  await second.root.locator("dialog").waitFor({ state: "hidden" });
  full = true;
  await second.button("整理").tap();
  await second.button("移到回收站").tap();
  await second.button("移到回收站").tap();
  await second.root.locator(".pp-draft-errors").waitFor();
  await second.root.locator(".pp-list-row").first().tap();
  full = false;
  await second.root.locator(".pp-title").fill("删除失败后继续编辑");
  await second.root.locator(".pp-draft-errors").waitFor({ state: "hidden" });
  await second.page.waitForFunction(() => document.querySelector(".pp-sync")?.textContent !== "保存中");
  assert(Object.values(stored.copies).some((i) => !i.doc.trashed && i.doc.title === "删除失败后继续编辑"));
  await second.close();

  const journal = await editor("journal");
  const layers = journal.root.locator(".pp-stage .pp-art > [data-layer]");
  await layers.first().waitFor();
  const count = await layers.count();
  full = true;
  await journal.button("素材").tap();
  await journal.button("票根").tap();
  await journal.root.locator(".pp-draft-errors").waitFor();
  await journal.close();
  const reopened = await editor("journal", true);
  await reopened.root.locator(".pp-stage .pp-art > [data-layer]").nth(count).waitFor();
  full = false;
  await reopened.button("重试").tap();
  await reopened.root.locator(".pp-draft-errors").waitFor({ state: "hidden" });
  assert.equal(Object.values(stored.copies).find((i) => i.doc.kind === "sheet").doc.layers.length, count + 1);
  await reopened.close();
  const capture = async (entry, name) => {
    assert(await entry.root.evaluate(e => e.scrollWidth <= e.clientWidth + 1));
    if (process.env.EM_PAPER_SHOTS) await entry.page.screenshot({path:path.join(process.env.EM_PAPER_SHOTS,name+".png")});
  };
  const ledger=await editor("ledger",true);
  await ledger.root.locator(".lg-ratio").waitFor();
  await hold(ledger,".lg-entry .lg-row","作废");
  await capture(ledger,"ledger");
  await ledger.root.locator(".lg-legend button").first().tap();
  assert.equal(await ledger.root.locator(".lg-entry").count(),2);
  await ledger.close();
  const library=await editor("library",true);
  await library.root.locator(".lib-entry").first().waitFor();
  await hold(library,".lib-entry button","移入回收站");
  await library.button("上传").tap();
  await library.button("从文件选择").waitFor();
  await capture(library,"upload");
  await library.back();
  await library.button("更多").tap();
  await library.button("回收站").waitFor();
  await capture(library,"files");
  await library.close();
  const plans=await editor("schedule");
  await plans.button("新建提醒").tap();
  await plans.page.locator("textarea").fill("周五带上相机");
  await capture(plans,"create-reminder");
  await plans.button("创建").tap();
  await plans.root.getByText("周五带上相机").waitFor();
  await plans.button("电脑端").tap();
  await plans.root.getByText("电脑任务示例").waitFor();
  await plans.close();
  const book=await editor("journal",true);
  await book.button("翻阅").tap();
  await hold(book,"[data-journal-id]","移到回收站");
  const more = book.root.locator(".life-actions").getByRole("button",{name:"更多"});
  await more.tap();
  const menu = book.root.locator(".life-dropdown[open]");
  await menu.waitFor();
  await capture(book,"menu");
  const anchor = await more.boundingBox(), box = await menu.boundingBox();
  assert(box.width < 210 && box.height < 85 && Math.abs(box.y-anchor.y-anchor.height) < 12);
  await book.back();
  await menu.waitFor({state:"hidden"});
  await book.button("新建手账").tap();
  await book.root.getByLabel("手账名称").fill("沿途小记");
  const creator=book.root.locator(".journal-creator");
  assert.equal(await creator.locator("button[data-template]").count(),10);
  await book.button("沿途车票").tap();
  await creator.locator("textarea").fill("沿着海岸线，一路坐到日落。");
  await capture(book,"book");
  await book.button("创建").tap();
  await book.root.locator(".pp-stage .pp-art > [data-layer]").first().waitFor();
  await book.root.locator(".pp-stage").getByText("沿着海岸线，一路坐到日落。").waitFor();
  await capture(book,"rail");
  await book.button("版式").tap();
  const layouts = book.root.locator(".pp-dialog[open]");
  assert.equal(await layouts.getByRole("button",{name:"海边"}).count(),0);
  await book.button("满幅横景").tap();
  const gallery=layouts.locator(".journal-layout-options"), choices=layouts.locator(".journal-scene-choice");
  const [grid,bar]=await Promise.all([gallery.boundingBox(),choices.boundingBox()]);
  assert(grid.y + grid.height <= bar.y + 1);
  assert(await layouts.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await book.button("鲜橘").tap();
  await book.button("应用版式").tap();
  await book.root.locator('.pp-stage path[fill="#F5E7C4"]').first().waitFor();
  await book.button("撤销").tap();
  await book.root.locator('.pp-stage rect[fill="#FAF1D9"]').first().waitFor();
  await book.button("新建一页").tap();
  await book.button("图文随笔").tap();
  await book.root.getByLabel("页标题").fill("看海");
  await book.button("创建").tap();
  await book.root.getByText("02 / 02").waitFor();
  await capture(book,"essay");
  await book.close();
  // A queued request attached to a deleted note cannot be opened from the editor.
  // Let the user withdraw just that request, without also confirming deletion.
  await client.sync();
  const entry = client.view().items.find(row => row.doc.kind === "note" && !row.doc.trashed);
  client.connect(undefined, "test");
  for (const text of ["提醒一", "提醒二"]) {
    await client.command({type:"submit",request:{id:crypto.randomUUID(),page:entry.id,generation:"test",
      data:{kind:"message",text}}});
  }
  await client.command({type:"edit",id:entry.id,from:entry.doc,doc:{...entry.doc,trashed:true}});
  client.connect(async request => rpc(request), "test");
  await client.sync();
  const bin = await editor("notes",true);
  await bin.button("更多").tap();
  await bin.button("回收站").tap();
  await bin.button("清空回收站").tap();
  assert(await bin.button("永久删除").isDisabled());
  await bin.button("撤回").tap();
  await bin.root.getByText("提醒一",{exact:true}).waitFor({state:"hidden"});
  assert(await bin.button("永久删除").isDisabled());
  assert.equal(client.view().pending.length,1);
  await bin.button("撤回").tap();
  await bin.root.getByText("提醒二",{exact:true}).waitFor({state:"hidden"});
  await bin.root.locator('button[aria-label="永久删除"]:enabled').waitFor();
  await bin.button("取消").tap();
  assert(client.view().items.some(row=>row.id===entry.id && row.doc.trashed));
  await bin.button("清空回收站").tap();
  client.connect(async request => {
    const response = await rpc(request);
    return request.action === "hello" ? {...response,emptyTrash:undefined} : response;
  }, "test");
  await client.sync();
  await bin.root.getByText(/主机不支持永久删除/).waitFor();
  assert.equal(await bin.button("永久删除").count(),0);
  await capture(bin,"old-host");
  await bin.root.locator("dialog header button").tap();
  client.connect(async request => rpc(request), "test");
  await client.sync();
  await bin.button("清空回收站").tap();
  await bin.button("永久删除").tap();
  await bin.button("清空回收站").waitFor({state:"hidden"});
  await bin.close();
  assert.deepEqual(errors, []);
  console.log("PASS offline phone editor: failed writes, WebView replacement, retry, layers and Back");
} finally {
  client.connect(undefined, "");
  await browser.close();
}
