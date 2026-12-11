import fs from "node:fs";
import p from "node:path";
import { emHome } from "../utils/paths";
import { getNativeConfig } from "./native-config";
import { createProviderUsageService } from "./provider-usage";
import type { Store } from "./store";

const services = new WeakMap<Store, ReturnType<typeof createProviderUsageService>>();

/** Desktop UI and paired mobile reads share credential lookup, the cache, and in-flight requests. */
export function getDesktopProviderUsage(store: Store) {
  const existing = services.get(store);
  if (existing) return existing;
  const service = createProviderUsageService({
    providers: () => store.getSettings().apiProviders,
    snapshotFile: p.join(emHome(), "usage-snapshots.json"),
    codex: async force => (await import("./codex-usage")).fetchCodexQuota(store, {force}),
    auth: async config => {
      if (config.presetId === "openai-codex") {
        const auth = (await import("./codex-usage")).readCodexQuotaAuth(store, true);
        return auth ? {token:auth.access,type:"oauth",accountId:auth.accountId,subject:auth.subject} : undefined;
      }
      const repository = await getNativeConfig(store);
      if (config.presetId === "github-copilot" && config.authType === "oauth") {
        // The user-entitlement API takes the original GitHub token, not Copilot's short-lived inference token.
        const credentials = JSON.parse(fs.readFileSync(repository.files.auth, "utf8")) as Record<string, {type?: string; refresh?: string; enterpriseUrl?: string}>;
        const credential = credentials[config.id];
        return credential?.type === "oauth" && typeof credential.refresh === "string"
          ? { token: credential.refresh, type: "oauth", enterpriseUrl: credential.enterpriseUrl } : undefined;
      }
      const runtime = await repository.getRuntime();
      const resolved = await runtime.getAuth(config.id);
      return resolved?.auth.apiKey ? {token:resolved.auth.apiKey,type:config.authType === "oauth" ? "oauth" : "api_key"} : undefined;
    },
  });
  services.set(store, service);
  return service;
}
