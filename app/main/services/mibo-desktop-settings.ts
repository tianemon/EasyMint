import { isMiBoWorkspace } from "./mibo-workspace";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { BrowserWindow, ipcMain } from "electron";
import { z } from "zod";
import { DEFAULT_MINTBOT_NAME, DEFAULT_MINTBOT_STYLE, DEFAULT_MINTBOT_THINKING } from "../../shared/mintbot";
import { miboConnectionData } from "../../shared/mibo-runtime";
import { atomicWrite } from "./native-config-storage";

// The mobile web page already uses 47779. Existing pairings retain their saved port.
export const defaultMiBoLanPort = 47780;
export const miboLanTarget = z.object({ host: z.ipv4(), port: z.number().int().min(1).max(65535).default(defaultMiBoLanPort) }).strict();
export type MiBoLanTarget = z.infer<typeof miboLanTarget>;

export const miBoLocalTarget=z.object({ mode: z.literal("local"), lan: miboLanTarget.optional() });
export const miBoRemoteTarget=miboConnectionData.extend({ mode: z.literal("remote"), url: z.string(), certificate: z.string().optional() });
const target = z.discriminatedUnion("mode", [miBoLocalTarget,miBoRemoteTarget]);
const settings = z.object({ target: target.optional(), enabled: z.boolean().default(true), paused: z.boolean().optional() });
export type MiBoDesktopSettings = z.infer<typeof settings>;

export const miboConfigureInput = z.object({
  enabled: z.boolean(), generation: z.string(), revision: z.number().int().nonnegative(),
  clear: z.boolean(), instanceId: z.string().optional(),
}).strict();

const settingsFile = (home: string) => path.join(home,"mibo-desktop.json");

export function readMiBoDesktopSettings(home: string, strict = false): MiBoDesktopSettings {
  const file = settingsFile(home);
  try {
    if (existsSync(file)) {
      const raw: unknown = JSON.parse(readFileSync(file,"utf8"));
      const parsed = settings.safeParse(raw);
      if (parsed.success) return parsed.data;
      if (strict) throw new Error("MiBo 的连接设置无效，请先核对现有设置。");
      console.warn("[mibo] 连接设置无效");
      // A damaged target must not turn a persisted local off switch back on.
      const preference = z.object({ enabled: z.boolean().optional() }).safeParse(raw);
      return { enabled: preference.data?.enabled ?? true };
    }
    return { enabled: true };
  } catch (error) {
    if (strict) throw error;
    console.warn("[mibo] 无法读取本机设置");
    return { enabled: true };
  }
}

export function saveMiBoDesktopSettings(home: string, value: MiBoDesktopSettings) {
  atomicWrite(settingsFile(home),JSON.stringify(value));
}

export function isMiBoRenderer(event: Pick<Electron.IpcMainInvokeEvent, "sender" | "senderFrame">, renderer: string) {
  const frame = event.senderFrame;
  if (!frame || frame !== event.sender.mainFrame) return false;
  const entry = new URL(renderer), origin = URL.parse(frame.url);
  if (!origin) return false;
  entry.hash = "";
  origin.hash = "";
  return entry.href === origin.href;
}

/** Keep the local switch available even if loading the optional desktop controller fails. */
export function registerUnavailableMiBo(home: string, renderer: string) {
  let config = readMiBoDesktopSettings(home);
  const register = (name: string, run: (value: unknown) => unknown) => {
    const channel = "mintbot:" + name;
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel,(event, value) => {
      if (!isMiBoWorkspace(event.sender) || !isMiBoRenderer(event,renderer)) throw new Error("请通过 EasyMint 操作 MiBo。");
      return run(value);
    });
  };
  register("availability",() => ({enabled:config.enabled,generation:"",revision:0,link:{state:"offline"}}));
  register("profile",() => ({name:DEFAULT_MINTBOT_NAME,style:DEFAULT_MINTBOT_STYLE,chatThinking:DEFAULT_MINTBOT_THINKING}));
  register("unread",() => 0);
  register("companion-state",() => ({generation:"",phase:"idle"}));
  register("open",() => { throw new Error("MiBo 未能启动。可以在 EasyMint 设置中关闭 MiBo。"); });
  register("mobile-pairing-pending",() => []);
  register("mobile-pairing-accept",() => ({ ok: false }));
  register("mobile-pairing-reject",() => ({ ok: false }));
  register("configure",value => {
    const change = miboConfigureInput.parse(value);
    if (change.clear && change.enabled) throw new Error("请连接 MiBo 后清除历史。");
    config = {...config,enabled:change.enabled};
    try { saveMiBoDesktopSettings(home,config); }
    finally {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send("mintbot:changed");
      }
    }
    if (change.clear) throw new Error("MiBo 已关闭。历史已保留，请连接后清除。");
  });
}
