// Render the README cover from complete, archived product frames.
import { chromium } from "playwright-core";
import { readFileSync, mkdirSync } from "node:fs";
import path from "node:path";

const take = process.env.EM_TAKE;
if (!take) throw Error("Set EM_TAKE to the archived GuFa engineering directory.");
const output = path.resolve(import.meta.dirname, "../docs/assets/readme");
mkdirSync(output, { recursive: true });
const files = {
  desktop: path.join(take, "桌面原帧/tools.png"),
  phone: path.join(take, "手机原帧/fixed.png"),
  character: path.join(import.meta.dirname, "characters/energy.png"),
  mark: path.join(import.meta.dirname, "../assets/icon/M-标志-黑.svg"),
};
const src = (id) =>
  "data:image/" + (id === "mark" ? "svg+xml" : "png") + ";base64," +
  readFileSync(files[id]).toString("base64");

const browser = await chromium.launch({
  executablePath: process.env.EM_CHROME,
  headless: true,
});
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 810 } });
  await page.setContent(`<!doctype html><html><head><style>
  *{box-sizing:border-box}
  html,body{margin:0;width:100%;height:100%;overflow:hidden;}
  body{font-family:system-ui,"PingFang SC",sans-serif;
    background:radial-gradient(ellipse at 78% 55%,#dcebef 0,transparent 64%),
      linear-gradient(130deg,#fffaf2 0%,#eaf4f5 57%,#dbe9f3 100%);color:#142845}
  img{display:block}
  .brand{position:absolute;left:72px;top:48px;display:flex;align-items:center;gap:19px;
    font-size:58px;line-height:1;font-weight:730;letter-spacing:-2.4px}
  .brand img{width:48px;height:48px;object-fit:contain}
  .accent{position:absolute;top:121px;left:74px;width:86px;height:6px;border-radius:4px;background:#e6a54e}
  .desktop{position:absolute;left:62px;top:173px;width:975px;height:574px;border-radius:20px;
    box-shadow:0 27px 52px #253b5133;overflow:hidden;background:#eaeae7}
  .desktop img{position:absolute;width:1495px;height:auto;left:-418px;top:-21px}
  .phone{position:absolute;right:59px;top:104px;width:310px;height:628px;overflow:hidden;
    border:8px solid #172434;border-radius:43px;
    box-shadow:0 0 0 2px #6c849a,0 23px 54px #172b4140;background:#f5f7f9}
  .phone img{width:100%;height:auto}
  .pet{position:absolute;right:321px;bottom:8px;width:156px;filter:drop-shadow(0 9px 9px #182c3d26)}
  </style></head><body>
  <div class="brand"><img src="${src("mark")}" alt=""/>EasyMint <span style="color:#506b82;font-weight:580">· MiBo</span></div>
  <div class="accent"></div>
  <div class="desktop"><img src="${src("desktop")}" alt="Mint project development and delivery"/></div>
  <div class="phone"><img src="${src("phone")}" alt="GuFa result on Android"/></div>
  <img class="pet" src="${src("character")}" alt="MiBo"/>
  </body></html>`);
  await page.evaluate(() => Promise.all([...document.images].map(img => img.decode())));
  await page.screenshot({ path: path.join(output, "walkthrough.jpg"), quality: 94 });
} finally {
  await browser.close();
}
