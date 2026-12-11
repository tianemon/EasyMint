import type { MintBotApi, MintBotStyle } from "./mintbot";

export interface MiBoDesktopCompanionPreferences {
  enabled: boolean;
  alwaysOnTop: boolean;
  resultBubbles?:boolean;
  previewResults?:boolean;
  style: MintBotStyle;
  size: number;
  position?: {x:number;y:number};
}

export type MiBoDesktopCompanionChange = Partial<Omit<MiBoDesktopCompanionPreferences,"position">>;
export interface MiBoDesktopCompanionApi {
  chatVisible?(visible:boolean):Promise<void>;
  get(): Promise<MiBoDesktopCompanionPreferences>;
  set(change: MiBoDesktopCompanionChange): Promise<MiBoDesktopCompanionPreferences>;
  onChange(listener: (preferences: MiBoDesktopCompanionPreferences)=>void): ()=>void;
}

export const MIBO_COMPANION_ACTIVATE_EVENT = "em:mibo-companion-activate";
export const MIBO_COMPANION_OPEN = "https://mibo-companion.invalid/open";
export const MIBO_COMPANION_PADDING = { inline: 8, block: 8 } as const;

/** Narrow state and movement bridge for the isolated desktop character. */
export interface CompanionActorAPI extends Pick<MintBotApi,"companionState"|"onCompanionChanged"> {
  avatarDrag(phase:"begin"|"move"|"end"|"cancel"):Promise<boolean>;
}

/** Only available inside the isolated result window. No general-purpose IPC. */
export interface CompanionBubbleAPI {
  read():Promise<{body:string;title:string;reply:string;send:string;dismiss:string;error:string;platform:string;nativeMaterial?:boolean}>;
  reply(text:string):Promise<boolean>;
  dismiss():Promise<void>;
}
