// Run with EM_TAKE pointing at the archived GuFa source frames and
// EM_CATALOG pointing at a capture of the changes and mibo scenes.
import { chromium } from "playwright-core";
import { readFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Play } from "lucide-react";
const take = process.env.EM_TAKE,
  catalog = process.env.EM_CATALOG;
const output = path.resolve(import.meta.dirname, "../docs/assets/readme");
mkdirSync(output, { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.EM_CHROME,
  headless: true,
});
try {
  const p = await browser.newPage({ viewport: { width: 1440, height: 720 } });
  const files = {
    project: path.join(take, "桌面原帧/preview.png"),
    phone: path.join(take, "手机原帧/returned.png"),
    review: path.join(catalog, "catalog-changes.png"),
    mibo: path.join(catalog, "catalog-mibo.png"),
    character: path.join(import.meta.dirname, "characters/energy.png"),
  };
  const src = (id) =>
    "data:image/png;base64," + readFileSync(files[id]).toString("base64");
  const save = async (name, quality = 91) => {
    await p.evaluate(() =>
      Promise.all([...document.images].map((im) => im.decode())),
    );
    await p.screenshot({ path: path.join(output, name + ".jpg"), quality });
  };
  await p.setContent(`<style>
 body{margin:0;background:radial-gradient(at 78% 40%,#49678f 0,#213957 50%,#0c192b 92%);overflow:hidden}
 img{display:block} .desktop{position:absolute;top:47px;left:68px;width:971px;border-radius:19px;box-shadow:0 22px 52px #0005}
 .phone{position:absolute;right:69px;top:36px;width:312px;height:620px;overflow:hidden;border:10px solid #141822;box-shadow:0 0 0 3px #a3acb6,0 24px 55px #0006;border-radius:47px}
 .phone img{width:100%;transform:translateY(-5.25%)}
 .pet{position:absolute;bottom:14px;left:802px;width:285px;filter:drop-shadow(0 9px 9px #07203540)}
 .play{position:absolute;display:flex;align-items:center;gap:17px;top:367px;left:175px;padding:19px 36px;background:#142845;color:white;font:650 36px system-ui;border-radius:60px;box-shadow:0 12px 35px #13284432}
 </style><img class="desktop" src="${src("project")}"><div class="phone"><img src="${src("phone")}"></div><img class="pet" src="${src("character")}"><div class="play">${renderToStaticMarkup(React.createElement(Play, { size: 39, fill: "#ffbe61", color: "#ffbe61" }))} 1:28</div>`);
  await save("walkthrough");
  for (const [key, x, y, w] of [
    ["project", 650, 253, 750],
    ["review", 470, 150, 776],
    ["phone", 0, 521, 1080],
    ["mibo", 298, 260, 804],
  ]) {
    await p.setViewportSize({ width: 900, height: 460 });
    const scale = 900 / w;
    await p.setContent(
      `<style>body{margin:0;overflow:hidden}img{position:absolute;left:${-x * scale}px;top:${-y * scale}px;width:${(key === "phone" ? 1080 : 1400) * scale}px}</style><img src="${src(key)}">`,
    );
    await save(key);
  }
} finally {
  await browser.close();
}
