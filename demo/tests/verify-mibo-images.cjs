const assert = require("node:assert/strict");
const { chromium } = require(process.env.EM_PLAYWRIGHT_MODULE || "playwright-core");
(async () => {
  const base = process.env.EM_DEMO_URL;
  const { desktop, rendererRef = desktop } = await fetch(new URL("demo/sources.json", base)).then((res) => res.json());
  if (!process.env.EM_TEST_IMAGE_MODELS && ["v1.10.2", "v1.10.3", "v1.10.4","v1.11.0"].includes(desktop)) return;
  const browser = await chromium.launch({ executablePath: process.env.EM_CHROME });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(7000);
    page.on("pageerror", (e) => console.error(e.message));
    await page.goto(new URL("demo/guide.html?scene=dispatch&sample=image", base).href);
    await page.locator("canvas.generation-dots").waitFor();
    const photo = page.locator('button[aria-label^="mibo-image-"] img');
    await photo.waitFor();
    assert.equal(await page.locator("canvas.generation-dots").count(), 0);
    assert.equal(await page.locator(".mibo-delivery-card").count(), 0);
    await photo.click();
    if (rendererRef === "v1.11.1" && !process.env.EM_TEST_IMAGE_MODELS) {
      await page.locator("[role=dialog] img.em-asset-image").waitFor();
    } else {
      const viewer = page.locator('[role="dialog"].modal-overlay');
      await viewer.locator("img").waitFor();
      const dimensions = await viewer.evaluate(el => ({
        width: el.clientWidth, height: el.clientHeight,
        viewportWidth: window.innerWidth, viewportHeight: window.innerHeight,
        backdrop: getComputedStyle(el).backdropFilter,
      }));
      assert.equal(dimensions.width, dimensions.viewportWidth);
      assert.equal(dimensions.height, dimensions.viewportHeight);
      assert.notEqual(dimensions.backdrop, "none");
      await viewer.getByRole("button", { name: "保存", exact: true }).waitFor();
      assert.equal(await page.locator(".mibo-delivery-preview").count(), 0);
    }
    await page.keyboard.press("Escape");
    await page.locator('[role="dialog"]').waitFor({state:"hidden"});
    const button=name=>page.getByRole("button",{name,exact:true}).first();
    const states=new Set();
    for(let i=0;i<3;i++){
      const theme=button("切换主题");
      states.add(await theme.locator("svg").getAttribute("class"));
      await theme.click();
      await page.waitForTimeout(350);
    }
    assert.equal(states.size,3);
    await button("设置").locator("svg.lucide-settings").waitFor();
    assert.equal(await page.locator(".sb-foot .sb-seg-control").count(),0);
    for(const name of ["任务","运行","问题"]) assert.equal(await page.locator(".sb-foot").getByRole("button",{name,exact:true}).count(),0);
    await button("工具箱").locator("svg.lucide-layout-grid").waitFor();
    await button("工具箱").click();
    await page.getByRole("button",{name:/定时任务/}).click();
    await button("新建计划").click();
    await page.locator('label[for="schedule-kind"]').click();
    assert.equal(await page.getByRole("listbox").count(),0);
    await page.fill("#schedule-name","示例计划");
    await page.fill("#schedule-description","检查进度");
    await button("创建").click();
    await page.getByText("示例计划",{exact:true}).waitFor();
    await page.keyboard.press("Escape");
    for (const name of ["设置", "MiBo", "模型与工具"])
      await page.getByRole("button", { name, exact: true }).first().click();
    const hostKey=page.locator("#mintbot-host-key-tavily");
    await hostKey.waitFor();
    assert.equal(await hostKey.getAttribute("placeholder"),"•".repeat(29));
    assert.equal(await hostKey.inputValue(),"");
    assert.equal(await page.locator("#mintbot-host-key-tavily + button").count(),0);
    await page.getByRole("button",{name:"Tavily API Key 的存储位置"}).click();
    await page.getByText(/密钥保存在当前 MiBo 主机/).filter({visible:true}).first().waitFor();
    const provider = page.getByLabel("默认生图供应商").first();
    await provider.waitFor();
    const card=page.locator(".mibo-tool-group").filter({has:page.getByRole("heading",{name:"图像生成",exact:true})});
    // The input palette and group fill must not change with the presence of a model picker.
    const fill=locator=>locator.evaluate(el=>getComputedStyle(el).backgroundColor);
    const imageToggle=card.getByRole("switch");
    const groupFill=await fill(card);
    assert.equal(await fill(provider),await fill(page.locator("#mintbot-host-key-tavily")));
    await imageToggle.click();
    await provider.waitFor({state:"hidden"});
    assert.equal(await fill(card),groupFill);
    await imageToggle.click();
    await provider.waitFor();
    assert.equal(await fill(card),groupFill);
    await card.getByRole("button",{name:"从 EasyMint 导入"}).click();
    await card.getByRole("button",{name:"确认导入"}).click();
    await card.getByText("已添加，未启用").waitFor();
    assert.match(await provider.innerText(),/选择生图供应商/);
    await card.getByRole("button",{name:"从 EasyMint 导入"}).click();
    await card.getByText("没有可新增的兼容配置").waitFor();
    await provider.click();
    assert.equal(await page.getByRole("option",{name:/示例生图/}).count(),1);
    await page.getByRole("option",{name:/示例生图/}).first().click();
    assert.match(await provider.innerText(),/示例生图/);
    assert.deepEqual(await page.locator(".mibo-tool-heading h3").allTextContents(),["模型供应商","图像生成","联网服务"]);
    await page.getByRole("button",{name:"本机语音",exact:true}).first().click();
    const voice=page.locator("#mibo-live-voice");
    for (const suffix of ["api","workspace","key","voice"]) {
      const id="mibo-live-"+suffix;
      await page.locator('label[for="'+id+'"]').click();
      assert.equal(await page.locator("#"+id).evaluate(el=>el===document.activeElement||el.getAttribute("aria-expanded")==="true"),false);
    }
    await voice.click();
    const selected=await voice.innerText();
    const preview=name=>page.getByRole("button",{name,exact:true});
    assert.equal(await page.getByRole("button",{name:/^试听 /}).count(),9);
    const sample=page.waitForResponse(r=>r.url().includes("qwen-zhixia") && r.ok());
    await preview("试听 知夏").click();
    await sample;
    await preview("停止试听 知夏").click();
    assert.equal(await voice.innerText(),selected);
    await preview("试听 知夏").waitFor();
    await page.keyboard.press("Escape");
    await page.locator("#mibo-live-api").click();
    await page.getByRole("option",{name:/GPT-Live-1.2/}).click();
    await voice.click();
    await preview("试听 Bailin").click();
    await preview("停止试听 Bailin").waitFor();
    assert.equal(await page.getByRole("listbox").count(),1);
    console.log("PASS MiBo image generation, optional import, settings groups and voice previews");
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
