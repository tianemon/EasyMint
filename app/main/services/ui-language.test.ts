import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: { isPackaged: false, getPath: () => os.tmpdir(), getLocale: vi.fn(() => "en-US"),
  getPreferredSystemLanguages: vi.fn(() => ["en-US"]) } }));

vi.mock("./native-config", () => ({ getNativeConfig: vi.fn(async () => ({})) }));
import { getNativeConfig } from "./native-config";
import { app } from "electron";
import { Store } from "./store";
import { applyUiLanguage, saveUiLanguage, getUiLanguageState, mainUiI18n, t } from "./ui-language";

const dirs: string[] = [];
afterEach(async () => {
  vi.mocked(app.getLocale).mockReturnValue("en-US");
  vi.mocked(app.getPreferredSystemLanguages).mockReturnValue(["en-US"]);
  await mainUiI18n.changeLanguage("zh-CN");
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function makeStore(): Store {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-ui-language-"));
  dirs.push(dir);
  return new Store(dir);
}

describe("persisted UI language", () => {
  it("uses Chinese for both system scripts and English for other system languages before a choice is saved", async () => {
    const store = makeStore();
    for (const systemLocale of ["zh-CN", "zh-TW", "zh-HK", "zh-Hant", "zh-Hans", "en-US", "ja-JP", "de-DE"]) {
      vi.mocked(app.getPreferredSystemLanguages).mockReturnValue([systemLocale]);
      const locale = systemLocale.startsWith("zh") ? "zh-CN" : "en";
      expect(await applyUiLanguage(store)).toEqual({ preference: "system", locale });
      expect(t("menu.newWindow")).toBe(locale === "zh-CN" ? "新建窗口" : "New Window");
    }
  });

  it("honors the first system language even when the packaged app locale differs", async () => {
    const store = makeStore();
    vi.mocked(app.getLocale).mockReturnValue("en-US");
    vi.mocked(app.getPreferredSystemLanguages).mockReturnValue(["zh-Hans-CN", "en-US"]);
    expect(await applyUiLanguage(store)).toEqual({ preference: "system", locale: "zh-CN" });
    expect(t("menu.newWindow")).toBe("新建窗口");
    vi.mocked(app.getPreferredSystemLanguages).mockReturnValue(["en-US", "zh-Hans-CN"]);
    expect(getUiLanguageState(store)).toEqual({ preference: "system", locale: "en" });
  });

  it("falls back to the app locale when the system supplies no preferred languages", () => {
    vi.mocked(app.getPreferredSystemLanguages).mockReturnValue([]);
    vi.mocked(app.getLocale).mockReturnValue("zh-Hant");
    expect(getUiLanguageState(makeStore())).toEqual({ preference: "system", locale: "zh-CN" });
  });

  it("keeps saved explicit choices when reopening on a different system language", () => {
    const store = makeStore();
    for (const preference of ["zh-CN", "en"] as const) {
      store.saveSettings({ ...store.getSettings(), uiLanguage: preference });
      vi.mocked(app.getPreferredSystemLanguages).mockReturnValue([preference === "en" ? "zh-TW" : "en-US"]);
      expect(getUiLanguageState(new Store(store.getDataDir()))).toEqual({ preference, locale: preference });
    }
  });

  it("defaults missing preferences to the system locale and preserves unrelated settings", () => {
    const store = makeStore();
    expect(getUiLanguageState(store)).toEqual({ preference: "system", locale: "en" });
    store.saveSettings({ ...store.getSettings(), uiLanguage: "en", lastProjectId: "project-test" });
    const reopened = new Store(store.getDataDir());
    expect(getUiLanguageState(reopened)).toEqual({ preference: "en", locale: "en" });
    expect(reopened.getSettings().lastProjectId).toBe("project-test");
    const disk = JSON.parse(fs.readFileSync(path.join(store.getDataDir(), "em-settings.json"), "utf8"));
    expect(disk.appearance.language).toBe("en");
    expect(disk.uiLanguage).toBeUndefined();
  });

  it("stores the system preference separately from the effective locale and updates native labels", async () => {
    const store = makeStore();
    store.saveSettings({ ...store.getSettings(), uiLanguage: "system" });
    const changed = vi.fn();
    mainUiI18n.on("languageChanged", changed);
    try {
      expect(await applyUiLanguage(store)).toEqual({ preference: "system", locale: "en" });
      expect(changed).toHaveBeenCalledWith("en");
      expect(t("dialogs.selectProjectDirectory")).toBe("Select project directory");
      expect(t("menu.newWindow")).toBe("New Window");
      expect(new Store(store.getDataDir()).getSettings().uiLanguage).toBe("system");
    } finally {
      mainUiI18n.off("languageChanged", changed);
    }
  });

  it("waits for startup migration before writing or changing the active language", async () => {
    const store = makeStore();
    let resume!: () => void;
    vi.mocked(getNativeConfig).mockImplementationOnce(() => new Promise(resolve => { resume = () => resolve({} as never); }));
    const saving = saveUiLanguage(store, "en");
    expect(store.getSettings().uiLanguage).toBe("system");
    expect(mainUiI18n.language).toBe("zh-CN");
    resume();
    expect(await saving).toEqual({ preference: "en", locale: "en" });
    expect(new Store(store.getDataDir()).getSettings().uiLanguage).toBe("en");
  });

  it("keeps the saved and active language unchanged when migration fails", async () => {
    const store = makeStore();
    vi.mocked(getNativeConfig).mockRejectedValueOnce(new Error("migration failed"));
    await expect(saveUiLanguage(store, "en")).rejects.toThrow("migration failed");
    expect(store.getSettings().uiLanguage).toBe("system");
    expect(mainUiI18n.language).toBe("zh-CN");
  });

  it("recovers from an unsupported stored value", () => {
    const store = makeStore();
    fs.writeFileSync(path.join(store.getDataDir(), "em-settings.json"), JSON.stringify({ appearance: { language: "fr" } }));
    expect(getUiLanguageState(store)).toEqual({ preference: "system", locale: "en" });
  });
});
