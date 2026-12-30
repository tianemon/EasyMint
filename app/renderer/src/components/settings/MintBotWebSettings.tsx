import { MiBoImport } from "./MiBoImport";
import { KeyStorageHelp, SecretInput } from "./SecretInput";
import { useCallback, useEffect, useRef, useState } from "react";
import { WEB_ACCESS_PROVIDERS, WEB_FETCH_PROVIDERS,
  type MiBoWebStatus, type MiBoWebUpdate, type WebAccessProvider, type WebFetchProvider } from "@shared/web-access";
import { appText, uiText } from "../../lib/i18n";
import { Select } from "../Select";

const searchLabel = "ui.WebCapabilityConfig.searchProvider";
const fetchLabel = "ui.WebCapabilityConfig.fetchProvider";

export function MintBotWebSettings() {
  const api = window.electronAPI.mintBot;
  const [saved, setSaved] = useState<MiBoWebStatus>();
  const [provider, setProvider] = useState<WebAccessProvider>("tavily");
  const [fetchProvider, setFetch] = useState<WebFetchProvider>("tavily");
  const [drafts, setDrafts] = useState<Partial<Record<WebAccessProvider, string>>>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const stamp = useRef(0);
  const busyRef = useRef(false);

  const load = useCallback(async () => {
    const request = ++stamp.current;
    setDrafts({});
    setError("");
    setSaved(undefined);
    try {
      const next = await api.hostWebSettings();
      if (stamp.current !== request) return;
      setSaved(next); setProvider(next.provider); setFetch(next.fetchProvider);
    } catch {
      if (stamp.current === request) setError(uiText("mintbot.hostWeb.failed"));
    }
  }, [api]);

  useEffect(() => { void load(); return () => { ++stamp.current; }; }, [load]);

  const routingChanged = Boolean(saved && (saved.provider !== provider || saved.fetchProvider !== fetchProvider));
  const [operation, setOperation] = useState<WebAccessProvider | "routing">();
  const [feedback, setFeedback] = useState<{ target: WebAccessProvider | "routing"; error?: string; text?: string }>();
  async function save(keyProvider?: WebAccessProvider) {
    if (!saved || busyRef.current) return;
    const key = keyProvider ? drafts[keyProvider]?.trim() : undefined;
    if (keyProvider ? !key : !routingChanged) return;
    const request = ++stamp.current, target = keyProvider ?? "routing";
    const binding = { instanceId: saved.instanceId, revision: saved.revision };
    const change: MiBoWebUpdate = keyProvider && key
      ? { ...binding, action: "saveKey", provider: keyProvider, key }
      : { ...binding, provider, fetchProvider, keys: {} };
    busyRef.current = true; setBusy(true); setOperation(target); setFeedback(undefined); setError("");
    try {
      const next = await api.saveHostWebSettings(change);
      if (stamp.current !== request) return;
      setSaved(next);
      if (keyProvider) setDrafts(previous => ({ ...previous, [keyProvider]: "" }));
      else { setProvider(next.provider); setFetch(next.fetchProvider); }
      setFeedback({ target, text: keyProvider ? uiText("mintbot.hostWeb.keySaved") : uiText("mintbot.hostWeb.routingSaved") });
    } catch (reason) {
      if (stamp.current === request) setFeedback({ target, error: appText(reason instanceof Error ? reason.message : String(reason)) });
    } finally {
      busyRef.current = false;
      if (stamp.current === request) { setBusy(false); setOperation(undefined); }
    }
  }

  function result(target: WebAccessProvider | "routing") {
    if (feedback?.target !== target) return null;
    return <p role={feedback.error ? "alert" : "status"} className={feedback.error ? "text-xs text-danger" : "text-xs text-text-secondary"}>
      {feedback.error ?? feedback.text}
    </p>;
  }

  return <section className="mibo-tool-group" aria-label={uiText("mintbot.hostWeb.title")}>
    <div className="mibo-tool-heading">
      <h3>{uiText("mintbot.hostWeb.title")}</h3>
      {saved && <MiBoImport key={saved.revision} disabled={busy} options={async()=>{
        const web=await window.electronAPI.settings.webAccess.get();
        const choices = WEB_ACCESS_PROVIDERS.filter(id => web.keys[id] && !saved.configured[id] && !drafts[id]).map(id => ({
          value: String(id), label: uiText(`ui.WebCapabilityConfig.provider.${id}`) + " API Key",
        }));
        if (!routingChanged && (web.provider !== provider || web.fetchProvider !== fetchProvider)) {
          const search = uiText(`ui.WebCapabilityConfig.provider.${web.provider}`);
          const fetch = web.fetchProvider === "off" ? uiText("ui.WebCapabilityConfig.fetchOff")
            : uiText(`ui.WebCapabilityConfig.provider.${web.fetchProvider}`);
          choices.push({value:"routing",label:uiText(searchLabel)+" · "+search+" / "+uiText(fetchLabel)+" · "+fetch});
        }
        return choices;
      }} apply={async id=>{
        const source=await window.electronAPI.settings.webAccess.get();
        if (id === "routing") {
          if (routingChanged || (source.provider === provider && source.fetchProvider === fetchProvider))
            throw new Error(uiText("mintbot.importChanged"));
          setProvider(source.provider);
          setFetch(source.fetchProvider);
          setFeedback(undefined);
          return;
        }
        const service=id as WebAccessProvider;
        const key=source.keys[service];
        if(!key || saved.configured[service] || drafts[service])throw new Error(uiText("mintbot.importChanged"));
        setDrafts(previous=>previous[service] ? previous : {...previous,[service]:key});setFeedback(undefined);
      }}/>}
    </div>
    {saved ? <>
      <div className="mintbot-setting-field">
        <label htmlFor="mintbot-host-search">{uiText(searchLabel)}</label>
        <Select id="mintbot-host-search" block borderless menuClassName="mintbot-settings-options" value={provider} disabled={busy}
          options={WEB_ACCESS_PROVIDERS.map(value => ({ value, label: uiText(`ui.WebCapabilityConfig.provider.${value}`) }))}
          onChange={value => { setProvider(value as WebAccessProvider); setError(""); }} />
      </div>
      <div className="mintbot-setting-field">
        <label htmlFor="mintbot-host-fetch">{uiText(fetchLabel)}</label>
        <Select id="mintbot-host-fetch" block borderless menuClassName="mintbot-settings-options" value={fetchProvider} disabled={busy}
          options={WEB_FETCH_PROVIDERS.map(value => ({
            value, label: value === "off" ? uiText("ui.WebCapabilityConfig.fetchOff") : uiText(`ui.WebCapabilityConfig.provider.${value}`),
          }))}
          onChange={value => { setFetch(value as WebFetchProvider); setError(""); }} />
      </div>
      {fetchProvider === provider && <p className="text-xs text-text-secondary">{uiText("mintbot.hostWeb.shared")}</p>}
      {routingChanged && <button className="settings-action settings-action--compact" type="button" disabled={busy} onClick={() => void save()}>
        {uiText(operation === "routing" ? "mintbot.hostWeb.saving" : "mintbot.hostWeb.saveRouting")}
      </button>}
      {result("routing")}
      {WEB_ACCESS_PROVIDERS.map(id => {
        const label = uiText(`ui.WebCapabilityConfig.provider.${id}`);
        return <form className="space-y-1.5" key={id} onSubmit={event => { event.preventDefault(); void save(id); }}>
          <div className="flex flex-wrap items-center gap-1">
          <label className="text-xs font-medium text-text-primary" htmlFor={`mintbot-host-key-${id}`}>
            {label} API Key · {uiText(saved.configured[id] ? "mintbot.hostWeb.configured" : "mintbot.hostWeb.unconfigured")}
          </label>
          <KeyStorageHelp name={label+" API Key"} host />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <SecretInput configured={saved.configured[id]} savedLength={saved.keyLengths?.[id]} containerClass="flex-[1_0_8rem] max-w-full" id={`mintbot-host-key-${id}`} className="em-input w-full px-2 py-1.5 text-xs"
              maxLength={512} disabled={busy} spellCheck={false} placeholder={uiText("mintbot.hostWeb.keyPlaceholder")}
              value={drafts[id] ?? ""} onChange={event => { const key = event.currentTarget.value; setDrafts(previous => ({ ...previous, [id]: key })); }} />
            <button type="submit" className="settings-action settings-action--compact shrink-0" disabled={busy || !drafts[id]?.trim()}
              aria-label={uiText("ui.WebCapabilityConfig.saveKeyLabel", { provider: label })}>
              {uiText(operation === id ? "mintbot.hostWeb.saving" : "voiceInput.save")}
            </button>
          </div>
          {result(id)}
        </form>;
      })}
    </> : error && <button className="settings-action" type="button" onClick={() => void load()}>{uiText("mintbot.hostWeb.retry")}</button>}
    {error && <p role="alert" className="text-xs text-danger">{error}</p>}
  </section>;
}
