export const WEB_ACCESS_PROVIDERS = ["deepseek", "tavily"] as const;
export type WebAccessProvider = typeof WEB_ACCESS_PROVIDERS[number];

export interface WebAccessSettings {
  provider: WebAccessProvider;
  keys: Record<WebAccessProvider, string>;
}

export type WebAccessChange =
  | { action: "select"; provider: WebAccessProvider }
  | { action: "saveKey"; provider: WebAccessProvider; key: string };

export interface WebAccessApi {
  get(): Promise<WebAccessSettings>;
  update(change: WebAccessChange): Promise<WebAccessSettings>;
  canReuseDeepSeekKey(): Promise<boolean>;
  useDeepSeekKey(): Promise<WebAccessSettings | null>;
}
