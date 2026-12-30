import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { Store } from "./store";
import { transcribeVoiceInput } from "./voice-input";

function wav(): ArrayBuffer {
  const audio = new ArrayBuffer(46);
  const header = Buffer.from(audio);
  header.write("RIFF"); header.writeUInt32LE(38, 4);
  header.write("WAVEfmt ", 8); header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22); header.writeUInt32LE(16_000, 24);
  header.writeUInt32LE(32_000, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
  header.write("data", 36); header.writeUInt32LE(2, 40);
  return audio;
}

it("stores the voice key independently and keeps it outside the shared settings and environment keys", () => {
  const dir=mkdtempSync(path.join(os.tmpdir(), "em-voice-config-"));
  try {
    const store = new Store(dir);
    store.saveSettings({ ...store.getSettings(), apiKeys: { TAVILY_API_KEY: "fixture-web" } });
    store.saveVoiceInputKey("fixture-voice");
    store.saveSettings({ ...store.getSettings(), lastProjectId: "project-test" });
    const reopened = new Store(dir);
    expect(reopened.getVoiceInputKey()).toBe("fixture-voice");
    expect(reopened.getSettings().apiKeys).toMatchObject({ TAVILY_API_KEY: "fixture-web" });
    expect(JSON.stringify(reopened.getSettings())).not.toContain("fixture-voice");
    reopened.saveVoiceInputKey("");
    expect(store.getVoiceInputKey()).toBeUndefined();
    expect(readFileSync(path.join(dir, "em-settings.json"), "utf8")).not.toContain("fixture-voice");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("posts a single PCM WAV to DeepSeek and returns only the transcript", async () => {
  const audio = wav();
  const http = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    expect(url).toBe("https://api.deepseek.com/v1/tools/asr");
    expect(init).toMatchObject({ headers:{Authorization:"Bearer fixture-voice"},method:"POST",redirect:"error" });
    const file = (init?.body as FormData).get("file") as File;
    expect(file.name).toBe("recording.wav");
    expect(file.type).toBe("audio/wav");
    expect(await file.arrayBuffer()).toEqual(audio);
    return Response.json({ text: "  原样转写这句话。  ", duration_ms: 1000, request_id: "fixture" });
  });
  const signal = new AbortController().signal;
  await expect(transcribeVoiceInput(undefined, audio, signal, http)).resolves.toEqual({ok:false,reason:"unconfigured"});
  await expect(transcribeVoiceInput("fixture-voice", new ArrayBuffer(46), signal, http)).resolves.toEqual({ok:false,reason:"invalidAudio"});
  expect(http).not.toHaveBeenCalled();
  await expect(transcribeVoiceInput("fixture-voice", audio, signal, http)).resolves.toEqual({ok:true,text:"原样转写这句话。"});
  expect(http).toHaveBeenCalledOnce();
});

it("cancels the in-flight request without returning a transcript", async () => {
  const controller = new AbortController();
  const http = vi.fn((_url, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
  }));
  const result = transcribeVoiceInput("fixture-voice", wav(), controller.signal, http);
  controller.abort();
  await expect(result).resolves.toEqual({ok:false,reason:"cancelled"});
});
