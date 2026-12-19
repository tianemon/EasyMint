import { getProviderStaticModels } from "./pi-init-static";
/** Runtime and UI read the same pi-native configuration. No startup file generation. */
import { Store } from "./store";
import { getSettingsManagerClass } from "./pi-sdk";
import { getNativeConfig } from "./native-config";
import type { Model } from "@earendil-works/pi-ai";

export async function getModelRuntime(store: Store) {
  return (await getNativeConfig(store)).getRuntime();
}

export async function getSettingsManager(cwd: string, agentDir: string) {
  const SM = await getSettingsManagerClass();
  const mgr = await SM.create(cwd, agentDir);
  // EM permits Pi's running-only warming or an explicit opt-out, never idle warming.
  mgr.getCacheWarmingMode = () => {
    const configured = mgr.getGlobalSettings().cacheWarming;
    return configured === "off" ? "off" : "streaming";
  };
  return mgr;
}

export async function getActiveModel(store: Store): Promise<Model<any> | null> {
  const repo = await getNativeConfig(store);
  await repo.getRuntime();
  return repo.getDefaultModel();
}

export async function getPiProviders(store = new Store()): Promise<Array<{ id: string; name: string; baseUrl?: string }>> {
  const rt = await getModelRuntime(store);
  return rt.getProviders().filter(p => p.id !== "google-ai-ultra" || !!p.auth.oauth).map(p => ({ id: p.id, name: p.name, baseUrl: rt.getModels(p.id)[0]?.baseUrl }));
}
export async function getPiModels(providerId: string, store = new Store()) {
  const rt = await getModelRuntime(store);
  const catalog = providerId === "openai-codex" ? getProviderStaticModels(providerId) : undefined;
  return rt.getModels(providerId).map(m => ({ id: m.id, name: m.name, contextWindow: m.contextWindow,
    ...(catalog && { defaultContextWindow: catalog.get(m.id)?.contextWindow as number | undefined }) }));
}
export async function getPiProviderInfo(providerId: string, store = new Store()) {
  const rt = await getModelRuntime(store);
  const provider = rt.getProvider(providerId);
  if (!provider) return null;
  const models = rt.getModels(providerId);
  return { name: provider.name, baseUrl: models[0]?.baseUrl, apis: [...new Set(models.map(m => m.api))] };
}
