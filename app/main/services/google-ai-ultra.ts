import { googleAiUltraHostEnvironment } from "./google-ai-ultra-env";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";

export const GOOGLE_AI_ULTRA = "google-ai-ultra";

/** Google approves each Desktop OAuth client separately. Never use Pi CLI credentials.
 * Pi 1.9: packages/ai/README.md#oauth-providers and providers/google-ai-ultra.
 * Configuration is administrator-supplied process environment, never renderer settings.
 */
export function googleAiUltraSetup(env: NodeJS.ProcessEnv = googleAiUltraHostEnvironment()) {
  if (env.EASYMINT_GOOGLE_AI_ULTRA_APPROVED !== "true") return { ready: false as const, reason: "未启用经 Google 批准的 EasyMint 客户端，登录入口不可用。" };
  const clientId = env.EASYMINT_GOOGLE_AI_ULTRA_CLIENT_ID?.trim();
  const clientSecret = env.EASYMINT_GOOGLE_AI_ULTRA_CLIENT_SECRET?.trim();
  const userAgent = env.EASYMINT_GOOGLE_AI_ULTRA_USER_AGENT?.trim();
  if (!clientId || !clientSecret || !userAgent) return { ready: false as const, reason: "缺少 EasyMint 专用 OAuth 客户端或应用 User-Agent 配置。" };
  if (!/^EasyMint\/[0-9][A-Za-z0-9.+-]*$/i.test(userAgent)) return { ready: false as const, reason: "User-Agent 必须为 EasyMint/版本号。" };
  return { ready: true as const, clientId, clientSecret, userAgent };
}

export async function registerGoogleAiUltra(runtime: ModelRuntime, env: NodeJS.ProcessEnv = googleAiUltraHostEnvironment()): Promise<void> {
  const setup = googleAiUltraSetup(env);
  if (!setup.ready) {
    // coding-agent adds Pi CLI's own client even though pi-ai builtinProviders does not.
    // Override that entry before any auth refresh. An empty host provider prevents CLI
    // login/token reuse; unregisterProvider would restore the builtin and is not safe.
    const unavailable = () => { throw new Error(setup.reason); };
    runtime.registerNativeProvider({ id: GOOGLE_AI_ULTRA, name: "Google AI Ultra（未启用）",
      auth: {}, getModels: () => [], stream: unavailable, streamSimple: unavailable });
    await runtime.refresh({ allowNetwork: false });
    return;
  }
  const { googleAiUltraProvider } = await import("@earendil-works/pi-ai/providers/google-ai-ultra");
  const provider = googleAiUltraProvider({ clientId: setup.clientId, clientSecret: setup.clientSecret });
  // Provider headers are Pi's standard application-identity override. They apply only
  // to this provider, without relabeling any other provider's required client identity.
  runtime.registerNativeProvider({ ...provider, headers: { ...provider.headers, "User-Agent": setup.userAgent } });
  await runtime.refresh({ allowNetwork: false });
}
