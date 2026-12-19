import { normalizeContext } from "@earendil-works/pi-ai";
import { createFauxCore } from "@earendil-works/pi-ai/providers/faux";
import type { MemoryBackend } from "../memory/background";

/** Script the provider only. Pi still declares and invokes the actual tools. */
export function maintenanceRuntime(completeSimple: MemoryBackend["runtime"]["completeSimple"]): MemoryBackend["runtime"] {
  const provider = createFauxCore({ tokensPerSecond: 0 });
  return {
    completeSimple,
    streamSimple(model, context, options) {
      provider.setResponses([() => completeSimple(model, context, options)]);
      return provider.streamSimple(provider.getModel(), normalizeContext(context), options);
    },
  };
}
