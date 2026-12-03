import { voiceMaxSeconds, voiceSampleRate, voiceWavHeaderBytes, type VoiceInputResult } from "../../shared/voice-input";

function isVoiceWav(audio: unknown): audio is ArrayBuffer {
  const maxBytes = voiceMaxSeconds * voiceSampleRate * 2 + voiceWavHeaderBytes;
  if (!(audio instanceof ArrayBuffer) || audio.byteLength <= voiceWavHeaderBytes || audio.byteLength > maxBytes || audio.byteLength % 2 !== 0) return false;
  const header = Buffer.from(audio, 0, voiceWavHeaderBytes);
  return header.toString("ascii", 0, 4) === "RIFF" && header.readUInt32LE(4) === audio.byteLength - 8 &&
    header.toString("ascii", 8, 16) === "WAVEfmt " && header.readUInt32LE(16) === 16 &&
    header.readUInt16LE(20) === 1 && header.readUInt16LE(22) === 1 && header.readUInt32LE(24) === voiceSampleRate &&
    header.readUInt32LE(28) === voiceSampleRate * 2 && header.readUInt16LE(32) === 2 && header.readUInt16LE(34) === 16 &&
    header.toString("ascii", 36, 40) === "data" && header.readUInt32LE(40) === audio.byteLength - voiceWavHeaderBytes;
}

export async function transcribeVoiceInput(key: string | undefined, audio: unknown, signal: AbortSignal, request = fetch): Promise<VoiceInputResult> {
  if (!key) return { ok: false, reason: "unconfigured" };
  if (!isVoiceWav(audio)) return { ok: false, reason: "invalidAudio" };
  if (signal.aborted) return { ok: false, reason: "cancelled" };
  const form = new FormData();
  form.set("file", new Blob([audio], { type: "audio/wav" }), "recording.wav");
  const deadline = AbortSignal.timeout(60_000);
  try {
    const response = await request("https://api.deepseek.com/v1/tools/asr", {
      method: "POST", headers: { Authorization: `Bearer ${key}` }, body: form,
      signal: AbortSignal.any([signal, deadline]), redirect: "error",
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      switch (response.status) {
        case 400: case 413: return { ok: false, reason: "invalidAudio" };
        case 401: case 403: return { ok: false, reason: "auth" };
        case 402: return { ok: false, reason: "balance" };
        case 408: case 504: return { ok: false, reason: "timeout" };
        case 429: case 503: return { ok: false, reason: "busy" };
        default: return { ok: false, reason: "unavailable" };
      }
    }
    const body = await response.json() as { text?: unknown } | null;
    if (signal.aborted) return { ok: false, reason: "cancelled" };
    if (typeof body?.text !== "string") return { ok: false, reason: "unavailable" };
    return { ok: true, text: body.text.trim() };
  } catch {
    return { ok: false, reason: signal.aborted ? "cancelled" : deadline.aborted ? "timeout" : "unavailable" };
  }
}
