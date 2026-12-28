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
  const send = (msg) => page.evaluate((m) => window.receivePaper(m), msg);
  let unsubscribe;
  await page.exposeFunction("paperBridge", async (raw) => {
    const msg = JSON.parse(raw);
    if (msg.type === "ready") {
      unsubscribe = client.subscribe(() => {
        const view = client.view();
        void send({ type: "view", view, order: view.items.map((item) => item.id) });
      });
      await send({ type: "init", section, appearance: { dark, colors: {} }, view: client.view() });
    } else if (msg.type === "command") {
      const reply = { type: "result", id: msg.id };
      try {
        reply.value = await client.command(msg.action);
      } catch (e) {
        reply.error = e.message;
      }
      await send(reply);
    }
  });
  await page.addInitScript(() => {
    window.ReactNativeWebView = { postMessage: window.paperBridge };
  });
  await page.goto(pathToFileURL(path.join(mobile, "assets/mibo-pages.html")).href);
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
  const first = await editor("notes");
  await first.root.locator(".pp-list-row").first().tap();
  const title = first.root.locator(".pp-title");
  await title.waitFor();
  full = true;
  await title.fill("测试草稿");
  await first.root.locator(".pp-draft-errors").waitFor();
  await first.close();

  const second = await editor("notes", true);
  await second.root.locator(".pp-list-row").first().tap();
  assert.equal(await second.root.locator(".pp-title").inputValue(), "测试草稿");
  full = false;
  await second.button("重试").tap();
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
  assert.deepEqual(errors, []);
  console.log("PASS offline phone editor: failed writes, WebView replacement, retry, layers and Back");
} finally {
  client.connect(undefined, "");
  await browser.close();
}
