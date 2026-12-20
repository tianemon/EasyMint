// Render the social card from the same offline fixtures as the website demo.
const path = require("node:path");
const { chromium } = require(
  process.env.EM_PLAYWRIGHT_MODULE || "playwright-core",
);
const base = new URL(process.env.EM_DEMO_URL || "http://127.0.0.1:8794/");
const entry = new URL("__mibo-share-cover", base);
const output =
  process.argv[2] || path.resolve(__dirname, "../docs/assets/og.jpg");
const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<style>
*{box-sizing:border-box}
html,body{margin:0;width:1200px;height:630px;overflow:hidden}
body{position:relative;font-family:system-ui,"PingFang SC",sans-serif;background:radial-gradient(ellipse at 100% 32%,#2e2740,#18181c 54%,#161619);color:#f5f3f9}
.brand{position:absolute;top:56px;left:57px;display:flex;gap:12px;align-items:center;font-size:19px;font-weight:650;color:#e9e4f2}
.brand img{width:38px;height:38px;border-radius:10px}
.lead{position:absolute;left:57px;top:175px;width:420px}
.eyebrow{font-size:14px;letter-spacing:.19em;color:#c6aafa}
h1{margin:8px 0 9px;font-size:106px;line-height:1.05;font-weight:740;letter-spacing:-.085em}
h2{margin:0;font-size:27px;letter-spacing:-.04em;line-height:1.35}
.pills{display:flex;gap:8px;margin-top:30px}
.pills span{border:1px solid #665782;border-radius:18px;color:#e3d6fb;padding:6px 12px;font-size:14px}
.card{position:absolute;left:506px;top:126px;width:640px;height:378px;overflow:hidden;border:1px solid #796792;border-radius:17px;background:#f2f2f0;box-shadow:0 26px 70px #0b071bb0}
iframe{border:0;display:block;width:900px;height:482px;transform:scale(.71);transform-origin:top left}
.strip{position:absolute;inset:auto 0 0;display:flex;justify-content:space-between;align-items:center;padding:9px 15px;background:#252033;color:#d9c9f3;font-size:13px}
.strip strong{letter-spacing:.07em;font-weight:650}
</style>
<div class="brand"><img src="assets/icon.png" alt="">EasyMint</div>
<div class="lead"><div class="eyebrow">开源 · 自部署</div><h1>MiBo</h1><h2>企业级 Personal Agent 通用底座</h2>
<div class="pills"><span>后台派单</span><span>进度回报</span><span>企业级定制</span></div></div>
<div class="card"><iframe src="demo/index.html?scene=mibo&reference=task" title="MiBo 后台任务示例" sandbox="allow-scripts allow-same-origin"></iframe><div class="strip"><strong>MiBo 工作台</strong><span>后台任务示例</span></div></div>
</html>`;
(async () => {
  const b = await chromium.launch({
    executablePath: process.env.EM_CHROME || undefined,
  });
  try {
    const p = await b.newPage({
      viewport: { width: 1200, height: 630 },
      deviceScaleFactor: 1,
      reducedMotion: "reduce",
    });
    const errors = [];
    p.on("pageerror", (error) => errors.push(error));
    await p.route(entry.href, (route) =>
      route.fulfill({ contentType: "text/html; charset=utf-8", body: html }),
    );
    await p.goto(entry.href);
    const frame = p.frameLocator("iframe");
    await frame
      .getByText(
        "Windows 工作站上「星舟」的最新验收已完成，没有阻塞发版的问题。",
        { exact: true },
      )
      .waitFor();
    await p.evaluate(async () => {
      await document.fonts.ready;
      await document.querySelector("img").decode();
    });
    await frame.locator("body").evaluate(async (el) => {
      const doc = el.ownerDocument;
      const guide = doc.querySelector(".demo-mibo-guide");
      if (guide) guide.style.display = "none";
      await doc.fonts.ready;
    });
    if (errors.length) throw errors[0];
    await p.screenshot({ path: output, type: "jpeg", quality: 92 });
    console.log("Rendered 1200 × 630 MiBo cover:", output);
  } finally {
    await b.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
