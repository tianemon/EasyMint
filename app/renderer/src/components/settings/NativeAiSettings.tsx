import { type ReactNode, useEffect, useRef, useState } from "react";
import { Ellipsis, Pencil, Plus, Trash2 } from "lucide-react";
import { createPortal } from "react-dom";
import { ContextMenu, type ContextMenuData } from "../ContextMenu";
import { MiBoImport, standaloneEndpoint } from "./MiBoImport";
import { ImagePromptList } from "./ImagePromptList";
import { Toggle } from "../ui/Toggle";
import { ImageModelPicker } from "./ImageModelPicker";
import { IMAGE_PRESETS } from "@shared/image-providers";
import type { ApiProvidersData } from "@shared/platform-presets";
import {
  imageEnabled,
  sameImagePrompt,
  imageModelIds,
  type ImagePrompt,
  type NativeAiEdit,
  AUTO_MODEL_ID,
  type CustomImageEndpoint,
  type ModelReference,
  type NativeAiSettings as Configuration,
} from "@shared/native-ai";
import { Select } from "../Select";
import { uiText, useUiLocale } from "../../lib/i18n";
import { useSettingsStore } from "../../stores/settings-store";
import { CustomImageEndpointDialog } from "./CustomImageEndpointDialog";
import { imageAfterEndpointChange } from "./custom-image-endpoint";

type Choice = ModelReference & { name: string; custom: boolean };
const encode = (value?: ModelReference) => (value ? JSON.stringify(value) : "");

export function NativeAiSettings({
  children,
  miBoInstance,
}: {
  children?: ReactNode;
  miBoInstance?: string;
}): JSX.Element {
  useUiLocale();
  const [host, setHost] = useState<import("@shared/mintbot").MiBoImageSettings>();
  const [models, setModels] = useState<{ chat: Choice[]; image: Choice[]; relay?: Choice[] }>({ chat: [], image: [] });
  const [enabled, setEnabled] = useState(false);
  const currentProviders = useSettingsStore((state) => state.apiProviders);
  const [providers, setProviders] = useState<ApiProvidersData>();
  const [defaults, setDefaults] = useState<ModelReference[]>([]);
  const [image, setImage] = useState("");
  const [prompts, setPrompts] = useState<ImagePrompt[]>([]);
  const [planning, setPlanning] = useState("");
  const [execution, setExecution] = useState("");
  const [endpoints, setEndpoints] = useState<CustomImageEndpoint[]>([]);
  const [dialog, setDialog] = useState<{ mode: "add" } | { mode: "edit"; endpoint: CustomImageEndpoint } | null>(null);
  const [menu, setMenu] = useState<ContextMenuData | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [snapshot, setSnapshot] = useState<Configuration>({});
  const readRevision = useRef(0);
  const routingDraft = useRef(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  const reportError = (reason: unknown) => {
    const message = String(reason instanceof Error ? reason.message : reason);
    if (miBoInstance && (/MIBO_IMAGE_UNSUPPORTED/.test(message) ||
        (message.includes("invalid_value") && message.includes('"method"') && message.includes('"availability"')))) {
      setLoaded(false);
      setEnabled(false);
      setDialog(null);
      setMenu(null);
      setError(uiText("mintbot.imageUpgrade"));
      return;
    }
    setError(message);
  };

  /** 端点保存后模型才进 image 目录，所以每次落盘都要重取目录，而不是只在挂载时取一次。 */
  const load = async () => {
    const revision = ++readRevision.current;
    const remote = miBoInstance ? await window.electronAPI.mintBot.imageSettings(miBoInstance) : undefined;
    if (revision !== readRevision.current) return;
    if (remote === null || remote?.source === "easymint") {
      reportError("MIBO_IMAGE_UNSUPPORTED");
      return;
    }
    const [settings, catalog] = remote
      ? ([remote, remote.catalog] as const)
      : await Promise.all([window.electronAPI.settings.get(), window.electronAPI.agent.nativeAiModels()]);
    if (revision !== readRevision.current) return;
    setError("");
    setModels(catalog);
    setProviders(settings.apiProviders);
    setHost(remote);
    setEnabled(remote?.enabled ?? imageEnabled(settings.nativeAi));
    const fallback = new Map<string, string>();
    for (const row of catalog.image)
      if (!row.custom && !fallback.has(row.provider)) fallback.set(row.provider, row.model);
    for (const row of settings.nativeAi?.imageDefaults ?? [])
      if (fallback.has(row.provider)) fallback.set(row.provider, row.model);
    const chosen = settings.nativeAi?.imageModel;
    if (chosen && fallback.has(chosen.provider)) fallback.set(chosen.provider, chosen.model);
    setDefaults([...fallback].map(([provider, model]) => ({ provider, model })));
    setImage(encode(settings.nativeAi?.imageModel));
    const native = settings.nativeAi;
    setPrompts(native?.imagePrompts ?? []);
    setSnapshot((old) => (routingDraft.current ? { ...native, autoRouting: old.autoRouting } : (native ?? {})));
    if (!routingDraft.current) {
      setPlanning(encode(native?.autoRouting?.planning));
      setExecution(encode(native?.autoRouting?.execution));
    }
    setEndpoints(settings.nativeAi?.customImages ?? []);
    setLoaded(true);
  };
  useEffect(() => {
    const refresh = () => {
      void load().catch(reportError);
    };
    refresh();
    const unsubscribe = miBoInstance
      ? window.electronAPI.mintBot.onProviderSettingsChanged?.(refresh)
      : window.electronAPI.settings.onNativeReady?.(refresh);
    return () => {
      ++readRevision.current;
      unsubscribe?.();
    };
  }, [miBoInstance]);

  const choices = (items: Choice[], value: string) => {
    const result = [
      { value: "", label: uiText("pi.notConfigured") },
      ...items.map((item) => ({
        value: encode({ provider: item.provider, model: item.model }),
        label: item.custom ? `${uiText("pi.customImage")} / ${item.name}` : `${item.provider} / ${item.name}`,
      })),
    ];
    if (value && !result.some((item) => item.value === value)) result.push({ value, label: uiText("pi.unavailable") });
    return result;
  };

  const persist = async (
    override: {
      importedId?: string;
      prompts?: ImagePrompt[];
      enabled?: boolean;
      defaults?: ModelReference[];
      image?: string;
      endpoints?: CustomImageEndpoint[];
    } = {},
  ) => {
    setSaving(true);
    setError("");
    setSaved(false);
    try {
      const changes: NativeAiEdit["changes"] = {};
      if (override.enabled !== undefined) changes.imageEnabled = override.enabled;
      if (override.image !== undefined && override.image !== image)
        changes.imageModel = override.image ? JSON.parse(override.image) : null;
      if (override.defaults) changes.imageDefaults = override.defaults;
      else if ((override.enabled || override.image) && !snapshot.imageDefaults && defaults.length)
        changes.imageDefaults = defaults;
      if (override.prompts) changes.imagePrompts = override.prompts;
      if (override.endpoints) changes.customImages = override.endpoints;
      const routingOnly = Object.keys(override).length === 0;
      if (routingOnly)
        changes.autoRouting =
          planning && execution ? { planning: JSON.parse(planning), execution: JSON.parse(execution) } : null;
      if (miBoInstance) {
        if (!host) return;
        await window.electronAPI.mintBot.saveImageSettings(
          override.enabled !== undefined
            ? { enabled: override.enabled, source: "own" }
            : { base: snapshot, changes, ...(override.importedId && { importedId: override.importedId }) },
          miBoInstance,
        );
      } else await window.electronAPI.settings.set("nativeAi", { base: snapshot, changes } satisfies NativeAiEdit);
      if (routingOnly) routingDraft.current = false;
      if (!miBoInstance) await useSettingsStore.getState().loadFromElectron();
      await load();
      setSaved(true);
    } catch (reason) {
      if (reason instanceof Error && reason.message.includes("Native AI settings changed in another window")) {
        routingDraft.current = false;
        await load();
        const message = uiText("pi.settingsConflict");
        setError(message);
        throw new Error(message);
      }
      reportError(reason);
      throw reason;
    } finally {
      setSaving(false);
    }
  };

  /** 选中项只在「它自己被改动」时才变；内置模型不在端点列表里，规则见 imageAfterEndpointChange。 */
  const saveEndpoint = async (endpoint: CustomImageEndpoint) => {
    if (
      dialog?.mode === "edit" &&
      JSON.stringify(dialog.endpoint) !== JSON.stringify(endpoints.find((e) => e.id === endpoint.id))
    ) {
      throw new Error(uiText("pi.settingsConflict"));
    }
    const list = endpoints.some((item) => item.id === endpoint.id)
      ? endpoints.map((item) => (item.id === endpoint.id ? endpoint : item))
      : [...endpoints, endpoint];
    await persist({ image: imageAfterEndpointChange(image, endpoints, endpoint), endpoints: list });
    setDialog(null);
  };
  const removeEndpoint = async (endpoint: CustomImageEndpoint) => {
    const list = endpoints.filter((item) => item.id !== endpoint.id);
    await persist({ image: imageAfterEndpointChange(image, endpoints, endpoint, true), endpoints: list }).catch(
      () => {},
    );
  };

  const field = (label: string, value: string, change: (v: string) => void, items: Choice[]) => (
    <label className="flex flex-col gap-2 text-xs text-text-secondary">
      <span>{label}</span>
      <Select
        block
        borderless
        value={value}
        disabled={!loaded || saving}
        options={choices(items, value)}
        onChange={(v) => {
          routingDraft.current = true;
          change(v);
          setSaved(false);
        }}
      />
    </label>
  );
  const selected: ModelReference | undefined = image ? JSON.parse(image) : undefined;
  const endpoint = endpoints.find((item) => item.id === selected?.provider);
  const rows = [
    ...endpoints.map((item) => ({
      provider: item.id,
      model: item.model,
      label:
        item.protocol === "template" || item.protocol === "compatible"
          ? new URL(item.baseUrl).host
          : ["ark", "bailian", "siliconflow", "tokenhub", "bigmodel"].includes(item.protocol)
            ? uiText("pi.imageVendor." + item.protocol)
            : item.name === item.model || item.name === item.customModel
              ? IMAGE_PRESETS[item.protocol].name
              : item.name,
    })),
    ...defaults.map((ref) => ({
      ...ref,
      label: providers?.configs[ref.provider]?.name ?? (ref.provider === "openrouter" ? "OpenRouter" : ref.provider),
    })),
  ];
  const catalog = models.image.filter((m) => m.provider === selected?.provider).map((m) => m.model);
  const ids =
    endpoint?.protocol === "openrouter"
      ? (models.relay?.map((m) => m.model) ?? catalog)
      : endpoint
        ? imageModelIds(endpoint)
        : catalog;
  const selectProvider = (provider: string) => {
    const row = rows.find((r) => r.provider === provider);
    if (row && provider !== selected?.provider)
      void persist({ image: encode({ provider, model: row.model }) }).catch(() => {});
  };
  const selectModel = (model: string) => {
    if (!selected || model === selected.model) return;
    if (endpoint) {
      void saveEndpoint({
        ...endpoint,
        model,
        customModel:
          endpoint.customModel ??
          (!imageModelIds({ ...endpoint, model }).includes(endpoint.model) && endpoint.protocol !== "openrouter"
            ? endpoint.model
            : undefined),
      }).catch(() => {});
    } else {
      const ref = { provider: selected.provider, model };
      void persist({
        image: encode(ref),
        defaults: defaults.map((d) => (d.provider === ref.provider ? ref : d)),
      }).catch(() => {});
    }
  };
  const addLabel = uiText("ui.ProviderSettings.addProvider");
  const manageLabel = uiText("pi.manageImageProvider");
  const label = uiText("pi.imageEnabled");
  return (
    <>
      <div className={miBoInstance ? "mibo-tool-group" : "bg-surface-alt rounded-[var(--radius-lg)] px-4 py-3 space-y-3"}>
        {miBoInstance && <div className="mibo-tool-heading">
          <h3>{uiText("mintbot.imageGeneration")}</h3>
        {miBoInstance && host && <MiBoImport target={miBoInstance} disabled={saving}
          options={async()=>{
            const data=await window.electronAPI.settings.get();
            const source=data.nativeAi;
            return [
              ...(source?.customImages??[]).filter(item=>!endpoints.some(old=>old.id===item.id)
                && standaloneEndpoint(item,data.apiProviders?.configs??{}))
                .map(item=>({value:"image:"+item.id,label:item.name+" · "+item.model})),
              ...(source?.imagePrompts??[]).filter(item=>!prompts.some(old=>sameImagePrompt(old,item)))
                .map(item=>({value:"prompt:"+item.id,label:uiText("pi.imagePrompts")+" · "+item.title})),
            ];
          }}
          apply={async value=>{
            const data=await window.electronAPI.settings.get();
            const item=data.nativeAi?.customImages?.find(row=>"image:"+row.id===value);
            const copy=item && standaloneEndpoint(item,data.apiProviders?.configs??{});
            if(copy && !endpoints.some(old=>old.id===copy.id)) return persist({importedId:copy.id,endpoints:[...endpoints,copy]});
            const prompt=data.nativeAi?.imagePrompts?.find(row=>"prompt:"+row.id===value);
            if(prompt && !prompts.some(old=>sameImagePrompt(old,prompt)))
              return persist({importedId:prompt.id,prompts:[...prompts,{...prompt,isDefault:false}]});
            throw new Error(uiText("mintbot.importChanged"));
          }}/>}
        </div>}
        <div className="flex items-center justify-between text-sm font-medium text-text-primary">
          {label}
          <Toggle
            ariaLabel={label}
            checked={enabled}
            disabled={!loaded || saving}
            onChange={(value) => {
              void persist({ enabled: value }).catch(() => {});
            }}
          />
        </div>
        <div className="w-fit max-w-full rounded-full bg-text-primary/5 px-3 py-1 text-xs leading-relaxed text-text-secondary">
          {uiText("pi.imageExample")}
        </div>
        {miBoInstance && error && (
          <p role="alert" className="text-xs text-danger">
            {error}
          </p>
        )}
        {enabled && (
          <>
            <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
              <Select
                block
                borderless
                aria-label={uiText("pi.imageDefault")}
                value={selected?.provider ?? ""}
                options={rows.map(({ provider, label }, index) => {
                  const number = rows.slice(0, index + 1).filter((r) => r.label === label).length;
                  return { value: provider, label: number > 1 ? label + " (" + number + ")" : label };
                })}
                disabled={saving || !rows.length}
                placeholder={uiText(image ? "pi.unavailable" : "pi.selectImageProvider")}
                onChange={selectProvider}
              />
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  className="settings-action settings-action--compact"
                  aria-label={addLabel}
                  disabled={saving || !loaded}
                  onClick={() => setDialog({ mode: "add" })}
                >
                  <Plus size={14} />
                  {addLabel}
                </button>
                {endpoint && (
                  <button
                    type="button"
                    className="p-1.5 rounded-md text-text-secondary hover:bg-surface-hover"
                    aria-label={manageLabel}
                    aria-haspopup="menu"
                    aria-expanded={!!menu}
                    data-em-tooltip={manageLabel}
                    disabled={saving}
                    onClick={(e) =>
                      setMenu({
                        x: 0,
                        y: 0,
                        anchor: e.currentTarget,
                        items: [
                          {
                            label: uiText("menu.edit"),
                            icon: <Pencil size={14} />,
                            onClick: () => setDialog({ mode: "edit", endpoint }),
                          },
                          {
                            label: uiText("ui.AgentTemplateSettings.delete"),
                            icon: <Trash2 size={14} />,
                            onClick: () => void removeEndpoint(endpoint),
                          },
                        ],
                      })
                    }
                  >
                    <Ellipsis size={16} />
                  </button>
                )}
              </div>
              <div className="min-w-0 self-start">
                <ImageModelPicker
                  key={selected?.provider ?? ""}
                  ids={ids}
                  value={selected?.model ?? ""}
                  label={uiText("pi.imageModel")}
                  disabled={saving || !ids.length}
                  onChange={selectModel}
                />
              </div>
            </div>
            {menu &&
              createPortal(
                <ContextMenu borderless keyboard ownsEscape menu={menu} onClose={() => setMenu(null)} />,
                document.body,
              )}
            <ImagePromptList
              prompts={prompts}
              disabled={saving || !loaded}
              save={(items) => persist({ prompts: items })}
            />
          </>
        )}
      </div>
      {children}
      {!miBoInstance && (
        <section className="space-y-3">
          <h3 className="text-sm font-medium text-text-secondary">{uiText("pi.autoModel")}</h3>
          <div className="bg-surface-alt rounded-[var(--radius-lg)] px-4 py-3 space-y-3">
            {field(uiText("pi.planningModel"), planning, setPlanning, models.chat)}
            {field(uiText("pi.executionModel"), execution, setExecution, models.chat)}
            <p className="text-[length:var(--text-2xs)] text-text-muted">
              {uiText("pi.routingHint", { id: AUTO_MODEL_ID })}
            </p>
            <button
              type="button"
              className="settings-action btn-accent"
              disabled={!loaded || saving || !!planning !== !!execution}
              onClick={() => {
                void persist().catch(() => {});
              }}
            >
              {uiText(saving ? "pi.saving" : "pi.save")}
            </button>
            {saved && (
              <p role="status" className="text-xs text-success">
                {uiText("pi.saved")}
              </p>
            )}
            {error && (
              <p role="alert" className="text-xs text-danger">
                {error === "Wait until the automatic-model run finishes before changing routing"
                  ? uiText("pi.routingBusy")
                  : error === "Image model is unavailable" || error === "Routing model is unavailable"
                    ? uiText("pi.unavailable")
                    : error.includes("nativeAiModels")
                      ? uiText("pi.restartRequired")
                      : error}
              </p>
            )}
          </div>
        </section>
      )}
      {dialog && (
        <CustomImageEndpointDialog host={!!miBoInstance}
          initial={dialog.mode === "edit" ? dialog.endpoint : null}
          providers={miBoInstance ? providers : (currentProviders ?? providers)}
          relay={models.relay?.map((m) => m.model)}
          onSave={saveEndpoint}
          onClose={() => setDialog(null)}
        />
      )}
    </>
  );
}
