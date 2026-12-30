import { install } from "./host";
import bakery from "./bakery.json";
import gufa from "./gufa.json";
import { phone } from "./phone";
const params = new URLSearchParams(location.search);
const demo = params.get("project") === "gufa" ? gufa : bakery;
const scene = params.get("scene") || "bakery";
const channel = "easymint.website.v1";
const send = (type) => {
  if (parent !== window)
    parent.postMessage({ channel, type, scene }, location.origin);
};
if (params.has("reference"))
  document.documentElement.dataset.reference = "true";
window.addEventListener("message", (e) => {
  if (
    e.source === document.querySelector("iframe")?.contentWindow &&
    e.data === "bakery:interact"
  ) {
    send("interact");
    return;
  }
  if (
    e.origin !== location.origin ||
    e.source !== parent ||
    e.data?.channel !== channel
  )
    return;
  if (e.data.type === "hello") send("ready");
  if (e.data.type === "reset") location.reload();
});
for (const type of ["pointerdown", "keydown", "wheel"])
  document.addEventListener(
    type,
    (e) => {
      if (e.isTrusted) send("interact");
    },
    true,
  );
window.addEventListener("error", (e) => {
  if (e.error) send("fault");
});
// Keep all examples on this origin. User-supplied paths are never followed.
document.addEventListener(
  "click",
  (event) => {
    if (
      event.target instanceof HTMLInputElement &&
      event.target.type === "file"
    ) {
      event.preventDefault();
      return;
    }
    const a = event.target.closest?.("a");
    if (a && !a.dataset.emFile && !a.dataset.emAsset) event.preventDefault();
  },
  true,
);
document.addEventListener(
  "drop",
  (event) => {
    event.stopImmediatePropagation();
    event.preventDefault();
  },
  true,
);
document.addEventListener(
  "paste",
  (event) => {
    if (event.clipboardData?.files.length) {
      event.stopImmediatePropagation();
      event.preventDefault();
    }
  },
  true,
);
function loaded() {
  document.documentElement.dataset.demoScene = scene;
  send("ready");
}
async function ready() {
  if (scene === "mobile" || scene === "report") {
    phone(document.getElementById("root"), () => send("interact"), scene);
    loaded();
    return;
  }
  const controller = install(scene, demo);
  const workspace = ["start", "workspace"].includes(scene);
  if (scene === "start") localStorage.removeItem("easymint_setup_complete");
  const theme = params.get("theme");
  if (theme === "light" || theme === "dark" || theme === "auto")
    localStorage.setItem("easymint_theme", theme);
  localStorage.setItem("easymint_new_project_guide_v1", "dismissed");
  history.replaceState(
    null,
    "",
    "#" + (workspace ? "/" : "/project/bread") + "?fresh=1",
  );
  await import("../app/renderer/src/main");
  const wait = async (selector) => {
    for (let i = 0; i < 240; i++) {
      const el = document.querySelector(selector);
      if (el) return el;
      await new Promise((r) => setTimeout(r, 30));
    }
    throw Error("未找到场景入口 " + selector);
  };
  await wait("#root button");
  if (!workspace && scene !== "compose") {
    await wait(".session-item").then((b) => b.click());
    await wait(".msg-bubble-user");
  }
  if (["setup", "connected", "dispatch", "notes", "journal", "ledger", "library","reminders","plugins"].includes(scene))
    controller.fire("mintBot.onWorkspaceView", true);
  if (["notes", "journal", "ledger", "library", "reminders", "plugins"].includes(scene)) {
    // The host identity replaces the temporary toolbar. Wait for its live
    // snapshot before clicking, otherwise the open popover is lost on mount.
    await wait(".mibo-embedded-slot:not([hidden]) .mintbot-header button[aria-label='任务']:enabled");
  }
  if(scene==="designlibrary"){
    (await wait(".sb-foot button[aria-label='工具箱']")).click();
    (await wait("[data-design-library]")).click();
    await wait(".dl-library");
  }
  if(scene==="reminders"){
    (await wait(".mintbot-header button[aria-label='更多']")).click();
    (await wait(".mibo-more-grid [data-schedules]")).click();
    await wait(".pp-plans");
  }
  if(scene==="plugins"){
    (await wait(".mintbot-header button[aria-label='更多']")).click();
    (await wait(".mibo-more-grid .mibo-feature-tile:nth-child(6)")).click();
    await wait("dialog.mibo-plugin-surface iframe");
  }
  if (["notes","journal","ledger","library"].includes(scene)) {
    (await wait(".mintbot-header button[aria-label='更多']")).click();
    (await wait(".mibo-more-grid .mibo-feature-tile:nth-child("+(scene==="notes"?1:scene==="journal"?2:scene==="ledger"?3:4)+")")).click();
    if (scene === "notes") {
      (await wait(".pp-list-row")).click();
      await wait(".pp-editor .tiptap");
    } else if (scene === "journal") await wait(".pp-stage");
  }
  if (["devices", "host", "botpair"].includes(scene))
    window.dispatchEvent(
      new CustomEvent("em:open-mibo-settings", {
        detail: { section: scene === "host" ? "host" : "devices" },
      }),
    );
  if (scene === "skills") {
    (await wait(".sb-foot button[aria-label='设置']")).click();
    await wait("[data-settings-workspace] nav button");
    const clickLabel = (selector, label) => [...document.querySelectorAll(selector)].find(el => el.textContent.trim() === label).click();
    clickLabel("[data-settings-workspace] nav button", "插件");
    await wait(".ep-settings");
    clickLabel(".em-settings-main button", "Skills");
    await wait(".em-skills-panel");
  }
  if (scene === "piimport") {
    (await wait(".sb-foot button[aria-label='设置']")).click();
    (await wait("[data-pi-detect]")).click();
    await wait(".pi-transfer .pi-entry");
  }
  if (scene === "chatsearch") {
    (await wait(".sb-session-search")).click();
    const input = await wait(".session-search input");
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "海盐卷");
    input.dispatchEvent(new Event("input", {bubbles: true}));
    await wait(".session-search-row mark");
  }
  if (scene === "choice") {
    controller.fire("agent.onAskRequest", {
      sessionId: controller.sessionId,
      requestId: "demo-start",
      allowCustom: false,
      questions: [
        {
          id: "host",
          question: "选择 MiBo 主机",
          options: [
            {
              label: "本机 EM 托管",
              value: "local",
              description: "复用本机供应商，让手机也能连接",
            },
            { label: "返回配置页", value: "back" },
          ],
        },
      ],
    });
  }
  if (["menu", "updated"].includes(scene)) controller.openPage();
  window.demoStudio = { ...controller, demo };
  loaded();
}
ready().catch((e) => {
  console.error(e);
  send("fault");
});
