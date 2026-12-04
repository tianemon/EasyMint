import { z } from "zod";
import { getNativeConfig } from "./native-config";
import type { Store } from "./store";

const apiKeySchema = z.string().trim().min(1).max(512).regex(/^[\x21-\x7e]+$/u);

async function officialDeepSeekRuntime(store: Store) {
  const config = await getNativeConfig(store);
  const runtime = await config.getRuntime();
  const provider = config.view().apiProviders.configs.deepseek;
  if (!provider || provider.authType === "oauth" || !runtime.hasConfiguredAuth("deepseek")) return;
  // Model endpoints can override the provider's base URL. A gateway key belongs only to that gateway.
  const bases = [provider.baseUrl, runtime.getModel("deepseek", provider.model)?.baseUrl];
  if (bases.some(base => base && URL.parse(base)?.origin !== "https://api.deepseek.com")) return;
  return runtime;
}

export async function canReuseOfficialDeepSeekKey(store: Store): Promise<boolean> {
  return Boolean(await officialDeepSeekRuntime(store));
}

export async function getOfficialDeepSeekKey(store: Store): Promise<string | undefined> {
  const runtime = await officialDeepSeekRuntime(store);
  const credential = await runtime?.getAuth("deepseek");
  const key = apiKeySchema.safeParse(credential?.auth.apiKey);
  return key.success ? key.data : undefined;
}
