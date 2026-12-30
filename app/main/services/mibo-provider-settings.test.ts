import { expect, it, vi } from "vitest";
import type { ApiProvidersData } from "../../shared/platform-presets";
import type { Store } from "./store";
import { miBoProviderSettings } from "./mibo-provider-settings";

const fixture = vi.hoisted(() => ({ view: vi.fn(), saveProviders: vi.fn(), getRuntime: vi.fn() }));
vi.mock("./native-config", () => ({ getNativeConfig: async () => ({ ...fixture, getDefaultModel: () => "model" }) }));

it("shows stored model Key presence without returning secrets, and preserves unchanged keys on a scoped replacement", async () => {
  const configs: ApiProvidersData["configs"] = {
    a: { id: "a", presetId: "a", name: "A", apiKey: "old-key", model: "same", models: ["same"], createdAt: 1 },
    b: { id: "b", presetId: "b", name: "B", apiKey: "unmodified-key", model: "other", models: ["other"], createdAt: 2 },
  };
  let data: ApiProvidersData = { revision: "base", current: "b", configs };
  fixture.view.mockImplementation(() => ({ apiProviders: data }));
  fixture.saveProviders.mockImplementation(async (patch: ApiProvidersData) => { data = patch; });
  const profile = { profile: () => ({}), updateProfile: vi.fn() } as unknown as Parameters<typeof miBoProviderSettings>[1];
  const settings = miBoProviderSettings({} as Store, profile);
  const before = await settings.read();
  expect(before.configs.a).toMatchObject({ apiKey: "", keyConfigured: true, keyLength: "old-key".length });
  expect(JSON.stringify(before)).not.toMatch(/old-key|unmodified-key/);
  const saved = await settings.save({ ...before, configs: { ...before.configs, a: { ...before.configs.a, apiKey: "new-key" } } });
  expect(data.configs.a).toEqual({ ...configs.a, apiKey: "new-key" });
  expect(data.configs.b).toEqual(configs.b);
  expect(data.current).toBe("b");
  expect(saved.configs.a).toMatchObject({ apiKey: "", keyConfigured: true, keyLength: "new-key".length });
  expect(JSON.stringify(saved)).not.toMatch(/new-key|unmodified-key/);
});
