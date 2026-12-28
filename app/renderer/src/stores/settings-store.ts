import { DEFAULT_CONTEXT_THRESHOLD } from "@shared/platform-presets";
import {DEFAULT_MIBO_COMPOSER_GLOW,readMiBoComposerGlow,type MiBoComposerGlow} from "@shared/mibo-composer-appearance";
import { appMessage } from "../lib/i18n";
import { uiText } from "../lib/i18n";
import type { UiLanguage, UiLanguageState } from "@shared/i18n/locale";
import { applyUiLanguage } from "../lib/i18n";
import { toast } from "../components/ui/Toast";
import { create } from "zustand";
import { normalizeExtraModels } from "@shared/platform-presets";
import type { ApiProvidersData, ProviderConfig } from "@shared/platform-presets";

/** 多色流光分组:一组命名色彩组合 */
export interface GlowColorGroup {
  id: string;
  name: string;
  colors: string[];
  /** 内置默认组标记(不可删除) */
  isBuiltin?: boolean;
}

/** 内置默认组 id(亮/暗各一) */
export const BUILTIN_GLOW_GROUP_LIGHT_ID = "glow-builtin-light";
export const BUILTIN_GLOW_GROUP_DARK_ID = "glow-builtin-dark";
/** 内置默认状态流光组 id(亮/暗各一) */
export const BUILTIN_STATUS_GROUP_LIGHT_ID = "status-builtin-light";
export const BUILTIN_STATUS_GROUP_DARK_ID = "status-builtin-dark";

/** 生成分组 id(时间戳,够用且唯一) */
export function newGlowGroupId(): string {
  return `g${Date.now()}`;
}

/** 内置默认光效组(代码常量,不落盘;原状态栏流光配色,光效功能前方案) */
export const BUILTIN_GLOW_GROUPS = {
  light: { id: BUILTIN_GLOW_GROUP_LIGHT_ID, name: "默认", colors: ["#16a34a", "#22c55e", "#eab308", "#facc15", "#4ade80"], isBuiltin: true },
  dark: { id: BUILTIN_GLOW_GROUP_DARK_ID, name: "默认", colors: ["#818cf8", "#a78bfa", "#f472b6", "#c084fc", "#6366f1"], isBuiltin: true },
} as const satisfies Record<string, GlowColorGroup>;

/** 内置默认状态流光组(代码常量,不落盘) */
export const BUILTIN_STATUS_GROUPS = {
  light: { id: BUILTIN_STATUS_GROUP_LIGHT_ID, name: "默认", colors: ["#16a34a", "#22c55e", "#eab308", "#facc15", "#4ade80"], isBuiltin: true },
  dark: { id: BUILTIN_STATUS_GROUP_DARK_ID, name: "默认", colors: ["#818cf8", "#a78bfa", "#f472b6", "#c084fc", "#6366f1"], isBuiltin: true },
} as const satisfies Record<string, GlowColorGroup>;

/** 第一版环绕流光配色(自定义 1 预置组):亮=主题绿 #16a34a / 暗=浅灰 #cccccc(旧暗色 accent,黑灰科技感) */
export const V1_GLOW_GROUPS = {
  light: { id: "glow-custom-v1", name: "自定义 1", colors: ["#16a34a"] },
  dark: { id: "glow-custom-v1-dark", name: "自定义 1", colors: ["#cccccc"] },
} as const satisfies Record<string, GlowColorGroup>;

/** 旧版聊天字号级别(1-6)→ 百分比缩放(相对 14px 基准),仅用于老用户迁移 */
const LEGACY_CHAT_FONT_SCALE: Record<number, number> = {
  1: 0.86, 2: 0.93, 3: 1, 4: 1.07, 5: 1.14, 6: 1.21,
};

/** 应用聊天字号缩放系数到 CSS 变量(消息内容:正文/代码/思考/工具;由滑杆与启动加载共用) */
function applyChatScale(scale: number): void {
  document.documentElement.style.setProperty("--chat-scale", String(scale));
}

/** 应用 UI 字号缩放系数到 CSS 变量(UI 骨架所有文字统一缩放;由滑杆与启动加载共用) */
function applyUiScale(scale: number): void {
  document.documentElement.style.setProperty("--ui-scale", String(scale));
}

/** 自添加模型的显示名映射(键 = 请求标识)——界面一律显示 name,请求标识只用于发请求 */
function extraModelLabels(cfg?: ProviderConfig | null): Record<string, string> {
  const map: Record<string, string> = {};
  for (const n of normalizeExtraModels(cfg?.extraModels)) map[n.id] = n.name;
  return map;
}

/**
 * 官方目录模型的显示名映射(键 = 请求标识)——官方模型也显示 name,与自添加模型同口径。
 * 目录按供应商拉取(内置供应商才有);自定义供应商返回空表。
 */
async function officialModelLabels(cfg?: ProviderConfig | null): Promise<Record<string, string>> {
  const presetId = cfg?.presetId;
  if (!presetId || presetId === "custom") return {};
  try {
    const list = await window.electronAPI.agent.getPiModels(presetId);
    const map: Record<string, string> = {};
    for (const m of list ?? []) if (m?.name) map[m.id] = m.name;
    return map;
  } catch {
    return {};
  }
}

interface SettingsState {
  uiLanguage: UiLanguage;
  setUiLanguage: (language: UiLanguage) => Promise<void>;
  syncUiLanguage: (state: UiLanguageState) => Promise<void>;
  defaultProjectDir: string;
  model: string;
  availableModels: string[];
  /** 模型显示名映射(键 = 请求标识):自添加模型显示声明的名称,官方模型显示官方目录的 name */
  modelLabels: Record<string, string>;
  setupComplete: boolean;
  contextThreshold: number;
  /** 全局聊天思考等级(新聊天会话初始默认,不控制 agent/task) */
  chatThinkingLevel: string;
  /** 全局默认权限模式(新聊天会话初始默认;输入条可临时切换,切换即更新默认) */
  chatPermissionMode: "readonly" | "standard" | "full";
  /** Linux 兜底：关闭沙盒运行（系统依赖装不上时的逃生通道，仅 Linux 生效） */
  sandboxDisabled: boolean;
  /** 手机浏览器访问开关（默认关闭，C5）；真值同步见 mobileWeb:get-status */
  mobileWebEnabled: boolean;
  /** 手机浏览器访问端口（默认 47779，C5） */
  mobileWebPort: number;
  /** 聊天字号缩放系数(0.9~1.3,默认 1):控制消息内容(正文/代码/思考/工具折叠)字号 */
  showProjectChatIdentity: boolean;
  chatFontScale: number;
  /** 界面字号缩放系数(0.9~1.3,默认 1):统一控制 UI 骨架(文件列表/侧边栏/状态栏/设置页/会话列表等)文字 */
  uiFontScale: number;
  /** 状态指示光效:输入卡片光效预设 */
  glowEffect: "orbit" | "slide" | "breathe" | "off";
  miboComposerGlow: MiBoComposerGlow;
  /** 光效颜色模式:单色(solid)/多色(multi) */
  glowColorMode: "solid" | "multi";
  /** 光效单色(亮色模式) */
  glowColorLight: string;
  /** 光效单色(暗色模式) */
  glowColorDark: string;
  /** 多色流光分组(亮色模式;最多 5 组,单次启用一组) */
  glowGroupsLight: GlowColorGroup[];
  /** 多色流光分组(暗色模式) */
  glowGroupsDark: GlowColorGroup[];
  /** 当前启用的流光分组 id(亮色模式) */
  activeGlowGroupLight: string;
  /** 当前启用的流光分组 id(暗色模式) */
  activeGlowGroupDark: string;
  /** Mint 状态文本样式:单色/流光 */
  statusTextStyle: "solid" | "shimmer";
  /** Mint 状态文本单色(亮色模式,与光效色独立) */
  statusColorLight: string;
  /** Mint 状态文本单色(暗色模式) */
  statusColorDark: string;
  /** 状态流光分组(亮色模式;内置「默认」不可删 + 自定义 ≤4) */
  statusTextGroupsLight: GlowColorGroup[];
  /** 状态流光分组(暗色模式) */
  statusTextGroupsDark: GlowColorGroup[];
  /** 当前启用的状态流光分组 id(亮色模式) */
  activeStatusGroupLight: string;
  /** 当前启用的状态流光分组 id(暗色模式) */
  activeStatusGroupDark: string;
  apiProviders: ApiProvidersData | null;
  setDefaultProjectDir: (dir: string) => void;
  setModel: (model: string) => void;
  setContextThreshold: (pct: number) => void;
  setChatThinkingLevel: (level: string) => void;
  setChatPermissionMode: (mode: "readonly" | "standard" | "full") => void;
  setSandboxDisabled: (disabled: boolean) => void;
  setChatFontScale: (scale: number) => void;
  setUiFontScale: (scale: number) => void;
  setMiBoComposerGlow: (value:MiBoComposerGlow) => Promise<void>;
  setGlowEffect: (v: "orbit" | "slide" | "breathe" | "off") => void;
  setGlowColorMode: (v: "solid" | "multi") => void;
  setGlowColorLight: (v: string) => void;
  setGlowColorDark: (v: string) => void;
  setGlowGroupsLight: (v: GlowColorGroup[]) => void;
  setGlowGroupsDark: (v: GlowColorGroup[]) => void;
  setActiveGlowGroupLight: (v: string) => void;
  setActiveGlowGroupDark: (v: string) => void;
  setStatusTextStyle: (v: "solid" | "shimmer") => void;
  setStatusColorLight: (v: string) => void;
  setStatusColorDark: (v: string) => void;
  setStatusTextGroupsLight: (v: GlowColorGroup[]) => void;
  setStatusTextGroupsDark: (v: GlowColorGroup[]) => void;
  setActiveStatusGroupLight: (v: string) => void;
  setActiveStatusGroupDark: (v: string) => void;
  setApiProviders: (data: ApiProvidersData, explicitActivation?: boolean) => Promise<boolean>;
  activateProvider: (providerId: string) => Promise<boolean>;
  loadFromElectron: () => Promise<void>;
}

let miBoGlowSaveRevision = 0;
let settingsReadRevision = 0;

export const useSettingsStore = create<SettingsState>((set, get) => ({
  uiLanguage: "system",
  syncUiLanguage: async (state) => {
    set({ uiLanguage: state.preference });
    await applyUiLanguage(state);
  },
  setUiLanguage: async (language) => {
    await window.electronAPI.settings.set("uiLanguage", language);
  },
  defaultProjectDir: "~/EasyMintProject",
  model: "",
  availableModels: [],
  modelLabels: {},
  apiProviders: null,

  setupComplete: false,
  contextThreshold: DEFAULT_CONTEXT_THRESHOLD,
  chatThinkingLevel: "medium",
  chatPermissionMode: "standard",
  sandboxDisabled: false,
  mobileWebEnabled: false,
  mobileWebPort: 47779,
  showProjectChatIdentity: true,
  chatFontScale: 1,
  uiFontScale: 1,
  glowEffect: "orbit",
  miboComposerGlow:DEFAULT_MIBO_COMPOSER_GLOW,
  glowColorMode: "multi",
  glowColorLight: "#16a34a",
  glowColorDark: "#4ade80",
  glowGroupsLight: [BUILTIN_GLOW_GROUPS.light, V1_GLOW_GROUPS.light],
  glowGroupsDark: [BUILTIN_GLOW_GROUPS.dark, V1_GLOW_GROUPS.dark],
  activeGlowGroupLight: BUILTIN_GLOW_GROUP_LIGHT_ID,
  activeGlowGroupDark: BUILTIN_GLOW_GROUP_DARK_ID,
  statusTextStyle: "shimmer",
  statusColorLight: "#16a34a",
  statusColorDark: "#4ade80",
  statusTextGroupsLight: [BUILTIN_STATUS_GROUPS.light],
  statusTextGroupsDark: [BUILTIN_STATUS_GROUPS.dark],
  activeStatusGroupLight: BUILTIN_STATUS_GROUP_LIGHT_ID,
  activeStatusGroupDark: BUILTIN_STATUS_GROUP_DARK_ID,

  setModel: (model: string) => {
    set({ model });
    window.electronAPI?.settings?.set?.("model", model).then(() => get().loadFromElectron()).catch((error: Error) => {
      toast(uiText("ui.settings-store.couldNotSaveDefaultModel", { v0: appMessage(error.message) }));
      void get().loadFromElectron();
    });
  },
  setDefaultProjectDir: (dir) => {
    set({ defaultProjectDir: dir });
    window.electronAPI?.settings?.set?.("defaultProjectDir", dir);
  },
  setContextThreshold: (pct: number) => {
    set({ contextThreshold: pct });
    window.electronAPI?.settings?.set?.("contextThreshold", pct);
  },
  setChatThinkingLevel: (level: string) => {
    set({ chatThinkingLevel: level });
    window.electronAPI?.settings?.set?.("chatThinkingLevel", level).then(() => get().loadFromElectron()).catch((error: Error) => {
      toast(uiText("ui.settings-store.couldNotSaveDefaultThinkingLevel", { v0: appMessage(error.message) }));
      void get().loadFromElectron();
    });
  },
  setChatPermissionMode: (mode: "readonly" | "standard" | "full") => {
    set({ chatPermissionMode: mode });
    window.electronAPI?.settings?.set?.("chatPermissionMode", mode);
  },
  setSandboxDisabled: (disabled: boolean) => {
    set({ sandboxDisabled: disabled });
    window.electronAPI?.settings?.set?.("sandboxDisabled", disabled);
  },
  setChatFontScale: (scale: number) => {
    set({ chatFontScale: scale });
    window.electronAPI?.settings?.set?.("chatFontScale", scale);
    applyChatScale(scale);
  },
  setUiFontScale: (scale: number) => {
    set({ uiFontScale: scale });
    window.electronAPI?.settings?.set?.("uiFontScale", scale);
    applyUiScale(scale);
  },
  setMiBoComposerGlow: async value => {
    const api = window.electronAPI?.settings;
    const next = readMiBoComposerGlow(value);
    if (!api?.set || !api.get) throw new Error(uiText("mibo.glow.saveNotPersisted"));
    await api.set("miboComposerGlow", next);
    // Older desktop main processes can resolve settings:set without writing this field.
    const receipt = (await api.get()).miboComposerGlow;
    const saved = readMiBoComposerGlow(receipt);
    if (receipt === undefined || JSON.stringify(saved) !== JSON.stringify(next)) {
      throw new Error(uiText("mibo.glow.saveNotPersisted"));
    }
    miBoGlowSaveRevision++;
    set({miboComposerGlow:saved});
  },
  setGlowEffect: (v) => { set({ glowEffect: v }); window.electronAPI?.settings?.set?.("glowEffect", v); },
  setGlowColorMode: (v) => { set({ glowColorMode: v }); window.electronAPI?.settings?.set?.("glowColorMode", v); },
  setGlowColorLight: (v) => { set({ glowColorLight: v }); window.electronAPI?.settings?.set?.("glowColorLight", v); },
  setGlowColorDark: (v) => { set({ glowColorDark: v }); window.electronAPI?.settings?.set?.("glowColorDark", v); },
  setGlowGroupsLight: (v) => { set({ glowGroupsLight: v }); window.electronAPI?.settings?.set?.("glowGroupsLight", v); },
  setGlowGroupsDark: (v) => { set({ glowGroupsDark: v }); window.electronAPI?.settings?.set?.("glowGroupsDark", v); },
  setActiveGlowGroupLight: (v) => { set({ activeGlowGroupLight: v }); window.electronAPI?.settings?.set?.("activeGlowGroupLight", v); },
  setActiveGlowGroupDark: (v) => { set({ activeGlowGroupDark: v }); window.electronAPI?.settings?.set?.("activeGlowGroupDark", v); },
  setStatusTextStyle: (v) => { set({ statusTextStyle: v }); window.electronAPI?.settings?.set?.("statusTextStyle", v); },
  setStatusColorLight: (v) => { set({ statusColorLight: v }); window.electronAPI?.settings?.set?.("statusColorLight", v); },
  setStatusColorDark: (v) => { set({ statusColorDark: v }); window.electronAPI?.settings?.set?.("statusColorDark", v); },
  setStatusTextGroupsLight: (v) => { set({ statusTextGroupsLight: v }); window.electronAPI?.settings?.set?.("statusTextGroupsLight", v); },
  setStatusTextGroupsDark: (v) => { set({ statusTextGroupsDark: v }); window.electronAPI?.settings?.set?.("statusTextGroupsDark", v); },
  setActiveStatusGroupLight: (v) => { set({ activeStatusGroupLight: v }); window.electronAPI?.settings?.set?.("activeStatusGroupLight", v); },
  setActiveStatusGroupDark: (v) => { set({ activeStatusGroupDark: v }); window.electronAPI?.settings?.set?.("activeStatusGroupDark", v); },

  setApiProviders: async (data: ApiProvidersData, explicitActivation = false) => {
    try {
      await window.electronAPI.settings.set("apiProviders", explicitActivation ? { ...data, explicitActivation: true } : data);
      await get().loadFromElectron();
      return true;
    } catch (error) {
      toast(uiText("ui.settings-store.couldNotSaveProvider", { v0: appMessage((error as Error).message) }));
      await get().loadFromElectron();
      return false;
    }
  },

  activateProvider: async (providerId: string) => {
    const current = get().apiProviders;
    return current ? get().setApiProviders({ ...current, current: providerId }, true) : false;
  },

  loadFromElectron: async () => {
    try {
      if (window.electronAPI?.settings?.get) {
        const glowRevision = miBoGlowSaveRevision;
        const revision = ++settingsReadRevision;
        const settings = await window.electronAPI.settings.get();
        if (revision !== settingsReadRevision) return;
        const providers = (settings.apiProviders as ApiProvidersData | undefined) ?? null;
        set({
          defaultProjectDir: settings.defaultProjectDir || "~/EasyMintProject",
          model: settings.model ?? "",
          availableModels: settings.availableModels ?? [],
          contextThreshold: settings.contextThreshold ?? DEFAULT_CONTEXT_THRESHOLD,
          chatThinkingLevel: settings.chatThinkingLevel ?? "medium",
          chatPermissionMode: (settings.chatPermissionMode as "readonly" | "standard" | "full") ?? "standard",
          sandboxDisabled: Boolean(settings.sandboxDisabled),
          mobileWebEnabled: Boolean(settings.mobileWebEnabled),
          mobileWebPort: settings.mobileWebPort ?? 47779,
          showProjectChatIdentity: settings.showProjectChatIdentity !== false,
          chatFontScale: settings.chatFontScale ?? LEGACY_CHAT_FONT_SCALE[settings.chatFontLevel ?? 3] ?? 1,
          uiFontScale: settings.uiFontScale ?? 1,
          ...(glowRevision === miBoGlowSaveRevision ? {miboComposerGlow:readMiBoComposerGlow(settings.miboComposerGlow)} : {}),
          glowEffect: (settings.glowEffect as "orbit" | "slide" | "breathe" | "off") ?? "orbit",
          glowColorMode: (settings.glowColorMode as "solid" | "multi") ?? "multi",
          glowColorLight: settings.glowColorLight ?? "#16a34a",
          glowColorDark: settings.glowColorDark ?? "#4ade80",
          // 分组由主进程合并(内置常量 + 文件自定义组),空则用内置兜底
          glowGroupsLight: settings.glowGroupsLight?.length ? settings.glowGroupsLight : [BUILTIN_GLOW_GROUPS.light, V1_GLOW_GROUPS.light],
          glowGroupsDark: settings.glowGroupsDark?.length ? settings.glowGroupsDark : [BUILTIN_GLOW_GROUPS.dark, V1_GLOW_GROUPS.dark],
          activeGlowGroupLight: settings.activeGlowGroupLight ?? BUILTIN_GLOW_GROUP_LIGHT_ID,
          activeGlowGroupDark: settings.activeGlowGroupDark ?? BUILTIN_GLOW_GROUP_DARK_ID,
          statusTextStyle: (settings.statusTextStyle as "solid" | "shimmer") ?? "shimmer",
          statusColorLight: settings.statusColorLight ?? "#16a34a",
          statusColorDark: settings.statusColorDark ?? "#4ade80",
          // 分组由主进程合并(内置常量 + 文件自定义组),空则用内置兜底
          statusTextGroupsLight: settings.statusTextGroupsLight?.length ? settings.statusTextGroupsLight : [BUILTIN_STATUS_GROUPS.light],
          statusTextGroupsDark: settings.statusTextGroupsDark?.length ? settings.statusTextGroupsDark : [BUILTIN_STATUS_GROUPS.dark],
          activeStatusGroupLight: settings.activeStatusGroupLight ?? BUILTIN_STATUS_GROUP_LIGHT_ID,
          activeStatusGroupDark: settings.activeStatusGroupDark ?? BUILTIN_STATUS_GROUP_DARK_ID,
          setupComplete: settings.setupComplete ?? false,
          apiProviders: providers,
          modelLabels: extraModelLabels(providers?.current ? providers.configs?.[providers.current] : undefined),
        });
        // 官方目录的展示名异步补进映射(聊天输入条等消费 modelLabels)
        const activeCfg = providers?.current ? providers.configs?.[providers.current] : undefined;
        if (activeCfg) {
          void officialModelLabels(activeCfg).then((official) => {
            if (revision !== settingsReadRevision || Object.keys(official).length === 0) return;
            set({ modelLabels: { ...official, ...get().modelLabels } });
          });
        }
        // 启动时应用字号 CSS 变量——否则设置只在拖动滑杆时生效,重启后回落默认值
        const chatScale = settings.chatFontScale ?? LEGACY_CHAT_FONT_SCALE[settings.chatFontLevel ?? 3] ?? 1;
        applyChatScale(chatScale);
        applyUiScale(settings.uiFontScale ?? 1);
        // 老版本只有 chatFontLevel(1-6 级):迁移为百分比并落盘新字段
        if (settings.chatFontScale === undefined && settings.chatFontLevel !== undefined) {
          window.electronAPI?.settings?.set?.("chatFontScale", chatScale);
        }
      }
    } catch { /* electronAPI unavailable */ }
  },
}));
