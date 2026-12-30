import { z } from "zod";
import type { MiBoProviderCatalog } from "../../shared/mibo-runtime";
import type { ApiProvidersData, ProviderConfig } from "../../shared/platform-presets";
import type { mintBotProfileStore } from "./mintbot-profile";
import { getNativeConfig } from "./native-config";
import { supportedThinkingLevelsOfSpec } from "./pi-init-static";
import type { Store } from "./store";

const provider = z.object({
  id: z.string().min(1), presetId: z.string().min(1), name: z.string(), apiKey: z.string(),
  model: z.string(), models: z.array(z.string()), createdAt: z.number(),
}).passthrough();
const settings = z.object({
  current: z.string().nullable(), revision: z.string(), configs: z.record(z.string(), provider),
}).strict();
const copiedProvider = z.object({
  addOnly: z.literal(true).optional(),
  id: z.string().min(1).max(128), provider: z.record(z.string(), z.unknown()).optional(),
  apiKey: z.string().optional(), model: z.string(),
}).strict();

function redactKeys(data: ApiProvidersData): ApiProvidersData & { configs: Record<string, ProviderConfig & { keyConfigured: boolean }> } {
  return {
    ...data,
    configs: Object.fromEntries(Object.entries(data.configs).map(([id, config]) => [id, { ...config, apiKey: "", keyConfigured: Boolean(config.apiKey), keyLength: config.apiKey?.length ?? 0 }])),
  };
}

export function miBoProviderSettings(store: Store, profile: ReturnType<typeof mintBotProfileStore>) {
  return {
    async configured() {
      return (await getNativeConfig(store)).providersForCopy().providers.length > 0;
    },
    async copy(raw: unknown) {
      const config = await getNativeConfig(store);
      const { id, provider, apiKey, model } = copiedProvider.parse(raw);
      return config.applyProviderCopy({ id, provider, apiKey, model });
    },
    async read() {
      const config = await getNativeConfig(store);
      await config.getRuntime();
      return redactKeys(config.view().apiProviders);
    },
    async save(raw: unknown) {
      const input = settings.parse(raw) as ApiProvidersData;
      const config = await getNativeConfig(store);
      await config.getRuntime();
      const before = config.view().apiProviders;
      const configs = Object.fromEntries(Object.entries(input.configs).map(([id, inputRow]) => {
        const { keyConfigured: _displayOnly, keyLength: _length, ...row } = inputRow as ProviderConfig & { keyConfigured?: boolean; keyLength?: number };
        return [id, { ...row, apiKey: row.apiKey || before.configs[id]?.apiKey || "" }];
      }));
      await config.saveProviders({ ...input, configs });
      const selection = profile.profile().model;
      if (selection && (before.current !== input.current ||
        before.configs[selection.provider]?.model !== configs[selection.provider]?.model ||
        !config.getDefaultModel() || !configs[selection.provider]?.models.includes(selection.id))) {
        profile.updateProfile({ model: undefined });
      }
      return redactKeys(config.view().apiProviders);
    },
    async catalog(raw: unknown): Promise<MiBoProviderCatalog> {
      const id = z.string().min(1).max(128).parse(raw);
      const runtime = await (await getNativeConfig(store)).getRuntime();
      const provider = runtime.getProvider(id);
      const models = runtime.getModels(id);
      return {
        info: provider ? { name: provider.name, baseUrl: models[0]?.baseUrl, apis: [...new Set(models.map(model => model.api))] } : null,
        models: models.map(model => ({ id: model.id, name: model.name, contextWindow: model.contextWindow,
          thinking: supportedThinkingLevelsOfSpec(model) })),
      };
    },
  };
}
