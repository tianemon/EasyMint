import { useEffect, useId, useRef, useState } from "react";
import {
  WEB_ACCESS_PROVIDERS, WEB_FETCH_PROVIDERS,
  type WebAccessChange, type WebAccessProvider, type WebAccessSettings,
} from "@shared/web-access";
import { uiText, useUiLocale } from "../../lib/i18n";
import { useSettingsStore } from "../../stores/settings-store";
import { DeepSeekKeyReusePrompt } from "./DeepSeekKeyReusePrompt";

const EMPTY_KEYS: WebAccessSettings["keys"] = { deepseek: "", tavily: "", baidu: "", doubao: "" };
const KEY_PLACEHOLDERS: Record<WebAccessProvider, string> = {
  deepseek: "sk-...", tavily: "tvly-...", baidu: "API Key", doubao: "API Key",
};
const TAVILY_KEY_URL = "https://app.tavily.com/home";
const KEY_CONSOLE_URLS: Partial<Record<WebAccessProvider, string>> = {
  baidu: "https://console.bce.baidu.com/qianfan/ais/console/apiKey",
  doubao: "https://console.volcengine.com/search-infinity/api-key",
};

// Pricing follows https://docs.tavily.com/documentation/api-credits and the basic endpoints in api-clients.ts.
const tavilyQuota = [
  { get label() { return uiText("ui.WebCapabilityConfig.freeEachMonth"); }, get value() { return uiText("ui.extra.credits"); } },
  { get label() { return uiText("ui.ChatBlocks.search"); }, get value() { return uiText("ui.extra.searchCredits"); } },
  { get label() { return uiText("ui.WebCapabilityConfig.extract"); }, get value() { return uiText("ui.extra.extractCredits"); } },
  { get label() { return uiText("ui.WebCapabilityConfig.allowance"); }, get value() { return uiText("ui.extra.searchAllowance"); }, highlight: true },
];

export function shouldPersistWebKey(raw: string, loaded: boolean, persisted: string): boolean {
  return loaded && raw.trim() !== persisted;
}

function TavilyHint({ showQuotaHints }: { showQuotaHints: boolean }) {
  const hint = (
    <p className="text-[length:var(--text-2xs)] text-text-muted">
      {uiText("ui.WebCapabilityConfig.createAKeyAt")}{" "}
      <a href={TAVILY_KEY_URL} target="_blank" rel="noreferrer" className="text-accent hover:underline">app.tavily.com</a>{" "}
      {uiText("ui.WebCapabilityConfig.underApiKeysThenPasteItAbove")}
    </p>
  );
  return showQuotaHints ? (
    <div className="rounded-[var(--radius-lg)] bg-surface-hover px-2.5 py-1.5 space-y-1.5">
      {hint}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {tavilyQuota.map(entry => (
          <span key={entry.label} className={`inline-flex items-baseline gap-1 whitespace-nowrap text-[length:var(--text-2xs)] ${entry.highlight ? "text-accent" : "text-text-muted"}`}>
            {entry.label}
            <span className={`font-medium ${entry.highlight ? "text-accent" : "text-text-primary"}`}>{entry.value}</span>
          </span>
        ))}
      </div>
    </div>
  ) : hint;
}

export function WebCapabilityConfig({ showQuotaHints = false }: { showQuotaHints?: boolean }): JSX.Element {
  useUiLocale();
  const group = useId();
  const api = window.electronAPI.settings.webAccess;
  const deepSeekProvider = useSettingsStore(state => state.apiProviders?.configs.deepseek);
  const [settings, setSettings] = useState<WebAccessSettings>();
  const [drafts, setDrafts] = useState(EMPTY_KEYS);
  const [visibleKey, setVisibleKey] = useState<WebAccessProvider>();
  const [keyRequested, setKeyRequested] = useState<WebAccessProvider>();
  const [error, setError] = useState<"load" | "save" | "restart">();
  const [reuseAvailable, setReuseAvailable] = useState(false);
  const [importingKey, setImportingKey] = useState(false);
  const persisted = useRef<WebAccessSettings | undefined>(undefined);
  const pending = useRef(Promise.resolve());

  useEffect(() => {
    if (!api) { setError("load"); return; }
    let cancelled = false;
    void api.get().then(next => {
      if (cancelled) return;
      // In dev the renderer can reload before Electron has loaded the new settings contract.
      if (!WEB_ACCESS_PROVIDERS.every(provider => typeof next.keys?.[provider] === "string")
        || !WEB_FETCH_PROVIDERS.includes(next.fetchProvider)) {
        setError("restart");
        return;
      }
      persisted.current = next;
      setSettings(next);
      setDrafts(next.keys);
      setError(undefined);
    }).catch(() => { if (!cancelled) setError("load"); });
    return () => { cancelled = true; };
  }, [api]);

  const settingsLoaded = Boolean(settings);
  const deepSeekKey = settings?.keys.deepseek;
  useEffect(() => {
    setReuseAvailable(false);
    if (!settingsLoaded || deepSeekKey || !api?.canReuseDeepSeekKey) return;
    let cancelled = false;
    void api.canReuseDeepSeekKey().then(available => {
      if (!cancelled) setReuseAvailable(available);
    }).catch(() => { if (!cancelled) setReuseAvailable(false); });
    return () => { cancelled = true; };
  }, [api, deepSeekKey, deepSeekProvider, settingsLoaded]);

  function applySettings(next: WebAccessSettings) {
    persisted.current = next;
    setSettings(next);
    setError(undefined);
  }

  function enqueueSave(operation: () => Promise<void>): Promise<void> {
    setError(undefined);
    pending.current = pending.current.then(operation).catch(() => setError("save"));
    return pending.current;
  }

  async function persistKey(provider: WebAccessProvider, key: string) {
    const saved = persisted.current;
    if (!api || !saved || !shouldPersistWebKey(key, true, saved.keys[provider])) return;
    const next = await api.update({ action: "saveKey", provider, key });
    applySettings(next);
    setDrafts(previous => previous[provider] !== key ? previous : { ...previous, [provider]: next.keys[provider] });
  }

  function selectProvider(change: Exclude<WebAccessChange, { action: "saveKey" }>) {
    if (!api || !persisted.current) return;
    const { provider } = change;
    const key = provider === "off" ? "" : drafts[provider];
    if (provider !== "off" && !key.trim()) {
      setError(undefined);
      setKeyRequested(provider);
      document.getElementById(`${group}-${provider}-key`)?.focus();
      return;
    }
    setKeyRequested(undefined);
    void enqueueSave(async () => {
      if (provider !== "off") await persistKey(provider, key);
      const saved = persisted.current;
      if (change.provider === (change.action === "select" ? saved?.provider : saved?.fetchProvider)) return;
      applySettings(await api.update(change));
    });
  }

  function importDeepSeekKey() {
    if (!api?.useDeepSeekKey || importingKey) return;
    setImportingKey(true);
    void enqueueSave(async () => {
      if (persisted.current?.keys.deepseek) return;
      const next = await api.useDeepSeekKey();
      if (!next) {
        setReuseAvailable(false);
        setError("save");
        return;
      }
      applySettings(next);
      setVisibleKey(previous => previous === "deepseek" ? undefined : previous);
      setDrafts(previous => ({ ...previous, deepseek: next.keys.deepseek }));
    }).finally(() => setImportingKey(false));
  }

  const selected = settings?.provider ?? "tavily";
  return (
    <div className="min-w-0 space-y-4">
      {error === "restart" && <p role="alert" className="text-xs text-danger">{uiText("ui.WebCapabilityConfig.restartRequired")}</p>}
      <fieldset className="min-w-0 space-y-3">
        <legend className="pb-2 text-xs font-medium text-text-secondary">{uiText("ui.WebCapabilityConfig.searchProvider")}</legend>
        {WEB_ACCESS_PROVIDERS.map(provider => {
          const label = uiText(`ui.WebCapabilityConfig.provider.${provider}`);
          const keyConsoleUrl = KEY_CONSOLE_URLS[provider];
          const show = visibleKey === provider;
          const keyDisabled = !settings || (provider === "deepseek" && importingKey);
          const edited = shouldPersistWebKey(drafts[provider], Boolean(settings), settings?.keys[provider] ?? "");
          const needsKey = settings && !settings.keys[provider]
            && (keyRequested === provider || selected === provider || settings.fetchProvider === provider);
          return (
            <div key={provider} className="space-y-1.5">
              <label className="flex w-fit cursor-pointer items-center gap-2 text-xs font-medium text-text-primary">
                <input
                  type="radio" name={`${group}-search`} value={provider} checked={selected === provider} disabled={!settings}
                  className="accent-[var(--color-accent)]"
                  onChange={() => selectProvider({ action: "select", provider })}
                />
                {label}
              </label>
              <div className="flex items-center gap-2">
                <div className="relative min-w-0 flex-1">
                  <input
                    id={`${group}-${provider}-key`}
                    type={show ? "text" : "password"}
                    className="em-input w-full px-2 py-1.5 pr-7 text-text-primary text-xs"
                    aria-label={`${label} API Key`}
                    placeholder={KEY_PLACEHOLDERS[provider]}
                    autoComplete="off"
                    maxLength={512}
                    spellCheck={false}
                    disabled={keyDisabled}
                    value={drafts[provider]}
                    onChange={event => {
                      const key = event.currentTarget.value;
                      setDrafts(previous => ({ ...previous, [provider]: key }));
                    }}
                    onKeyDown={event => {
                      if (event.key !== "Enter") return;
                      event.preventDefault();
                      const key = event.currentTarget.value;
                      void enqueueSave(() => persistKey(provider, key));
                    }}
                  />
                  <button
                    type="button" disabled={keyDisabled}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 text-text-secondary hover:text-text-primary transition-colors"
                    onClick={() => setVisibleKey(show ? undefined : provider)}
                    aria-label={`${label} ${uiText(show ? "ui.WebCapabilityConfig.hideKey" : "ui.WebCapabilityConfig.showKey")}`}
                  >
                    {show ? (
                      <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0112 20c-7 0-11-8-11-8a18.45 18.45 0 015.06-5.94M9.9 4.24A9.12 9.12 0 0112 4c7 0 11 8 11 8a18.5 18.5 0 01-2.16 3.19m-6.72-1.07a3 3 0 11-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>
                    ) : (
                      <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
                    )}
                  </button>
                </div>
                {edited && (
                  <button
                    type="button" className="settings-action settings-action--compact shrink-0"
                    aria-label={uiText("ui.WebCapabilityConfig.saveKeyLabel", { provider: label })}
                    disabled={keyDisabled}
                    onClick={() => { void enqueueSave(() => persistKey(provider, drafts[provider])); }}
                  >
                    {uiText("voiceInput.save")}
                  </button>
                )}
              </div>
              {needsKey && <p role="status" className="text-[length:var(--text-2xs)] text-text-muted">{uiText("ui.WebCapabilityConfig.keyRequired", { provider: label })}</p>}
              {keyConsoleUrl && (
                <p className="text-[length:var(--text-2xs)]">
                  <a href={keyConsoleUrl} target="_blank" rel="noreferrer" className="text-accent hover:underline">
                    {uiText("ui.WebCapabilityConfig.manageProviderKey", { provider: label })}
                  </a>
                </p>
              )}
              {provider === "deepseek" ? (
                reuseAvailable && !deepSeekKey
                  ? <DeepSeekKeyReusePrompt disabled={importingKey} onConfirm={importDeepSeekKey} />
                  : <p className="text-[length:var(--text-2xs)] text-text-muted">{uiText("ui.WebCapabilityConfig.deepseekKeyHint")}</p>
              ) : provider === "tavily" && !settings?.keys.tavily && <TavilyHint showQuotaHints={showQuotaHints} />}
            </div>
          );
        })}
      </fieldset>
      <fieldset className="min-w-0 space-y-1.5">
        <legend className="pb-1 text-xs font-medium text-text-secondary">{uiText("ui.WebCapabilityConfig.fetchProvider")}</legend>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          {WEB_FETCH_PROVIDERS.map(provider => (
            <label key={provider} className="flex w-fit cursor-pointer items-center gap-2 text-xs font-medium text-text-primary">
              <input
                type="radio" name={`${group}-fetch`} value={provider}
                checked={(settings?.fetchProvider ?? "tavily") === provider} disabled={!settings}
                className="accent-[var(--color-accent)]"
              onChange={() => selectProvider({ action: "selectFetch", provider })}
              />
              {provider === "off" ? uiText("ui.WebCapabilityConfig.fetchOff") : uiText(`ui.WebCapabilityConfig.provider.${provider}`)}
            </label>
          ))}
        </div>
        {settings?.fetchProvider === "doubao" && (
          <p className="text-[length:var(--text-2xs)] text-text-muted">
            {uiText("ui.WebCapabilityConfig.doubaoFetchKeyHint")}
          </p>
        )}
      </fieldset>
      {error && error !== "restart" && (
        <p role="alert" className="text-xs text-danger">{uiText(error === "load" ? "ui.WebCapabilityConfig.loadFailed" : "ui.WebCapabilityConfig.saveFailed")}</p>
      )}
    </div>
  );
}
