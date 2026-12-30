export const WEB_ACCESS_PROVIDERS = ["deepseek", "tavily", "baidu", "doubao"] as const;
export type WebAccessProvider = typeof WEB_ACCESS_PROVIDERS[number];

export const WEB_FETCH_PROVIDERS = ["deepseek", "tavily", "doubao", "off"] as const;
export type WebFetchProvider = typeof WEB_FETCH_PROVIDERS[number];

export const WEB_ACCESS_PROVIDER_NAMES: Record<WebAccessProvider, string> = {
  deepseek: "DeepSeek",
  tavily: "Tavily",
  baidu: "百度千帆",
  doubao: "火山豆包",
};

export const WEB_KEY_URLS: Record<WebAccessProvider, string> = {
  tavily: "https://app.tavily.com/home",
  deepseek: "https://platform.deepseek.com/api_keys",
  baidu: "https://console.bce.baidu.com/qianfan/ais/console/apiKey",
  doubao: "https://console.volcengine.com/search-infinity/api-key",
};

export interface WebAccessSettings {
  provider: WebAccessProvider;
  fetchProvider: WebFetchProvider;
  keys: Record<WebAccessProvider, string>;
}

export type WebAccessChange =
  | { action: "select"; provider: WebAccessProvider }
  | { action: "selectFetch"; provider: WebFetchProvider }
  | { action: "saveKey"; provider: WebAccessProvider; key: string };

export function hasWebFetchKey({ fetchProvider, keys }: WebAccessSettings): boolean {
  return fetchProvider !== "off" && Boolean(keys[fetchProvider]);
}

export interface WebAccessApi {
  get(): Promise<WebAccessSettings>;
  update(change: WebAccessChange): Promise<WebAccessSettings>;
  canReuseDeepSeekKey(): Promise<boolean>;
  useDeepSeekKey(): Promise<WebAccessSettings | null>;
}

/** Manager RPC: only status comes back, never the secrets. */
export interface MiBoWebStatus {
  instanceId: string;
  revision: string;
  provider: WebAccessProvider;
  fetchProvider: WebFetchProvider;
  configured: Record<WebAccessProvider, boolean>;
  keyLengths?: Partial<Record<WebAccessProvider, number>>;
}
export type MiBoWebUpdate = { instanceId: string; revision: string } & (
  | { action: "saveKey"; provider: WebAccessProvider; key: string }
  | { provider: WebAccessProvider; fetchProvider: WebFetchProvider; keys: Partial<Record<WebAccessProvider, string>> }
);
