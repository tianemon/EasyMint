import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxThinking, type FauxResponseFactory } from "@earendil-works/pi-ai/providers/faux";
import type { Model, Api } from "@earendil-works/pi-ai";
import { completePromptOptimization, PROMPT_OPTIMIZATION_INSTRUCTIONS } from "./prompt-optimization";

it("makes one SDK request with the chosen model and thinking level, the fixed instruction, and the untouched draft", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "em-prompt-optimization-"));
  try {
    const runtime = await ModelRuntime.create({ modelsPath: null, authPath: path.join(root, "auth.json"), allowModelNetwork: false });
    const faux = fauxProvider({
      provider: "prompt-fixture",
      models: [{ id: "global-default" }, { id: "selected-in-chat", reasoning: true }],
      tokensPerSecond: 0,
    });
    runtime.registerNativeProvider(faux.provider);
    await runtime.refresh({ allowNetwork: false });
    const draft = "  导出的 CSV 是空的。\n先排查原因，暂时不要改代码。  ";
    const receive = vi.fn<FauxResponseFactory>((context, options, _state, model) => {
      expect(model.id).toBe("selected-in-chat");
      expect(options?.reasoning).toBe("high");
      expect(context.messages).toEqual([
        expect.objectContaining({ role: "system", content: PROMPT_OPTIMIZATION_INSTRUCTIONS }),
        expect.objectContaining({ role: "user", content: draft }),
      ]);
      const system = context.messages[0];
      expect(system?.role === "system" ? system.toolsAdded ?? [] : []).toHaveLength(0);
      return fauxAssistantMessage([fauxThinking("internal reasoning"), fauxText("请排查 CSV 导出为空的原因。本轮只做排查。")]);
    });
    faux.setResponses([receive]);
    const model = runtime.getModel("prompt-fixture", "selected-in-chat")!;
    const result = await completePromptOptimization(runtime, model, draft, "high", new AbortController().signal);
    expect(result).toBe("请排查 CSV 导出为空的原因。本轮只做排查。");
    expect(receive).toHaveBeenCalledTimes(1);
    expect(faux.state.callCount).toBe(1);
    expect(await readdir(root)).not.toContain("sessions");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("keeps thinking off and rejects an incomplete rewrite", async () => {
  const model = { id: "fixture", reasoning: true } as Model<Api>;
  const completeSimple = vi.fn(async () => fauxAssistantMessage("partial", { stopReason: "length" }));
  const signal = new AbortController().signal;
  await expect(completePromptOptimization({ completeSimple }, model, "check this", "off", signal)).rejects.toThrow();
  expect(completeSimple).toHaveBeenCalledOnce();
  expect(completeSimple).toHaveBeenCalledWith(model, expect.anything(), { signal, reasoning: undefined });
});
