import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CUSTOM_IMAGE_PREFIX, type CustomImageEndpoint } from "@shared/native-ai";
import { Select } from "../Select";
import { DialogCloseButton } from "../ui/DialogCloseButton";
import { hasOpenModal } from "../ui/Modal";
import { uiText, useUiLocale } from "../../lib/i18n";

const PROTOCOLS = [{ value: "openai", label: "pi.protocolOpenai" }, { value: "template", label: "pi.protocolTemplate" }];
const AUTHS = [{ value: "bearer", label: "pi.authBearer" }, { value: "x-api-key", label: "pi.authXApiKey" }, { value: "header", label: "pi.authHeader" }];

function validate(endpoint: CustomImageEndpoint): string {
  const missing = (key: string) => uiText("pi.endpointFieldRequired", { v0: uiText(key) });
  if (!endpoint.baseUrl) return missing("pi.endpointBaseUrl");
  let url: URL;
  try { url = new URL(endpoint.baseUrl); } catch { return uiText("pi.endpointUrlInvalid"); }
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
export function CustomImageEndpointDialog({ initial, onSave, onClose }: {
  initial?: CustomImageEndpoint | null;
  onSave: (endpoint: CustomImageEndpoint) => void | Promise<void>;
  onClose: () => void;
}): JSX.Element {
  useUiLocale();
  const [protocol, setProtocol] = useState(initial?.protocol ?? "openai");
  const [baseUrl, setBaseUrl] = useState(initial?.baseUrl ?? "");
  const [model, setModel] = useState(initial?.model ?? "");
  const [apiKey, setApiKey] = useState(initial?.apiKey ?? "");
  const [showKey, setShowKey] = useState(false);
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
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onClose]);

  const submit = async () => {
    const endpoint: CustomImageEndpoint = {
      id: initial?.id ?? `${CUSTOM_IMAGE_PREFIX}${crypto.randomUUID().slice(0, 8)}`,
      name: model.trim(), protocol, baseUrl: baseUrl.trim(), model: model.trim(), apiKey: apiKey.trim(),
    };
    if (protocol === "template") {
      endpoint.path = path.trim();
      endpoint.body = body.trim();
      endpoint.imagePath = imagePath.trim();
      endpoint.auth = auth;
      if (auth === "header") endpoint.headerName = headerName.trim();
    }
    const problem = validate(endpoint);
    if (problem) { setError(problem); return; }
    setBusy(true); setError("");
    try { await onSave(endpoint); }
    catch (reason) { setError(String(reason instanceof Error ? reason.message : reason)); }
    finally { setBusy(false); }
  };

  const field = (label: string, control: JSX.Element) => (
    <label className="flex flex-col gap-2 text-xs text-text-secondary">
      <span>{label}</span>
      {control}
    </label>
  );
  const input = (value: string, change: (v: string) => void, extra?: Record<string, unknown>) => (
    <input className="em-input em-input-compact w-full h-8 px-2.5 text-xs text-text-primary"
      value={value} onChange={e => { change(e.target.value); setError(""); }} {...extra} />
  );

  return createPortal(
    <div className="no-drag fixed inset-0 z-modal flex items-center justify-center bg-black/40"
      onMouseDown={(e) => { overlayDownRef.current = e.target === e.currentTarget; }}
      onClick={(e) => { if (e.target === e.currentTarget && overlayDownRef.current) onClose(); }}
    >
      <div className="relative bg-[var(--modal-fill)] rounded-[var(--radius-lg)] shadow-2xl flex flex-col overflow-hidden"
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
          {field(uiText("pi.endpointProtocol"),
            <Select block value={protocol} options={PROTOCOLS.map(o => ({ value: o.value, label: uiText(o.label) }))}
              onChange={v => { setProtocol(v as CustomImageEndpoint["protocol"]); setError(""); }} />)}
          {field(uiText("pi.endpointBaseUrl"), input(baseUrl, setBaseUrl, { placeholder: "https://api.openai.com/v1" }))}
          {field(uiText("pi.endpointModel"), input(model, setModel, { placeholder: "gpt-image-2" }))}
          {field(uiText("pi.endpointApiKey"),
            <div className="flex items-center gap-2">
              {input(apiKey, setApiKey, { type: showKey ? "text" : "password", placeholder: "sk-..." })}
              <button type="button" className="settings-action settings-action--compact" onClick={() => setShowKey(v => !v)}>
                {uiText(showKey ? "pi.hideKey" : "pi.showKey")}
              </button>
            </div>)}
          {protocol === "template" && (
            <>
              {field(uiText("pi.endpointPath"), input(path, setPath, { placeholder: "v1/text2image" }))}
              {field(uiText("pi.endpointBody"),
                <textarea className="em-input em-input-compact w-full px-2.5 py-2 text-xs text-text-primary font-mono"
                  rows={3} value={body} onChange={e => { setBody(e.target.value); setError(""); }}
                  placeholder={'{"model":"{{model}}","prompt":"{{prompt}}"}'} />)}
              {field(uiText("pi.endpointImagePath"), input(imagePath, setImagePath, { placeholder: "data[0].b64_json" }))}
              {field(uiText("pi.endpointAuth"),
                <Select block value={auth} options={AUTHS.map(o => ({ value: o.value, label: uiText(o.label) }))}
                  onChange={v => { setAuth(v as NonNullable<CustomImageEndpoint["auth"]>); setError(""); }} />)}
              {auth === "header" && field(uiText("pi.endpointHeaderName"), input(headerName, setHeaderName, { placeholder: "X-Api-Key" }))}
            </>
          )}
          {error && <p role="alert" className="text-xs text-danger">{error}</p>}
        </div>
        <div className="flex items-center justify-end gap-2 px-4 py-1 shrink-0">
          <button type="button" onClick={onClose} className="settings-action" data-tone="quiet">{uiText("common.cancel")}</button>
          <button type="button" disabled={busy} onClick={() => { void submit(); }}
            className="settings-action btn-accent">{uiText("ui.AgentTemplateSettings.save")}</button>
        </div>
      </div>
    </div>,
    document.body
  );
}
