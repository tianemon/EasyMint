import { z } from "zod";
// Archive bounds protect storage, not call duration. Full raw text remains in call detail.
export const voiceArchiveFragmentLimit=32_000;
export const voiceArchiveTextByteLimit=8*1024*1024;
export const voiceFragment = z.object({
  id: z.string().min(1).max(200), role: z.enum(["user","assistant"]), text: z.string().min(1).max(4000),
  start: z.number().int().nonnegative(), end: z.number().int().nonnegative(),
}).strict().refine(value=>value.end>=value.start);
export type VoiceFragment = z.infer<typeof voiceFragment>;
export const voiceDispatchStages=["native","fallback","consult","private-result","continue","unavailable","no-transcript","ambiguous","duplicate","scope-needed","accepted","failed","stopped","result","result-sent","result-acked","result-rejected","result-unconfirmed","result-not-sent","timeout","cancelled","image-accepted","image-result","image-context-acked","image-context-rejected","image-speech-acked","image-speech-rejected"] as const;
export const voiceDispatchDiagnostic=z.object({
  at:z.number().int().positive(),stage:z.enum(voiceDispatchStages),delegationId:z.string().max(200).optional(),requestId:z.uuid().optional(),
  clientEventId:z.uuid().optional(),
}).strict();
export type VoiceDispatchDiagnostic=z.infer<typeof voiceDispatchDiagnostic>;
export const voiceRecord = z.object({
  generation: z.string().min(1).max(200), id: z.uuid(), fragments: z.array(voiceFragment).max(voiceArchiveFragmentLimit),
  completed: z.boolean(),
  complete: z.boolean().optional(),
  mediaStarted: z.number().int().positive().optional(),
  mediaEnded: z.number().int().positive().optional(),
  handoffs: z.array(z.object({requestId:z.uuid(),fragments:z.array(z.string()).max(1600),writtenReply:z.literal(true).optional(),delivery:z.enum(["voice","chat"]).optional()}).strict()).max(80).optional(),
  diagnostics:z.array(voiceDispatchDiagnostic).max(128).optional(),
}).strict();
export const voiceCitation=z.object({lineId:z.string().min(1).max(200),quote:z.string().min(1).max(4000)}).strict();
export type VoiceCitation=z.infer<typeof voiceCitation>;
export interface MiBoVoiceReply {
  text:string;hasFiles:boolean;delivery?:"chat"|"both";
  /** An actual text/file is visible in this request’s chat; not a preference about playback. */
  published?:true;
  /** Matched private result from MiBo’s text mode; not a chat publication or proof of playback. */
  relay?:true;
  outcome?:"failed"|"stopped"|"no-answer";
}
export type VoiceRecord = z.infer<typeof voiceRecord>;
export interface VoiceCallState {
  id: string; phase: "connecting"|"connected"|"finishing"|"ended";
  fragments: VoiceFragment[];
  pending?: {id:string;text:string;revision:number};
  submitted?: string;
  heard: "unknown"|"interrupted";
  error?: string;
  notice?: {id:string;kind:"transcriptMissing"|"resultWaitTimedOut"};
}
export interface VoiceCard {id:string;started:number;endedAt?:number;completed:boolean;complete:boolean;summary:string;generated?:boolean;count:number}
export const miBoLiveVoices = ["default", "gentle", "cool"] as const;
export const miBoLiveProviders = ["openai", "qwen"] as const;
export type MiBoLiveProvider = typeof miBoLiveProviders[number];
export type MiBoLiveVoice = string;
export const miBoLiveModels = {openai:"gpt-live-1.1",qwen:"qwen-audio-4.0-realtime-preview"} as const;
export interface MiBoLiveProviderSettings {configured:boolean;voice:MiBoLiveVoice;workspaceId?:string}
export interface MiBoLiveSettings extends MiBoLiveProviderSettings {
  provider:MiBoLiveProvider;scope:"local"|"unavailable";instanceId?:string;
  model?:typeof miBoLiveModels[MiBoLiveProvider];
  profiles?:Record<MiBoLiveProvider,MiBoLiveProviderSettings>;
}
export type MiBoLiveSettingsChange = {provider:MiBoLiveProvider;instanceId:string}&(
  | {action:"save";apiKey:string;workspaceId?:string}
  | {action:"clear"|"select"}
  | {action:"voice";voice:MiBoLiveVoice}
);
export type OtherWindowCall = {phase: "connecting"|"connected"|"finishing"; connectedAt?:number};
export interface MiBoRtcBridge {
  offer(id:string,sdp:string):Promise<string>;
  signal(id:string,kind:"ready"|"message"|"closed"|"playing",raw?:string):void;
  commands(listener:(id:string,json:string|null)=>void):()=>void;
}
export interface MintBotVoiceAlpha {
  rtc:MiBoRtcBridge;
  otherWindowCall?():Promise<OtherWindowCall|null>;
  onCallPresence?(listener:()=>void):()=>void;
  settings():Promise<MiBoLiveSettings>;
  saveSettings(change:MiBoLiveSettingsChange):Promise<MiBoLiveSettings>;
  available(): Promise<boolean | "local-required" | "key-required">;
  calls(): Promise<VoiceCard[]>;
  details(id:string):Promise<{id:string;started:number;completed:boolean;complete:boolean;fragments:VoiceFragment[];queryPending?:true;queryResults?:{requestId:string;text:string}[]}|undefined>;
  start():Promise<{id:string;provider:MiBoLiveProvider}|{status:"key-required"}>;
  stop(id:string): Promise<void>;
  subscribe(listener:(state:VoiceCallState)=>void):()=>void;
}
