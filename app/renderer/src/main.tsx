import { connectUiLanguage } from "./lib/i18n";
import { useSettingsStore } from "./stores/settings-store";
import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App";
import { MintBotWindow } from "./components/MintBot";
import { ConfirmHost } from "./components/ui/ConfirmDialog";
import { ToastHost } from "./components/ui/Toast";
import { initTheme } from "./stores/theme-store";
import "./index.css";

// Apply stored theme before first paint to avoid flash
initTheme();

// 平台标记：Windows 无红绿灯/系统标题栏，用于压缩拖拽区高度
document.documentElement.dataset.platform = window.electronAPI?.platform || "darwin";

// React StrictMode double-mount in dev can cause harmless duplicate-key warnings
const origWarn = console.warn.bind(console);
console.warn = (...args: unknown[]) => {
  if (String(args[0]).includes("Encountered two children with the same key")) return;
  origWarn(...args);
};


async function mount(): Promise<void> {
  try {
    const unsubscribe = await connectUiLanguage(
      window.electronAPI.settings,
      (state) => useSettingsStore.getState().syncUiLanguage(state),
    );
    window.addEventListener("pagehide", (event) => {
      // A cached page can return without mounting again; keep its language subscription.
      if (!event.persisted) unsubscribe();
    });
  } catch (error) {
    console.error("[i18n] Failed to load UI language; using Chinese", error);
  }
  const isMiBo = window.location.hash.split("?")[0] === "#/mintbot";
  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      {isMiBo ? <><MintBotWindow /><ConfirmHost /><ToastHost /></> : <App />}
    </React.StrictMode>
  );
}

void mount();
