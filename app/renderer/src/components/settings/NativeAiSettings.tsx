import { useEffect, useState } from "react";
import {ImageMemoryPicker} from "./ImageMemoryPicker";
import { imageMemoryScope, AUTO_MODEL_ID, type CustomImageEndpoint, type ModelReference, type NativeAiSettings as Configuration } from "@shared/native-ai";
import { Select } from "../Select";
import { uiText, useUiLocale } from "../../lib/i18n";
import { useSettingsStore } from "../../stores/settings-store";
import { CustomImageEndpointDialog } from "./CustomImageEndpointDialog";
import { imageAfterEndpointChange } from "./custom-image-endpoint";

type Choice = ModelReference & { name: string; custom: boolean };
const encode = (value?: ModelReference) => value ? JSON.stringify(value) : "";

export function NativeAiSettings(): JSX.Element {
  useUiLocale();
  const [models, setModels] = useState<{ chat: Choice[]; image: Choice[] }>({ chat: [], image: [] });
  const [image, setImage] = useState("");
  const [consent,setConsent]=useState({scope:"",keys:[] as string[]});
  const [planning, setPlanning] = useState("");
  const [execution, setExecution] = useState("");
  const [endpoints, setEndpoints] = useState<CustomImageEndpoint[]>([]);
  const [dialog, setDialog] = useState<{ mode: "add" } | { mode: "edit"; endpoint: CustomImageEndpoint } | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  /** 端点保存后模型才进 image 目录，所以每次落盘都要重取目录，而不是只在挂载时取一次。 */
  const load = async () => {
    const [settings, catalog] = await Promise.all([window.electronAPI.settings.get(), window.electronAPI.agent.nativeAiModels()]);
    setModels(catalog);
    setImage(encode(settings.nativeAi?.imageModel));
    const native=settings.nativeAi;
    setConsent({scope:native?.imageModel?imageMemoryScope(native.imageModel,native.customImages):"",keys:native?.imageMemoryKeys??[]});
    setPlanning(encode(settings.nativeAi?.autoRouting?.planning));
    setExecution(encode(settings.nativeAi?.autoRouting?.execution));
    setEndpoints(settings.nativeAi?.customImages ?? []);
    setLoaded(true);
  };
  useEffect(() => {
    let active = true;
    void Promise.resolve().then(load).catch(reason => { if (active) setError(String(reason instanceof Error ? reason.message : reason)); });
    return () => { active = false; };
  }, []);

  const choices = (items: Choice[], value: string) => {
    const result = [{ value: "", label: uiText("pi.notConfigured") },
      ...items.map(item => ({ value: encode({ provider: item.provider, model: item.model }),
        label: item.custom ? `${uiText("pi.customImage")} / ${item.name}` : `${item.provider} / ${item.name}` }))];
    if (value && !result.some(item => item.value === value)) result.push({ value, label: uiText("pi.unavailable") });
    return result;
  };

  const persist = async (override: { image?: string; endpoints?: CustomImageEndpoint[] } = {}) => {
    setSaving(true); setError(""); setSaved(false);
    try {
      const nextImage = override.image ?? image;
      const list = override.endpoints ?? endpoints;
      const scope=nextImage?imageMemoryScope(JSON.parse(nextImage),list):"";
      const config: Configuration = {
        ...(scope&&scope===consent.scope&&consent.keys.length?{imageMemoryKeys:consent.keys}:{}),
        ...(nextImage ? { imageModel: JSON.parse(nextImage) as ModelReference } : {}),
        ...(planning && execution ? { autoRouting: { planning: JSON.parse(planning) as ModelReference, execution: JSON.parse(execution) as ModelReference } } : {}),
        ...(list.length ? { customImages: list } : {}),
      };
      await window.electronAPI.settings.set("nativeAi", config);
      await useSettingsStore.getState().loadFromElectron();
      await load();
      setSaved(true);
    } catch (reason) { setError(String(reason instanceof Error ? reason.message : reason)); throw reason; }
    finally { setSaving(false); }
  };

  /** 选中项只在「它自己被改动」时才变；内置模型不在端点列表里，规则见 imageAfterEndpointChange。 */
  const saveEndpoint = async (endpoint: CustomImageEndpoint) => {
    const list = endpoints.some(item => item.id === endpoint.id)
      ? endpoints.map(item => item.id === endpoint.id ? endpoint : item)
      : [...endpoints, endpoint];
    await persist({ image: imageAfterEndpointChange(image, endpoints, endpoint), endpoints: list });
    setDialog(null);
  };
  const removeEndpoint = async (endpoint: CustomImageEndpoint) => {
    const list = endpoints.filter(item => item.id !== endpoint.id);
    await persist({ image: imageAfterEndpointChange(image, endpoints, endpoint, true), endpoints: list }).catch(() => {});
  };

  const field = (label: string, value: string, change: (v: string) => void, items: Choice[]) => (
    <label className="flex flex-col gap-2 text-xs text-text-secondary">
      <span>{label}</span>
      <Select block value={value} disabled={!loaded || saving} options={choices(items, value)} onChange={v => { change(v); setSaved(false); }} />
    </label>
  );
  const scope=image?imageMemoryScope(JSON.parse(image),endpoints):"";
  const imageConfigured = models.image.length > 0 || !!image || endpoints.length > 0;

  return (
    <section>
      <h3 className="text-sm font-medium text-text-secondary mb-2">{uiText(imageConfigured ? "pi.nativeAi" : "pi.autoModel")}</h3>
      <div className="bg-surface-alt rounded-[var(--radius-lg)] px-4 py-3 space-y-3">
        {/* 生图块常显：现在有配置入口了，空列表时隐藏会让用户找不到它。 */}
        {models.image.length > 0
          ? field(uiText("pi.imageModel"), image, setImage, models.image)
          : <p className="text-xs text-text-muted">{uiText("pi.noImageModel")}</p>}
        <div className="flex flex-col gap-2 text-xs text-text-secondary">
          <span>{uiText("pi.customImageEndpoints")}</span>
          {endpoints.map(endpoint => (
            <div key={endpoint.id} className="flex items-center gap-2 text-xs text-text-primary">
              <span className="flex-1 min-w-0 truncate">{endpoint.model}</span>
              <button type="button" className="settings-action settings-action--compact" disabled={saving}
                onClick={() => setDialog({ mode: "edit", endpoint })}>{uiText("menu.edit")}</button>
              <button type="button" className="settings-action settings-action--compact" data-tone="danger" disabled={saving}
                onClick={() => { void removeEndpoint(endpoint); }}>{uiText("ui.AgentTemplateSettings.delete")}</button>
            </div>
          ))}
          <div>
            <button type="button" className="settings-action" disabled={!loaded || saving}
              onClick={() => setDialog({ mode: "add" })}>{uiText("pi.addEndpoint")}</button>
          </div>
        </div>
        {imageConfigured && <p className="text-[length:var(--text-2xs)] text-text-muted">{uiText("pi.imageHint")}</p>}
        {scope&&<ImageMemoryPicker key={scope} scope={scope} keys={scope===consent.scope?consent.keys:[]} disabled={!loaded||saving}
          onChange={keys=>{setConsent({scope,keys});setSaved(false);}}/>}
        {field(uiText("pi.planningModel"), planning, setPlanning, models.chat)}
        {field(uiText("pi.executionModel"), execution, setExecution, models.chat)}
        <p className="text-[length:var(--text-2xs)] text-text-muted">{uiText("pi.routingHint", { id: AUTO_MODEL_ID })}</p>
        <button type="button" className="settings-action btn-accent" disabled={!loaded || saving || !!planning !== !!execution} onClick={() => { void persist().catch(() => {}); }}>{uiText(saving ? "pi.saving" : "pi.save")}</button>
        {saved && <p role="status" className="text-xs text-success">{uiText("pi.saved")}</p>}
        {error && <p role="alert" className="text-xs text-danger">{
          error === "Wait until the automatic-model run finishes before changing routing" ? uiText("pi.routingBusy")
            : error === "Image model is unavailable" || error === "Routing model is unavailable" ? uiText("pi.unavailable")
              : error.includes("nativeAiModels") ? uiText("pi.restartRequired") : error
        }</p>}
      </div>
      {dialog && (
        <CustomImageEndpointDialog
          initial={dialog.mode === "edit" ? dialog.endpoint : null}
          onSave={saveEndpoint}
          onClose={() => setDialog(null)} />
      )}
    </section>
  );
}
