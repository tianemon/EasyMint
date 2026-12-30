import { KeyStorageHelp, keyLengthOf, SecretInput } from "./SecretInput";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ImageModelPicker } from "./ImageModelPicker";
import type { ApiProvidersData } from "@shared/platform-presets";
import { IMAGE_PRESETS, sharedImageUrl, type ImageProvider } from "@shared/image-providers";
import { BRAND_BY_PI_ID } from "../../lib/provider-brands";
import { CUSTOM_IMAGE_PREFIX, type CustomImageEndpoint } from "@shared/native-ai";
import { Select } from "../Select";
import { DialogCloseButton } from "../ui/DialogCloseButton";
import { hasOpenModal } from "../ui/Modal";
import { uiText, useUiLocale } from "../../lib/i18n";

const AUTHS = [
  { value: "bearer", label: "pi.authBearer" },
  { value: "x-api-key", label: "pi.authXApiKey" },
  { value: "header", label: "pi.authHeader" },
];

function validate(endpoint: CustomImageEndpoint): string {
  const missing = (key: string) => uiText("pi.endpointFieldRequired", { v0: uiText(key) });
  if (!endpoint.baseUrl) return missing("pi.endpointBaseUrl");
  let url: URL;
  try {
    url = new URL(endpoint.baseUrl);
  } catch {
    return uiText("pi.endpointUrlInvalid");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return uiText("pi.endpointUrlInvalid");
  if (!endpoint.model) return missing("pi.endpointModel");
  if (endpoint.protocol === "template") {
    if (!endpoint.path) return missing("pi.endpointPath");
    if (!endpoint.body) return missing("pi.endpointBody");
    if (!endpoint.imagePath) return missing("pi.endpointImagePath");
    if (endpoint.auth === "header" && !endpoint.headerName) return missing("pi.endpointHeaderName");
  }
  return "";
}

/** 形制与 ProviderFormDialog 一致：遮罩 + 面板面，头尾不用色块分区，Esc 用捕获阶段让位上层弹窗。 */
export function CustomImageEndpointDialog({
  host = false,
  initial,
  onSave,
  onClose,
  providers,
  relay = [],
}: {
  host?: boolean;
  providers?: ApiProvidersData;
  relay?: string[];
  initial?: CustomImageEndpoint | null;
  onSave: (endpoint: CustomImageEndpoint) => void | Promise<void>;
  onClose: () => void;
}): JSX.Element {
  useUiLocale();
  const keyId = useId();
  const preset = (kind: CustomImageEndpoint["protocol"]) => {
    if (kind === "template") return { baseUrl: "", model: "", keySource: undefined };
    const spec = IMAGE_PRESETS[kind];
    const matches = Object.values(providers?.configs ?? {}).filter(
      (cfg) =>
        (cfg.apiKey || ("keyConfigured" in cfg && cfg.keyConfigured)) &&
        cfg.authType !== "oauth" &&
        sharedImageUrl(kind, cfg.id, cfg.baseUrl),
    );
    const cfg = matches.find((m) => m.id === kind) ?? (matches.length === 1 ? matches[0] : undefined);
    return {
      baseUrl: (cfg && sharedImageUrl(kind, cfg.id, cfg.baseUrl)) || spec.url,
      model: kind === "openrouter" ? (relay[0] ?? "") : (spec.models[0] ?? ""),
      keySource: cfg?.id,
    };
  };

  const domestic: ImageProvider[] = ["ark", "bailian", "siliconflow", "tokenhub", "bigmodel"];
  const overseas: ImageProvider[] = ["openai", "google", "openrouter"];
  const firstKind = initial?.protocol ?? [...domestic, ...overseas].find((kind) => preset(kind).keySource) ?? "ark";
  const first = initial ?? preset(firstKind);
  const [protocol, setProtocol] = useState(firstKind);
  const providerName = (kind: ImageProvider) =>
    domestic.includes(kind)
      ? uiText("pi.imageVendor." + kind)
      : kind === "compatible"
        ? uiText("pi.protocolOpenai")
        : IMAGE_PRESETS[kind].name;
  const group = (key: string, items: ImageProvider[]) => [
    { value: key, label: uiText(key), disabled: true },
    ...items.map((value) => ({
      value,
      label: providerName(value),
      icon: BRAND_BY_PI_ID.get(value === "bailian" ? "qwen-token-plan-cn" : value === "bigmodel" ? "zai" : value)?.icon,
    })),
  ];
  const keyUrl = protocol === "template" ? "" : IMAGE_PRESETS[protocol].key;
  const [baseUrl, setBaseUrl] = useState(first.baseUrl);
  const [model, setModel] = useState(first.model);
  const [keySource, setKeySource] = useState(first.keySource);
  const source = keySource ? providers?.configs[keySource] : undefined;
  const shared =
    protocol !== "template" &&
    keySource &&
    source &&
    (source.apiKey || ("keyConfigured" in source && source.keyConfigured === true)) &&
    source.authType !== "oauth" &&
    sharedImageUrl(protocol, keySource, source.baseUrl) === baseUrl
      ? keySource
      : undefined;
  const retained =
    initial &&
    "keyConfigured" in initial &&
    initial.keyConfigured === true &&
    initial.baseUrl === baseUrl &&
    initial.protocol === protocol;
  const [apiKey, setApiKey] = useState(initial?.apiKey ?? "");
  const [path, setPath] = useState(initial?.path ?? "");
  const [body, setBody] = useState(initial?.body ?? "");
  const [imagePath, setImagePath] = useState(initial?.imagePath ?? "");
  const [auth, setAuth] = useState(initial?.auth ?? "bearer");
  const [headerName, setHeaderName] = useState(initial?.headerName ?? "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const overlayDownRef = useRef(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (hasOpenModal()) return;
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const submit = async () => {
    const endpoint: CustomImageEndpoint = {
      id: initial?.id ?? `${CUSTOM_IMAGE_PREFIX}${crypto.randomUUID().slice(0, 8)}`,
      name: protocol === "template" ? model.trim() : providerName(protocol),
      protocol,
      keySource: shared,
      customModel: initial?.protocol === protocol && initial.model === model ? initial.customModel : undefined,
      baseUrl: baseUrl.trim(),
      model: model.trim(),
      apiKey: apiKey.trim(),
    };
    if (protocol === "template") {
      endpoint.path = path.trim();
      endpoint.body = body.trim();
      endpoint.imagePath = imagePath.trim();
      endpoint.auth = auth;
      if (auth === "header") endpoint.headerName = headerName.trim();
    }
    if (protocol !== "template" && !apiKey.trim() && !shared && !retained) {
      setError(uiText("pi.endpointFieldRequired", { v0: "API Key" }));
      return;
    }
    const problem = validate(endpoint);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError("");
    try {
      await onSave(endpoint);
    } catch (reason) {
      setError(String(reason instanceof Error ? reason.message : reason));
    } finally {
      setBusy(false);
    }
  };

  const field = (label: string | JSX.Element, control: JSX.Element) => (
    <label className="flex flex-col gap-2 text-xs text-text-secondary">
      <span>{label}</span>
      {control}
    </label>
  );
  const input = (value: string, change: (v: string) => void, extra?: Record<string, unknown>) => (
    <input
      className="em-input em-input-compact w-full h-8 px-2.5 text-xs text-text-primary"
      value={value}
      onChange={(e) => {
        change(e.target.value);
        setError("");
      }}
      {...extra}
    />
  );

  return createPortal(
    <div
      className="no-drag fixed inset-0 z-modal flex items-center justify-center bg-black/40"
      onMouseDown={(e) => {
        overlayDownRef.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && overlayDownRef.current) onClose();
      }}
    >
      <div
        className="em-flat-settings relative bg-[var(--modal-fill)] rounded-[var(--radius-lg)] shadow-2xl flex flex-col overflow-hidden"
        style={{ width: "min(520px, calc(100vw - 32px))", maxHeight: "calc(100vh - 96px)" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 px-4 py-1.5 shrink-0">
          <span className="text-sm font-medium text-text-secondary truncate flex-1 min-w-0">
            {initial ? uiText("menu.edit") : uiText("pi.addEndpoint")}
          </span>
          <DialogCloseButton onClick={onClose} />
        </div>
        <div className="settings-body flex-1 min-h-0 overflow-y-auto px-6 pt-4 pb-4 space-y-3">
          {field(
            uiText("pi.endpointProtocol"),
            <Select
              block
              borderless
              value={protocol}
              options={[
                ...group("pi.imageDomestic", domestic),
                ...group("pi.imageOverseas", overseas),
                ...group("pi.customImage", ["compatible"]),
                { value: "template", label: uiText("pi.protocolTemplate") },
              ]}
              onChange={(v) => {
                if (v === protocol) return;
                const kind = v as CustomImageEndpoint["protocol"];
                const next = preset(kind);
                setProtocol(kind);
                setModel(next.model);
                setBaseUrl(next.baseUrl);
                setApiKey("");
                setKeySource(next.keySource);
                setError("");
              }}
            />,
          )}
          {field(
            uiText("pi.endpointBaseUrl"),
            input(
              baseUrl,
              (value) => {
                if (value !== baseUrl) {
                  setKeySource(undefined);
                  setApiKey("");
                }
                setBaseUrl(value);
              },
              {
                placeholder:
                  protocol === "template"
                    ? "https://example.com/v1"
                    : IMAGE_PRESETS[protocol].url || "https://example.com/v1",
              },
            ),
          )}
          <div className="flex flex-col gap-2 text-xs text-text-secondary">
            <div className="flex flex-wrap items-center gap-1">
              <label htmlFor={keyId}>{uiText("pi.endpointApiKey")}</label>
              <KeyStorageHelp host={host} name={uiText("pi.endpointApiKey")} />
              {keyUrl && (
                <a href={keyUrl} target="_blank" rel="noreferrer" className="text-accent hover:underline">
                  {uiText("pi.getImageKey")}
                </a>
              )}
            </div>
            <SecretInput id={keyId}
              key={baseUrl}
              savedLength={shared ? source?.apiKey?.length || keyLengthOf(source) : keyLengthOf(initial)}
              configured={!!shared || !!retained}
              revealSaved={!host && shared && source?.apiKey ? async () => providers?.configs[shared]?.apiKey : undefined}
              className="em-input em-input-compact w-full h-8 px-2.5 text-xs text-text-primary"
              value={apiKey}
              placeholder={protocol === "google" ? "AIza..." : "sk-..."}
              onChange={(e) => {
                setKeySource(undefined);
                setApiKey(e.target.value);
                setError("");
              }}
            />
          </div>
          {protocol === "template" ? (
            field(uiText("pi.endpointModel"), input(model, setModel))
          ) : (
            <div className="space-y-2 text-sm text-text-secondary">
              <span>{uiText("pi.endpointModel")}</span>
              <ImageModelPicker
                key={protocol}
                ids={
                  protocol === "openrouter"
                    ? relay
                    : [
                        ...new Set([
                          ...(initial?.protocol === protocol && initial.customModel ? [initial.customModel] : []),
                          ...IMAGE_PRESETS[protocol].models,
                        ]),
                      ]
                }
                manual={protocol !== "openrouter"}
                value={model}
                onChange={setModel}
              />
            </div>
          )}
          {protocol === "template" && (
            <>
              {field(uiText("pi.endpointPath"), input(path, setPath, { placeholder: "v1/text2image" }))}
              {field(
                uiText("pi.endpointBody"),
                <textarea
                  className="em-input em-input-compact w-full px-2.5 py-2 text-xs text-text-primary font-mono"
                  rows={3}
                  value={body}
                  onChange={(e) => {
                    setBody(e.target.value);
                    setError("");
                  }}
                  placeholder={'{"model":"{{model}}","prompt":"{{prompt}}"}'}
                />,
              )}
              {field(
                uiText("pi.endpointImagePath"),
                input(imagePath, setImagePath, { placeholder: "data[0].b64_json" }),
              )}
              {field(
                uiText("pi.endpointAuth"),
                <Select
                  block
                  borderless
                  value={auth}
                  options={AUTHS.map((o) => ({ value: o.value, label: uiText(o.label) }))}
                  onChange={(v) => {
                    setAuth(v as NonNullable<CustomImageEndpoint["auth"]>);
                    setError("");
                  }}
                />,
              )}
              {auth === "header" &&
                field(uiText("pi.endpointHeaderName"), input(headerName, setHeaderName, { placeholder: "X-Api-Key" }))}
            </>
          )}
          {error && (
            <p role="alert" className="text-xs text-danger">
              {error}
            </p>
          )}
        </div>
        <div className="flex items-center justify-end gap-2 px-4 py-1 shrink-0">
          <button type="button" onClick={onClose} className="settings-action" data-tone="quiet">
            {uiText("common.cancel")}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              void submit();
            }}
            className="settings-action btn-accent"
          >
            {uiText("ui.AgentTemplateSettings.save")}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
