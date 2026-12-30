export const voiceSampleRate = 16_000;
export const voiceMaxSeconds = 120;
export const voiceWavHeaderBytes = 44;

export type VoiceInputError = "unconfigured" | "invalidAudio" | "auth" | "balance" | "busy" | "timeout" | "unavailable" | "cancelled";
export type VoiceInputResult = { ok: true; text: string } | { ok: false; reason: VoiceInputError };
export type VoiceHoldShortcut = "press" | "release" | "cancel";

export interface VoiceInputApi {
  revealKey?(): Promise<string | undefined>;
  configured(): Promise<boolean>;
  keyLength?(): Promise<number>;
  canReuseDeepSeekKey(): Promise<boolean>;
  useDeepSeekKey(): Promise<boolean>;
  saveKey(key: string): Promise<boolean>;
  onConfigured(listener: (configured: boolean) => void): () => void;
  setHoldShortcutActive(enabled: boolean): Promise<void>;
  onHoldShortcut(listener: (event: VoiceHoldShortcut) => void): () => void;
  transcribe(requestId: string, audio: ArrayBuffer): Promise<VoiceInputResult>;
  cancel(requestId: string): Promise<void>;
}
