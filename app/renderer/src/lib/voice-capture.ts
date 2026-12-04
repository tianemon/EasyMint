import { voiceMaxSeconds, voiceSampleRate, voiceWavHeaderBytes } from "@shared/voice-input";
import processorUrl from "./voice-input.worklet.js?url&no-inline";

const maxSamples = voiceSampleRate * voiceMaxSeconds;

export function appendVoiceTranscript(draft: string, transcript: string): string {
  return draft && !/\s$/u.test(draft) ? draft + "\n" + transcript : draft + transcript;
}

export function encodeVoiceWav(chunks: readonly Float32Array[]): ArrayBuffer | undefined {
  const samples = Math.min(maxSamples, chunks.reduce((total, chunk) => total + chunk.length, 0));
  if (!samples) return undefined;
  const buffer = new ArrayBuffer(voiceWavHeaderBytes + samples * 2);
  const bytes = new Uint8Array(buffer);
  const data = new DataView(buffer);
  const labels = new TextEncoder();
  bytes.set(labels.encode("RIFF"), 0);
  data.setUint32(4, buffer.byteLength - 8, true);
  bytes.set(labels.encode("WAVEfmt "), 8);
  data.setUint32(16, 16, true);
  data.setUint16(20, 1, true);
  data.setUint16(22, 1, true);
  data.setUint32(24, voiceSampleRate, true);
  data.setUint32(28, voiceSampleRate * 2, true);
  data.setUint16(32, 2, true);
  data.setUint16(34, 16, true);
  bytes.set(labels.encode("data"), 36);
  data.setUint32(40, samples * 2, true);
  let written = 0;
  for (const chunk of chunks) {
    for (let index = 0; index < chunk.length && written < samples; index++) {
      const sample = Math.max(-1, Math.min(1, chunk[index]!));
      data.setInt16(voiceWavHeaderBytes + written * 2, sample < 0 ? sample * 32768 : sample * 32767, true);
      written++;
    }
    if (written === samples) break;
  }
  return buffer;
}

export interface VoiceCapture {
  level(): number;
  stop(): Promise<ArrayBuffer | undefined>;
}

export async function startVoiceCapture(signal: AbortSignal, onLimit: () => void, onDeviceEnded: () => void): Promise<VoiceCapture> {
  signal.throwIfAborted();
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
  const tracks = stream.getTracks();
  let context: AudioContext | undefined;
  let source: MediaStreamAudioSourceNode | undefined;
  let processor: AudioWorkletNode | undefined;
  let finishFlush: (() => void) | undefined;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    signal.removeEventListener("abort", release);
    finishFlush?.();
    for (const track of tracks) {
      track.removeEventListener("ended", onDeviceEnded);
      track.stop();
    }
    processor?.port.close();
    source?.disconnect();
    processor?.disconnect();
    void context?.close().catch(() => {});
  };
  signal.addEventListener("abort", release, { once: true });
  try {
    signal.throwIfAborted();
    for (const track of tracks) track.addEventListener("ended", onDeviceEnded, { once: true });
    context = new AudioContext({ sampleRate: voiceSampleRate });
    await context.audioWorklet.addModule(processorUrl);
    signal.throwIfAborted();
    source = context.createMediaStreamSource(stream);
    const node = processor = new AudioWorkletNode(context, "voice-pcm-capture", { channelCount: 1, channelCountMode: "explicit" });
    const chunks: Float32Array[] = [];
    let count = 0;
    let level = 0;
    node.port.onmessage = ({ data }: MessageEvent<Float32Array | null>) => {
      if (data === null) { finishFlush?.(); return; }
      if (count >= maxSamples) return;
      chunks.push(data);
      count += data.length;
      let energy = 0;
      for (const sample of data) energy += sample * sample;
      level = Math.min(1, Math.sqrt(energy / data.length) * 5);
      if (count >= maxSamples) onLimit();
    };
    // Connect to keep the processor scheduled. Its output is silent.
    source.connect(node).connect(context.destination);
    await context.resume();
    signal.throwIfAborted();
    return { level: () => level, async stop() {
      if (released) return;
      try {
        await new Promise<void>((resolve) => {
          const timer = window.setTimeout(resolve, 250);
          finishFlush = () => { window.clearTimeout(timer); resolve(); };
          node.port.postMessage("flush");
        });
      } finally { release(); }
      if (!signal.aborted) return encodeVoiceWav(chunks);
    } };
  } catch (error) {
    release();
    throw error;
  }
}
