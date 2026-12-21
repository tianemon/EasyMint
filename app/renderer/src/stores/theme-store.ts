import { flushSync } from "react-dom";
import { create } from "zustand";
import { mountThemeCelestial } from "./theme-celestial";

export type ThemeMode = "light" | "dark" | "auto";

const STORAGE_KEY = "easymint_theme";
// 暂时隐藏主题切换时的太阳和月亮，保留原动画实现及羽化过渡。
const SHOW_THEME_CELESTIAL = false;

function readStored(): ThemeMode {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    if (v === "light" || v === "dark" || v === "auto") return v;
  } catch { /* localStorage blocked */ }
  return "auto";
}

function resolveEffective(mode: ThemeMode): "light" | "dark" {
  if (mode === "auto") {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  return mode;
}

type EffectiveTheme = "light" | "dark";

function applyDataTheme(effective: EffectiveTheme): void {
  document.documentElement.setAttribute("data-theme", effective);
}

let current: {
  effective: EffectiveTheme;
  transition?: ViewTransition;
  releaseCelestial?: () => void;
} | undefined;

/** 只让浏览器对新主题的快照做羽化揭开；应用与颜色在同一次更新提交，不逐帧改 CSS token。 */
function switchTheme(effective: EffectiveTheme, update: (theme: EffectiveTheme) => void): void {
  if (current?.effective === effective) return;
  const previous = current;
  const request: NonNullable<typeof current> = { effective };
  current = request;
  previous?.transition?.skipTransition();
  previous?.releaseCelestial?.(); // Remove prior named planes before taking another old snapshot.

  const root = document.documentElement;
  let applied = false;
  const apply = (capture = false) => {
    if (current !== request || applied) return;
    applied = true;
    if (root.dataset.theme !== effective) applyDataTheme(effective);
    // 头像、状态栏和 CSS 要进同一张新快照，不让 React 组件晚一帧换色。
    if (capture) flushSync(() => update(effective));
    else update(effective);
  };
  const finish = () => {
    if (current !== request) return;
    request.releaseCelestial?.();
    root.classList.remove("theme-vt-freeze");
    apply(); // 捕获不可用、页面非可见或启动抛错时仍应用最终主题。
    current = undefined;
  };

  if (root.dataset.theme === effective
    || document.visibilityState === "hidden"
    || window.matchMedia("(prefers-reduced-motion: reduce)").matches
    || typeof document.startViewTransition !== "function"
    || typeof window.CSS?.registerProperty !== "function"
    || !window.CSS.supports("width", "hypot(100vw, 100vh)")
    || !window.CSS.supports("mask-image", "radial-gradient(black, transparent)")) {
    finish();
    return;
  }

  root.classList.add("theme-vt-freeze");
  try {
    const transition = document.startViewTransition(() => {
      apply(true);
      // New-only named snapshots sit above both real theme captures. Never
      // put the disk in the masked root snapshot or in a blocking modal.
      if (SHOW_THEME_CELESTIAL && current === request && document.visibilityState !== "hidden") {
        request.releaseCelestial = mountThemeCelestial(root, effective);
      }
    });
    request.transition = transition;
    // skipTransition/rejected captures may reject ready and finished independently.
    void transition.ready.catch(() => {});
    void transition.finished.then(finish, finish);
  } catch {
    finish();
  }
}

interface ThemeState {
  mode: ThemeMode;
  effective: EffectiveTheme;
  toggle: () => void;
  setMode: (m: ThemeMode) => void;
}

export const useThemeStore = create<ThemeState>((set, get) => ({
  mode: readStored(),
  effective: resolveEffective(readStored()),

  toggle: () => {
    const order: ThemeMode[] = ["light", "dark", "auto"];
    const idx = order.indexOf(get().mode);
    const next = order[(idx + 1) % order.length]!;
    get().setMode(next);
  },

  setMode: (m: ThemeMode) => {
    try { localStorage.setItem(STORAGE_KEY, m); } catch { /* */ }
    set({ mode: m });
    switchTheme(resolveEffective(m), effective => set({ effective }));
  },
}));

/** Call once at app startup. Applies the stored theme and starts listening
 *  for system preference changes (for auto mode).
 *  首帧即通过 applyDataTheme 上报一次生效主题（不能等用户手动切主题）。 */
export function initTheme(): void {
  const stored = readStored();
  applyDataTheme(resolveEffective(stored));

  // Listen for system theme changes — only applies when mode is "auto"
  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  mq.addEventListener("change", () => {
    const s = useThemeStore.getState();
    if (s.mode === "auto") {
      switchTheme(resolveEffective("auto"), effective => useThemeStore.setState({ effective }));
    }
  });

  // Listen for storage changes from other windows
  window.addEventListener("storage", (e) => {
    if (e.key === STORAGE_KEY) {
      const mode = e.newValue === "dark" || e.newValue === "light" ? e.newValue : "auto";
      useThemeStore.setState({ mode });
      switchTheme(resolveEffective(mode), effective => useThemeStore.setState({ effective }));
    }
  });
}
