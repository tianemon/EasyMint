const assert = require("node:assert/strict");
const { chromium } = require(process.env.EM_PLAYWRIGHT_MODULE || "playwright-core");
(async () => {
  const base = process.env.EM_DEMO_URL || "http://127.0.0.1:8794/";
  const { desktop, rendererRef = desktop } = await fetch(new URL("demo/sources.json", base)).then((r) => r.json());
  if (!process.env.EM_TEST_IMAGE_MODELS && ["v1.10.2", "v1.10.3", "v1.10.4"].includes(desktop)) {
    console.log("SKIP image provider settings on the previous public renderer");
    return;
  }
  const browser = await chromium.launch({ executablePath: process.env.EM_CHROME });
  try {
    for (const width of [900, 390]) {
      const page = await browser.newPage({
        viewport: { width, height: 820 },
        colorScheme: width === 390 ? "dark" : "light",
      });
      page.setDefaultTimeout(4500);
      page.on("pageerror", (e) => console.error(e.message));
      await page.route("**/*", (route) =>
        new URL(route.request().url()).origin === new URL(base).origin ? route.continue() : route.abort(),
      );
      const checkFlat = async () => {
        const outlined = await page
          .locator(
            ".em-flat-settings :is(.em-input,.em-select-trigger,button:focus-visible), [role=listbox], [role=menu], .em-flat-menu :focus-visible",
          )
          .evaluateAll((nodes) =>
            nodes
              .filter((el) => {
                const s = getComputedStyle(el);
                return (
                  ["Top", "Left", "Right", "Bottom"].some((side) => parseFloat(s["border" + side + "Width"]) > 0) ||
                  (s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0) ||
                  (el.matches(":focus-visible") && s.boxShadow !== "none")
                );
              })
              .map((el) => [
                el.className,
                getComputedStyle(el).border,
                getComputedStyle(el).outline,
                getComputedStyle(el).boxShadow,
              ]),
          );
        assert.deepEqual(outlined, [], "fields and menus are borderless, including keyboard focus");
      };
      const headings = ["全局思考等级", "默认权限模式"];
      await page.goto(new URL("demo/index.html?scene=window&reference=chat-settings", base).href);
      await page.evaluate(
        (theme) => {
          document.documentElement.dataset.theme = theme;
        },
        width === 390 ? "dark" : "light",
      );
      for (const name of headings) {
        const section = page.getByRole("heading", { name, exact: true }).locator("..");
        await section.locator(".em-select-trigger").click();
        await page.getByRole("listbox").waitFor();
        await checkFlat();
        await page.keyboard.press("Escape");
      }
      await page.goto(new URL("demo/index.html?scene=window&reference=image-models", base).href);
      const toggle = page.getByRole("switch", { name: "在对话中开启图像生成" });
      const btn = (name) => page.getByRole("button", { name, exact: true });
      try {
        await toggle.waitFor();
        await page.evaluate(
          (theme) => {
            document.documentElement.dataset.theme = theme;
          },
          width === 390 ? "dark" : "light",
        );
        const example = page.getByText("例如：帮我生成一张海边日落的壁纸。", { exact: true });
        assert.ok(
          await example.evaluate((el) => {
            const style = getComputedStyle(el);
            const label = el.previousElementSibling;
            return (
              parseFloat(style.fontSize) < parseFloat(getComputedStyle(label).fontSize) &&
              parseFloat(style.borderRadius) >= el.offsetHeight / 2 &&
              el.scrollWidth <= el.clientWidth &&
              style.backgroundColor !== "rgba(0, 0, 0, 0)"
            );
          }),
          "example uses a smaller font and a shaded pill",
        );
        const content = await page.locator("body").innerText();
        const positions = ["API 供应商", "在对话中开启图像生成", "模型能力增强", "原生自动模型"].map((title) =>
          content.indexOf(title),
        );
        assert.ok(
          positions.every((pos, i) => pos >= 0 && (!i || pos > positions[i - 1])),
          "model settings order",
        );
        await toggle.click();
        for (const title of headings) assert.equal(await page.getByRole("heading", { name: title }).count(), 0);
        await page.getByText("生图通用提示词", { exact: true }).waitFor();
        const presets = page.getByText("生图通用提示词", { exact: true }).locator("..").locator("..");
        const action = (name) => presets.getByRole("button", { name, exact: true });
        for (const title of ["水彩", "黑白"]) {
          await action("添加提示词").click();
          await presets.getByPlaceholder("标题").fill(title);
          await checkFlat();
          await presets.getByPlaceholder("提示词").fill(title + "画，留白");
          await action("保存").click();
          await action("设为默认 · " + title).waitFor();
        }
        await action("设为默认 · 水彩").click();
        await action("取消默认 · 水彩").waitFor();
        await action("设为默认 · 黑白").click();
        await action("设为默认 · 水彩").waitFor();
        await action("编辑 · 黑白").click();
        await presets.getByPlaceholder("标题").fill("素描");
        await action("保存").click();
        await action("取消默认 · 素描").waitFor();
        await action("删除 · 水彩").click();
        await action("确认删除").click();
        await presets.getByText("水彩", { exact: true }).waitFor({ state: "hidden" });
        await btn("添加供应商").click();
        const provider = btn("默认生图供应商");
        const modelPicker = btn("图像生成模型");
        const url = page.getByLabel("API 地址", { exact: true });
        assert.equal(await url.inputValue(), "https://api.openai.com/v1");
        await page.getByPlaceholder("••••••••").last().waitFor();
        const saveY = (await btn("保存").last().boundingBox()).y;
        await url.focus();
        await checkFlat();
        await btn("默认模型").click();
        await page.getByRole("listbox").waitFor();
        assert.equal((await btn("保存").last().boundingBox()).y, saveY);
        await checkFlat();
        await page.getByRole("option", { name: "gpt-image-2.6-sunburst", exact: true }).click();
        await btn("保存").last().click();
        await provider.filter({ hasText: "OpenAI" }).waitFor();
        assert.equal(await provider.innerText(), "OpenAI");
        assert.equal(await modelPicker.innerText(), "gpt-image-2.6-sunburst");
        assert.equal((await provider.boundingBox()).width, (await modelPicker.boundingBox()).width);
        await modelPicker.scrollIntoViewIfNeeded();
        const promptY = (await presets.boundingBox()).y;
        await modelPicker.click();
        const list = page.getByRole("listbox");
        await list.waitFor();
        assert.equal((await presets.boundingBox()).y, promptY);
        assert.equal((await list.boundingBox()).width, (await modelPicker.boundingBox()).width);
        await checkFlat();
        await page.keyboard.press("Escape");
        await list.waitFor({ state: "hidden" });
        await modelPicker.click();
        await page.getByRole("option", { name: "gpt-image-2.6-flare", exact: true }).click();
        await modelPicker.filter({ hasText: "gpt-image-2.6-flare" }).waitFor();
        await btn("管理生图供应商").click();
        await checkFlat();
        await page.getByRole("menuitem", { name: "编辑" }).click();
        assert.equal(await btn("默认模型").innerText(), "gpt-image-2.6-flare");
        await btn("取消").last().click();
        await toggle.click();
        await btn("添加供应商").waitFor({ state: "hidden" });
        await toggle.click();
        await modelPicker.filter({ hasText: "gpt-image-2.6-flare" }).waitFor();
        await btn("添加供应商").click();
        await action("取消默认 · 素描").waitFor({ state: "attached" });
        await url.fill("https://example.invalid/v1");
        assert.equal(await page.getByPlaceholder("sk-...").last().inputValue(), "");
        await page.locator(".em-select-trigger").filter({ hasText: "OpenAI" }).last().click();
        for (const [name, domain, model] of [
          ["火山方舟（豆包）", "ark.cn-beijing.volces.com", "doubao-seedream-5-5-261028"],
          ["阿里云百炼", "dashscope.aliyuncs.com", "qwen-image-2.0-pro"],
          ["硅基流动", "api.siliconflow.cn", "Qwen/Qwen-Image"],
          ["腾讯云 TokenHub", "tokenhub.tencentmaas.com", "hy-image-v3.5"],
          ["智谱 AI", "open.bigmodel.cn", "glm-image"],
          ["Google Gemini", "generativelanguage.googleapis.com", "gemini-nano-banana-3"],
        ]) {
          await page.getByRole("option", { name, exact: true }).click();
          assert.equal(new URL(await url.inputValue()).hostname, domain);
          assert.match(await page.getByRole("link", { name: "获取 API Key" }).last().getAttribute("href"), /^https:/);
          assert.equal(await btn("默认模型").innerText(), model);
          assert.equal(await page.getByPlaceholder("sk-...").or(page.getByPlaceholder("AIza...")).last().inputValue(), "");
          await page.locator(".em-select-trigger").filter({ hasText: name }).last().click();
        }
        await page.getByRole("option", { name: "OpenRouter" }).click();
        await btn("默认模型").click();
        await page.getByPlaceholder("搜索模型", { exact: true }).fill("qwen");
        await page.getByRole("option", { name: "qwen-image-3", exact: true }).click();
        await page.getByPlaceholder("sk-...").last().fill("demo-invalid-key");
        await btn("保存").last().click();
        await url.waitFor({ state: "hidden" });
        await provider.click();
        await checkFlat();
        await page.getByRole("option", { name: "OpenRouter", exact: true }).click();
        await modelPicker.filter({ hasText: "qwen/qwen-image-3" }).waitFor();
        await provider.click();
        await checkFlat();
        await page.getByRole("option", { name: "OpenAI", exact: true }).click();
        await modelPicker.filter({ hasText: "gpt-image-2.6-flare" }).waitFor();
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await page.goto(new URL("demo/guide.html?scene=compose", base).href);
        await page.waitForFunction(() => window.demoStudio);
        await page.locator("textarea.chat-input").first().fill("检查消息文字对比度");
        await page.evaluate(() => {
          window.demoStudio.turn.manual = true;
        });
        await page.getByRole("button", { name: "发送", exact: true }).first().click();
        const bubble = page.locator(".msg-bubble-user").first();
        await bubble.waitFor();
        const contrast = await bubble.evaluate(
          (element, theme) => {
            document.documentElement.dataset.theme = theme;
            const style = getComputedStyle(element);
            const ctx = document.createElement("canvas").getContext("2d");
            const luminance = (color) => {
              ctx.fillStyle = color;
              ctx.fillRect(0, 0, 1, 1);
              return Array.from(ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)).reduce((sum, c, i) => {
                const v = c / 255;
                return sum + [0.2126, 0.7152, 0.0722][i] * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
              }, 0);
            };
            const a = luminance(style.backgroundColor),
              b = luminance(style.color);
            return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
          },
          width === 390 ? "dark" : "light",
        );
        assert.ok(contrast >= 4.5, "user bubble contrast " + contrast);
        if (rendererRef !== "v1.11.1" || process.env.EM_TEST_IMAGE_MODELS) {
          const background = await bubble.evaluate(element => getComputedStyle(element).backgroundColor);
          assert.equal(background, width === 390 ? "rgb(2, 37, 59)" : "rgb(227, 241, 251)");
        }
        console.log("PASS user bubble contrast", contrast, width);
        console.log("PASS image defaults, key reuse, toggle and grouped relay search", width);
      } catch (e) {
        console.error((await page.locator("body").innerText()).slice(-520));
        throw e;
      }
      await page.close();
    }
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
