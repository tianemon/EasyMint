import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { googleAiUltraSetup, registerGoogleAiUltra, GOOGLE_AI_ULTRA } from "./google-ai-ultra";

const approved = {
  EASYMINT_GOOGLE_AI_ULTRA_APPROVED: "true",
  EASYMINT_GOOGLE_AI_ULTRA_CLIENT_ID: "test-only.apps.googleusercontent.com",
  EASYMINT_GOOGLE_AI_ULTRA_CLIENT_SECRET: "test-only-not-a-secret",
  EASYMINT_GOOGLE_AI_ULTRA_USER_AGENT: "EasyMint/1.9.0",
};
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
it("does not register an unapproved or incomplete client, or substitute Pi's identity", async () => {
  const runtime = { registerNativeProvider: vi.fn(), refresh: vi.fn() };
  await registerGoogleAiUltra(runtime as never, {});
  await registerGoogleAiUltra(runtime as never, { ...approved, EASYMINT_GOOGLE_AI_ULTRA_APPROVED: "false" });
  await registerGoogleAiUltra(runtime as never, { ...approved, EASYMINT_GOOGLE_AI_ULTRA_CLIENT_SECRET: "" });
  await registerGoogleAiUltra(runtime as never, { ...approved, EASYMINT_GOOGLE_AI_ULTRA_USER_AGENT: "pi/1.9.0" });
  expect(runtime.registerNativeProvider).toHaveBeenCalledTimes(4);
  expect(runtime.registerNativeProvider.mock.calls.every(([provider]) => !provider.auth.oauth && provider.getModels().length === 0)).toBe(true);
  expect(googleAiUltraSetup({}).ready).toBe(false);
});
it("registers the real Pi 1.9 subscription provider and model catalog without signing in", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "em-google-ultra-")); roots.push(root);
  const runtime = await ModelRuntime.create({ modelsPath: null, authPath: path.join(root, "auth.json"), allowModelNetwork: false });
  // coding-agent includes the CLI client; the host must override it, not use it.
  await registerGoogleAiUltra(runtime, {});
  expect(runtime.getProvider(GOOGLE_AI_ULTRA)?.auth.oauth).toBeUndefined();
  expect(runtime.getModels(GOOGLE_AI_ULTRA)).toEqual([]);
  await registerGoogleAiUltra(runtime, approved);
  const provider = runtime.getProvider(GOOGLE_AI_ULTRA)!;
  expect(provider.auth.oauth).toBeDefined();
  expect(provider.auth.apiKey).toBeUndefined();
  expect(provider.headers?.["User-Agent"]).toBe("EasyMint/1.9.0");
  const models = runtime.getModels(GOOGLE_AI_ULTRA);
  expect(models.length).toBeGreaterThan(0);
  expect(models.every(model => model.api === "google-interactions")).toBe(true);
  expect(runtime.getModel(GOOGLE_AI_ULTRA, models[0].id)?.id).toBe(models[0].id);
  expect(await runtime.checkAuth(GOOGLE_AI_ULTRA)).toBeUndefined();
});
