import { perform } from "./perform.mjs";
// Drive the same renderer that #tour loads. No injected UI.
export async function take(page, scene, save, options = {}) {
  const go = async (name) => {
    await page.goto(new URL("guide.html?scene=" + name, options.base).href);
    await page.waitForFunction(() => window.demoStudio);
    await page.evaluate(() => document.fonts.ready);
    await wait(420);
  };
  const wait = (n) => page.waitForTimeout(n);
  const button = (name) =>
    page.getByRole("button", { name, exact: true }).first();
  const label = (name) => page.getByText(name, { exact: true }).first();
  const click = async (loc) => {
    await loc.click();
    await wait(330);
  };
  const capture = async (key) => {
    await wait(175);
    await save(page, key);
  };
  const fire = (name, payload) =>
    page.evaluate(
      ([name, payload]) => window.demoStudio.fire(name, payload),
      [name, payload],
    );
  const focus = async (el, value) => {
    await el.fill(value);
    await el.blur();
    await wait(180);
  };
  const data = options.data;
  if (scene === "gufa") {
    await go("start&project=gufa");
    await click(button("开始设置"));
    await label("自定义供应商").waitFor({ timeout: 9000 });
    await click(label("自定义供应商"));
    await click(page.getByRole("option", { name: /DeepSeek/i }).first());
    const box = page.locator("input[type=password]").first();
    await box.waitFor();
    await page.mouse.move(999, 565);
    await wait(410);
    await capture("provider");
    await box.click();
    const sample = "demo-placeholder-only";
    for (let i = 0; i <= sample.length; i++) {
      if (i) await page.keyboard.insertText(sample[i - 1]);
      if (
        (await box.getAttribute("type")) !== "password" ||
        (await box.inputValue()).length !== i
      )
        throw Error("Expected a masked demonstration value");
      await save(page, "key-" + i, { maskedLength: i, input: "•".repeat(i) });
    }
    await click(button("保存供应商配置"));
    await label("使用中").waitFor();
    await capture("saved");
    await click(button("进入工作台"));
    await button("新建项目").waitFor();
    await wait(390);
    return perform(page, save, data, false);
  }
  if (scene === "story" || scene === "sale") {
    await go(scene === "story" ? "workspace" : "updated");
    return perform(page, save, data, scene === "sale");
  }
  await go(scene);
  if (scene === "start") {
    await capture("01-welcome");
    await click(button("开始设置"));
    await capture("02-check");
    await label("自定义供应商").waitFor({ timeout: 9000 });
    await capture("03-platform");
    await click(label("自定义供应商"));
    await capture("04-choices");
    await click(page.getByRole("option", { name: /DeepSeek/i }).first());
    await capture("05-provider");
    await focus(
      page.locator("input[type=password]").first(),
      "example-only-not-a-key",
    );
    await capture("06-filled");
    await click(button("保存供应商配置"));
    await capture("07-saved");
    await click(button("进入工作台"));
    await capture("08-ready");
    return;
  }
  if (scene === "workspace") {
    await capture("09-desk");
    await click(button("新建项目"));
    await focus(page.getByPlaceholder("例如：个人记账本"), data.project);
    await focus(
      page.locator("[role=dialog] textarea").first(),
      "一张手机上好读的面包菜单，点一下就能算出总价。",
    );
    await capture("10-name");
    await click(button("创建白板项目"));
    await capture("11-created");
    return;
  }
  if (scene === "compose") {
    await capture("14-empty");
    const input = page.locator("textarea.chat-input").first();
    await focus(input, data.prompt);
    await capture("15-prompt");
    return;
  }
  if (scene === "setup") {
    await page.waitForFunction(
      () => document.querySelector('[data-pet="ready"]'),
      undefined,
      { timeout: 6000 },
    );
    await capture("20-setup");
    await click(button("让 Mint 帮我配置 MiBo"));
    const local = page.getByRole("button", { name: /本机 EM 托管/ });
    await local.waitFor();
    await capture("20b-select");
    await click(local);
    return;
  }
  if (scene === "host") {
    await capture("23-host");
    await click(button("开启局域网接入"));
    await capture("24-lan");
    return;
  }
  if (scene === "devices") {
    await capture("25-project-off");
    await click(page.getByRole("switch", { name: "操作项目" }));
    await capture("26-project-on");
    return;
  }
  if (scene === "phone") {
    await click(
      page
        .locator(
          '[data-em-tooltip="工具箱"],[title="工具箱"],[aria-label="工具箱"]',
        )
        .first(),
    );
    await capture("27-toolbox");
    await click(page.getByRole("button", { name: /连接手机.*实验/ }));
    await capture("28-phone");
    await click(page.getByRole("switch").first());
    await wait(440);
    await capture("29-code");
    await page.evaluate(() => window.demoStudio.pair("pc"));
    await wait(310);
    await capture("30-match");
    await click(button("确认"));
    await capture("30b-paired");
    return;
  }
  if (scene === "botpair") {
    await click(button("手机扫码连接"));
    await capture("31-mibo-code");
    await page.evaluate(() => window.demoStudio.pair("mibo"));
    await wait(380);
    await capture("32-accept");
    await click(button("允许"));
    return;
  }
  if (scene === "menu" || scene === "updated") {
    await page.frameLocator("iframe").locator("main").waitFor();
    const field = page.frameLocator("iframe");
    await capture(scene === "menu" ? "17-menu" : "36-updated");
    await click(field.getByRole("button", { name: "增加海盐卷" }));
    await capture(scene === "menu" ? "18-salt" : "37-sale");
    await click(field.getByRole("button", { name: "增加红豆包" }));
    const total = await field.locator("#sum").textContent();
    if (
      total !==
      "合计 ¥" +
        ((scene === "menu" ? data.prices[0] : data.updated) + data.prices[1])
    )
      throw Error(total);
    await capture(scene === "menu" ? "19-basket" : "38-total");
    return;
  }
  await capture(
    {
      bakery: "16-chat",
      configure: "21-configure",
      connected: "22-connected",
      dispatch: "35-done",
    }[scene] || scene,
  );
}
