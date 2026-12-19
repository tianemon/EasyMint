import type { MintBotApi, MintBotStyle } from "./mintbot";

export interface MiBoDesktopCompanionPreferences {
  pet3d?:boolean;
  petModel?:boolean;
  /** Retained in old saved preferences, never used as a desktop reaction setting. */
  petPersona?:import("./mibo-pet").PetPersona;
  enabled: boolean;
  alwaysOnTop: boolean;
  resultBubbles?:boolean;
  previewResults?:boolean;
  style: MintBotStyle;
  size: number;
  position?: {x:number;y:number};
}

export type MiBoDesktopCompanionChange = Partial<Omit<MiBoDesktopCompanionPreferences,"position"|"pet3d"|"petPersona">>;
export interface MiBoDesktopCompanionApi {
  throwCard?(card:import("./mibo-file-throw").ThrowCard,point:import("./mibo-file-throw").Point,reduce:boolean):Promise<import("./mibo-file-throw").ThrowStatus>;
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
  /** Null when the requesting actor is no longer current. */
  petAsset():Promise<ArrayBuffer|null>;
  petReady(value:boolean,anchors?:import("./mibo-file-throw").Point[],head?:import("./mibo-file-throw").Point):Promise<boolean>;
  petScreenEffect?(cue:import("./mibo-screen-effect").ScreenPetCue|null):Promise<boolean>;
  onPetFlight(listener:(start:number|null)=>void):()=>void;
  petTouch(part:import("./mibo-pet").PetPart):Promise<import("./mibo-pet").PetReply | null>;
  petPassThrough(value:boolean):Promise<boolean>;
  /** A null plan revokes model playback without reloading the desktop window. */
  onPetPerformance(listener:(plan:import("./mibo-pet").PetPerformance|null)=>void):()=>void;
  avatarDrag(phase:"begin"|"move"|"end"|"cancel"|"wheel-track"|"wheel-begin"|"wheel-arm"|"wheel-cancel"):Promise<boolean>;
}

/** Only available inside the isolated result window. No general-purpose IPC. */
export interface CompanionBubbleAPI {
  read():Promise<{body:string;title:string;reply:string;send:string;dismiss:string;error:string;platform:string;nativeMaterial?:boolean}>;
  reply(text:string):Promise<boolean>;
  dismiss():Promise<void>;
}
