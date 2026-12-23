import { useState } from "react";
import { Download } from "lucide-react";
import { appText, uiText } from "../../lib/i18n";
import { Select } from "../Select";
import type { ProviderConfig } from "@shared/platform-presets";
import { sharedImageUrl } from "@shared/image-providers";
import type { CustomImageEndpoint } from "@shared/native-ai";

export function portableKey(key?: string) {
  return Boolean(key?.trim() && !key.trim().startsWith("!") && !/^[A-Z_][A-Z0-9_]*$/.test(key.trim()));
}

export function standaloneEndpoint(item: CustomImageEndpoint, providers: Record<string, ProviderConfig>) {
  const { keySource, ...copy } = item;
  if (!keySource) return copy;
  const provider = providers[keySource];
  if (
    !provider ||
    item.protocol === "template" ||
    !portableKey(provider.apiKey) ||
    sharedImageUrl(item.protocol, keySource, provider.baseUrl) !== item.baseUrl
  )
    return;
  return { ...copy, apiKey: provider.apiKey };
}

export function voiceKeyMatches(row: ProviderConfig, kind: "openai" | "qwen") {
  if (!portableKey(row.apiKey) || row.authType === "oauth") return false;
  if (!row.baseUrl) return kind === "openai" && row.id === "openai";
  try {
    const url = new URL(row.baseUrl);
    return (
      url.protocol === "https:" &&
      (kind === "openai"
        ? url.hostname === "api.openai.com"
        : url.hostname === "dashscope.aliyuncs.com" || url.hostname.endsWith(".cn-beijing.maas.aliyuncs.com"))
    );
  } catch {
    return false;
  }
}

type Choice = { value: string; label: string };
export function MiBoImport({
  options,
  apply,
  disabled,
  target,
}: {
  options: () => Promise<Choice[]>;
  apply: (id: string) => Promise<void>;
  disabled?: boolean;
  target?: string;
}) {
  const [items, setItems] = useState<Choice[]>();
  const [destination, setDestination] = useState(target);
  const [id, setId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  async function run() {
    if (busy || disabled) return;
    setBusy(true);
    setError("");
    setDone(false);
    try {
      if (!items) {
        if (target && window.electronAPI.mintBot.availability) {
          const link = (await window.electronAPI.mintBot.availability()).link;
          if (link?.instanceId && link.instanceId !== target)
            throw new Error(uiText("mintbot.importChanged"));
          setDestination(link?.address || target);
        }
        const list = await options();
        if (!list.length) {
          setError(uiText("mintbot.importEmpty"));
          return;
        }
        setItems(list);
        setId(list[0]!.value);
      } else {
        await apply(id);
        setItems(undefined);
        setDone(true);
      }
    } catch (reason) {
      setError(appText(reason instanceof Error ? reason.message : String(reason)));
      setItems(undefined);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="mibo-import flex flex-wrap items-center gap-2 text-xs" data-expanded={!!items || !!error || done}>
      {items && (
        <>
          <div className="min-w-0 flex-[1_0_10rem] max-w-full">
            <Select
              block
              borderless
              aria-label={uiText("mintbot.importFrom")}
              disabled={busy || disabled}
              value={id}
              options={items}
              onChange={setId}
            />
          </div>
          {target && (
            <span className="text-text-secondary break-all">
              {uiText("mintbot.importTarget", { host: destination ?? target })}
            </span>
          )}
        </>
      )}
      <button
        type="button"
        className="settings-action settings-action--compact"
        disabled={disabled || busy}
        onClick={() => void run()}
      >
        <Download size={14} />
        {uiText(items ? "mintbot.importConfirm" : "mintbot.importFrom")}
      </button>
      {items && (
        <button
          type="button"
          className="settings-action settings-action--compact"
          disabled={busy}
          onClick={() => setItems(undefined)}
        >
          {uiText("common.cancel")}
        </button>
      )}
      {error && (
        <span role="alert" className="text-danger">
          {error}
        </span>
      )}
      {done && (
        <span role="status" className="text-text-secondary">
          {uiText(target ? "mintbot.importAdded" : "mintbot.importDraft")}
        </span>
      )}
    </div>
  );
}
