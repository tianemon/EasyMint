import {IMAGE_PRESETS,isImageProvider} from "@shared/image-providers";
import { codexContextWindows } from "@shared/codex-context";
import { KeyStorageHelp, keyLengthOf, SecretInput } from "./SecretInput";
import { DialogCloseButton } from "../ui/DialogCloseButton";
import { ProviderUsagePreview } from "./ProviderUsagePreview";
import { uiText, useUiLocale, appText } from "../../lib/i18n";
import { useState, useEffect, useRef, forwardRef, useImperativeHandle } from "react";
import { createPortal } from "react-dom";
import { useSettingsStore } from "../../stores/settings-store";
import { getPreset, normalizeExtraModels } from "@shared/platform-presets";
import type { ApiProvidersData, ProviderConfig, ExtraModelCapability } from "@shared/platform-presets";
import type { MiBoProviderCatalog } from "@shared/mibo-runtime";
import type { ProviderAuthType } from "@shared/provider-auth";
import { Select } from "../Select";
import { hasOpenModal } from "../ui/Modal";
import { BRAND_BY_PI_ID, providerSelectOptions } from "../../lib/provider-brands";
import { authModeView } from "../../lib/auth-mode";
import { toast } from "../ui/Toast";
import { confirmDialog } from "../ui/ConfirmDialog";
import { ModelManager, type OfficialModelInfo } from "./ModelManager";
import { ACCOUNT_LOGIN_HINTS, ProviderAccountAuth, useProviderAuthStatus } from "./ProviderAccountAuth";

export interface ProviderFormHandle {
  /** 校验并保存;成功返回 true(内部已调 onSave),失败(校验不过)返回 false */
  save: () => Promise<boolean>;
}

export interface ProviderFormProps {
  onSave: (cfg: ProviderConfig) => void | Promise<void>;
  onCancel?: () => void;
  initial?: ProviderConfig | null;
  /** 隐藏表单自带的底部保存条(宿主自带操作栏时用,如独立弹窗) */
  bare?: boolean;
  loadCatalog?: (provider: string) => Promise<MiBoProviderCatalog>;
}

/** 认证方式分段（只对支持账号登录的供应商渲染） */
const AUTH_MODE_OPTIONS: ReadonlyArray<{ id: ProviderAuthType; label: string }> = [
  { id: "api_key", label: "API Key" },
  { id: "oauth", get label() { return uiText("ui.ProviderSettings.accountLogin"); } },
];

/** SDK api 类型 → 展示文案(未知类型原样显示) */
function apiTypeLabel(api: string): string {
  const map: Record<string, string> = {
    "anthropic-messages": "Anthropic Messages",
    "openai-completions": "OpenAI Completions",
    "openai-responses": "OpenAI Responses",
    "google-generative-ai": "Google Gemini",
    "google-interactions": "Google Interactions",
    "google-vertex": "Google Vertex",
    "mistral-conversations": "Mistral",
    "openai-codex-responses": "OpenAI Codex",
  };
  return map[api] ?? api;
}

export const ProviderForm = forwardRef<ProviderFormHandle, ProviderFormProps>(
  function ProviderForm({ onSave, onCancel, initial, bare, loadCatalog }: ProviderFormProps, ref) {
  useUiLocale();
  const [availableProviderIds, setAvailableProviderIds] = useState<string[]>([]);
  useEffect(() => {
    if (loadCatalog) return;
    let active = true;
    void window.electronAPI.agent.getPiProviders().then(providers => {
      if (active) setAvailableProviderIds(providers.map(provider => provider.id));
    }).catch(() => {});
    return () => { active = false; };
  }, [loadCatalog]);
  const [presetId, setPresetId] = useState<string>(initial?.presetId || "custom");
  const preset = getPreset(presetId);
  const isCustom = presetId === "custom" || initial?.presetId === "custom";

  const [name, setName] = useState(initial?.name || "");
  const nameEdited = useRef(Boolean(initial?.name));
  const [apiKey, setApiKey] = useState(initial?.apiKey || "");
  const [model, setModel] = useState(initial?.model || "");
  // 认证方式：**只显示该供应商真正支持的那一种**（判据见 lib/auth-mode.ts）。
  // 两种都支持 → 给分段；只支持账号登录（OpenAI Codex）→ 不给分段、直接进登录界面；
  // 只支持 API Key → 整段不出现。
  // 不能拿本地 authType 兜底（曾写 `|| authType === "oauth"`）：认证方式是表单内状态，
  // 切换预设不会重置，从支持账号登录的供应商切到不支持的（如 OpenAI Codex → OpenAI）时
  // 账号登录界面会残留，点登录被后端拒，保存还会把 authType: "oauth" 写进不支持的配置里。
  const { supported: oauthSupported, status: oauthStatus, refresh: refreshOAuthStatus } =
    useProviderAuthStatus(isCustom || loadCatalog ? null : presetId);
  const [authType, setAuthType] = useState<ProviderAuthType>(
    !isCustom && initial?.authType === "oauth" ? "oauth" : "api_key",
  );
  // 状态还没回来时按"支持 API Key"处理：不因查询未回而先改判定（查得到才收窄）
  const apiKeySupported = oauthStatus?.supportsApiKey ?? true;
  const { showSegment: showAuthMode, effectiveAuthType } =
    authModeView({ supportsOAuth: oauthSupported, supportsApiKey: apiKeySupported }, authType);
  const usesAccountLogin = oauthSupported && effectiveAuthType === "oauth";
  const accountLoggedIn = oauthStatus?.type === "oauth";
  const providerLabel = getPreset(presetId)?.label ?? oauthStatus?.name ?? presetId;
  // 官方目录模型(含展示名/窗口;null = 未加载,此时沿用配置里缓存的列表)
  const [officialModels, setOfficialModels] = useState<OfficialModelInfo[] | null>(null);
  // SDK 预设的连接信息(官方名/官方 Base URL/接入协议)——内置供应商只读展示
  const [providerInfo, setProviderInfo] = useState<{ name: string; baseUrl?: string; apis: string[] } | null>(null);
  // 连通测试(只探端点,0 token):自定义与内置共用同一入口
  const [testing, setTesting] = useState(false);
  const [probe, setProbe] = useState<{ ok: boolean; detail: string } | null>(null);
  // 官方目录外的自添加模型。string = 仅 ID 条目(参数未声明,需在模型管理区补填);
  // 对象 = 带显式参数声明(窗口/输出必填)。自定义供应商的模型清单也存这里。
  const [extraModels, setExtraModels] = useState<Array<string | ExtraModelCapability>>(() => {
    const list = [...(initial?.extraModels ?? [])];
    if (isCustom) {
      // 旧版自定义供应商用 textarea 存模型清单(config.models),并入 extraModels 统一管理
      const known = new Set(normalizeExtraModels(list).map((n) => n.id));
      for (const id of initial?.models ?? []) if (!known.has(id)) list.push(id);
    }
    return list;
  });
  const [windowDrafts, setWindowDrafts] = useState<Record<string, number>>({});
  // 自定义供应商字段
  const [baseUrl, setBaseUrl] = useState<string>((initial as any)?.baseUrl || "");
  const [apiType, setApiType] = useState<string>((initial as any)?.apiType || "anthropic-messages");
  // 已拉过官方目录的供应商(时序值:只影响加载去重,不进渲染)
  const loadedProviderRef = useRef<string>("");
  // 可选的模型列表(值 = SDK 请求标识):内置供应商 = 官方目录 + 自添加;自定义 = 自添加
  const extraEntries = normalizeExtraModels(extraModels);
  const extraSdkIds = extraEntries.map((n) => n.id);
  const windowOptions = (id: string) => !loadCatalog && !extraSdkIds.includes(id)
    ? codexContextWindows(presetId, id, officialModels?.find(m => m.id === id)?.defaultContextWindow) : [];
  const choices = windowOptions(model);
  const sdkWindow = choices[0];
  const windowValue = windowDrafts[model] ?? initial?.modelOverrides?.[model]?.contextWindow ?? sdkWindow;
  const officialIds = officialModels ? officialModels.map((m) => m.id) : (initial?.models ?? []);
  const availableModels = isCustom
    ? Array.from(new Set(extraSdkIds))
    : Array.from(new Set([...officialIds, ...extraSdkIds]));
  // 显示名一律取 name:自添加模型用其声明的名称,官方模型用官方目录的展示名(与聊天输入条同口径)
  const labelOf = (modelId: string): string => {
    const extra = extraEntries.find((n) => n.id === modelId);
    if (extra) return extra.name;
    return officialModels?.find((m) => m.id === modelId)?.name ?? modelId;
  };

  // 每个模型支持的思考等级(静态模型规格查表,经 agent:getModelThinkingSupport);
  // 值 undefined = 未拉到,null = 规格未知 → 下拉按全部档位展示(与聊天页行为一致)
  const [modelSupports, setModelSupports] = useState<Record<string, string[] | null>>({});
  const modelListKey = availableModels.join("\n");
  useEffect(() => {
    if (!modelListKey || loadCatalog) return;
    let cancelled = false;
    Promise.all(
      modelListKey.split("\n").filter(Boolean).map(async (id) =>
        [id, await window.electronAPI.agent.getModelThinkingSupport(id).catch(() => null)] as const
      )
    ).then((pairs) => {
      if (cancelled) return;
      setModelSupports((prev) => {
        const next = { ...prev };
        for (const [id, levels] of pairs) next[id] = levels;
        return next;
      });
    });
    return () => { cancelled = true; };
  }, [modelListKey, loadCatalog]);

  // 初始化：编辑已有供应商时自动加载官方模型列表
  useEffect(() => {
    if (presetId && presetId !== loadedProviderRef.current && presetId !== "custom") {
      loadedProviderRef.current = presetId;
      loadModels(presetId);
    }
  }, [presetId]);

  const handlePresetSelect = async (id: string) => {
    setPresetId(id);
    // 认证方式随供应商走：换供应商就回默认，避免把上一个供应商的选择带过去
    setAuthType("api_key");
    if (!nameEdited.current) setName(BRAND_BY_PI_ID.get(id)?.name ?? "");
    if (id === "custom") return;  // 自定义供应商不拉官方目录
    loadModels(id);
  };

  const loadModels = async (providerId: string) => {
    try {
      const catalog = loadCatalog ? await loadCatalog(providerId) : undefined;
      if (catalog) {
        setProviderInfo(catalog.info);
        setModelSupports(Object.fromEntries(catalog.models.map(model => [model.id, model.thinking])));
      }
      const piModels: OfficialModelInfo[] = catalog?.models ?? [...await window.electronAPI.agent.getPiModels(providerId)];
      const declared = new Set(normalizeExtraModels(initial?.extraModels).map(m => m.id));
      setOfficialModels(piModels.filter(m => !declared.has(m.id)));
      const first = piModels[0]?.id;
      if (!model && first) setModel(first);
    } catch (e) { console.error("[ProviderForm] loadModels failed:", e); }
    // 连接信息(SDK 预设)与模型目录并行拉取
    if (!loadCatalog) window.electronAPI.agent.getPiProviderInfo(providerId).then(setProviderInfo).catch(() => {});
  };

  /** 测试接口:只做连通(GET base,0 token,无需 Key/模型)——任何 HTTP 状态都算连通 */
  const runTest = async () => {
    const url = (isCustom ? baseUrl.trim() : providerInfo?.baseUrl ?? "").trim();
    if (!url) { toast(isCustom ? uiText("ui.ProviderSettings.enterABaseUrlFirst") : uiText("ui.ProviderSettings.officialEndpointIsStillLoadingTryAgain")); return; }
    setTesting(true);
    setProbe(null);
    try {
      const r = await window.electronAPI.settings.testProvider({ baseUrl: url });
      setProbe({ ok: r.reachability.ok, detail: r.reachability.detail });
    } catch (e) {
      setProbe({ ok: false, detail: e instanceof Error ? e.message : String(e) });
    } finally {
      setTesting(false);
    }
  };


  const handleSave = async (): Promise<boolean> => {
    if (!name.trim()) { toast(uiText("ui.ProviderSettings.enterAName")); return false; }
    // 账号登录没有本地 key：没登录就存下去，运行时拿不到凭据（表现为发消息无响应）。
    // 状态尚未查到（打开表单后的首次查询还没回来）时不下结论：该配置本就是账号登录，
    // 凭据在 auth.json 里，重复保存不该被拦下。
    if (usesAccountLogin && oauthStatus !== null && !accountLoggedIn) {
      toast(uiText("ui.ProviderSettings.logInToFirst", { v0: providerLabel })); return false;
    }
    // 空 API Key 只在新建时拦：编辑态的凭据可能已在 auth.json，由主进程的事实决定，重复保存不该被拦
    if (!usesAccountLogin && !initial && !apiKey.trim()) { toast(uiText("ui.ProviderSettings.enterAnApiKey")); return false; }
    if (isCustom && !initial && !baseUrl.trim()) { toast(uiText("ui.ProviderSettings.customProvidersRequireABaseUrl")); return false; }
    // 自添加模型必须显式声明参数:数据层不推断,SDK 兜底(128K/16K)与 EM 兜底都可能与实际不符,
    // 1M 窗口的模型会过早触发压缩——从入口拦住比事后排查便宜
    const pending = normalizeExtraModels(extraModels)
      .find((n) => !n.entry?.contextWindow || !n.entry?.maxTokens);
    if (pending) { toast(uiText("ui.ProviderSettings.modelHasNoParametersSelectItBelow", { v0: pending.id })); return false; }
    const modelOverrides = { ...initial?.modelOverrides };
    for (const [id, contextWindow] of Object.entries(windowDrafts)) {
      if (windowOptions(id).includes(contextWindow)) modelOverrides[id] = { ...modelOverrides[id], contextWindow };
    }
    // 模型清单 = SDK 请求标识(id):聊天页切换与主进程解析都按它找模型
    const modelList = isCustom
      ? Array.from(new Set(extraSdkIds))
      : Array.from(new Set([...officialIds, ...extraSdkIds]));
    const cfg: ProviderConfig = {
      nativeRevision: initial?.nativeRevision,
      id: initial?.id || (isCustom ? `custom-${Date.now()}` : presetId),
      presetId: isCustom ? "custom" : presetId,
      name: name.trim(),
      // 账号登录必须清空 apiKey：runtime key 的优先级高于 auth.json，留着会让 OAuth 凭据永远用不上
      apiKey: usesAccountLogin ? "" : apiKey.trim(),
      // 存的是**生效档位**而非表单里的旧选择：只支持账号登录的供应商（OpenAI Codex）必须落 "oauth"，
      // 否则运行时按 api_key 取凭据（那里根本没有 key，表现为发消息无响应）
      authType: oauthSupported ? effectiveAuthType : undefined,
      model: model || (modelList[0] ?? ""),
      models: modelList,
      extraModels: extraModels.length > 0 ? extraModels : undefined,
      modelOverrides: Object.keys(modelOverrides).length ? modelOverrides : undefined,
      createdAt: initial?.createdAt || Date.now(),
      baseUrl: isCustom ? baseUrl.trim() || undefined : initial?.baseUrl,
      apiType: isCustom ? (initial && !initial.apiType && apiType === "anthropic-messages" ? undefined : apiType) : initial?.apiType,
    };
    try { await onSave(cfg); return true; }
    catch (error) { toast((error as Error).message); return false; }
  };

  // 暴露 save 给宿主(独立弹窗底部操作栏经 ref 触发)
  useImperativeHandle(ref, () => ({ save: handleSave }));

  const SELF_PROVIDER = { value: "custom", label: uiText("ui.ProviderSettings.customProvider"), icon: "" };
  const SELF_PROVIDER_OPTIONS = [SELF_PROVIDER, ...providerSelectOptions(availableProviderIds).filter(option => !loadCatalog || option.value !== "openai-codex")];

  return (
    <div className="space-y-4">
      {/* 平台选择:仅添加时可选;编辑态固定(供应商身份不可改,换平台=删了重建) */}
      <div>
        <label className="text-xs text-text-secondary block mb-1.5">{uiText("ui.ProviderSettings.choosePlatform")}</label>
        <Select
          block
          borderless
          className="[&>button]:h-8 [&>button]:text-xs"
          disabled={!!initial}
          placeholder={uiText("ui.ProviderSettings.chooseAProviderOrCustom")}
          value={presetId}
          onChange={handlePresetSelect}
          options={SELF_PROVIDER_OPTIONS}

        />
      </div>

      {/* 名称 */}
      <label className="block">
        <span className="text-xs text-text-secondary block mb-1.5">{uiText("ui.AgentTemplateSettings.name")}</span>
        <input className="em-input em-input-compact w-full h-8 px-2.5 text-text-primary text-xs transition-colors"
          placeholder={isCustom ? uiText("ui.ProviderSettings.customNameExample") : undefined}
          value={name} onChange={(e) => {
            nameEdited.current = Boolean(e.target.value.trim());
            setName(e.target.value);
          }} />
      </label>

      {/* 接入信息:Base URL / API 协议 —— 单一模板。自定义=可编辑;内置=SDK 预设只读。
          测试按钮在值右端(两页一致);下方为结果区与「验证密钥」可选项 */}
      <div>
        <label className="text-xs text-text-secondary block mb-1.5 em-required">Base URL</label>
        <div className="flex items-center gap-1.5">
          {isCustom ? (
            <input
              className="em-input em-input-compact flex-1 min-w-0 h-8 px-2.5 text-xs text-text-primary"
              
              placeholder="https://api.example.com/v1"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
            />
          ) : (
            <input
              readOnly
              className="em-input em-input-compact flex-1 min-w-0 h-8 px-2.5 text-xs text-text-primary"
              data-em-tooltip={providerInfo?.baseUrl ? uiText("ui.ProviderSettings.sdkPresetReadOnly", { v0: providerInfo.baseUrl }) : undefined}
              value={providerInfo?.baseUrl ?? (providerInfo ? "—" : uiText("ui.EditorPanel.loading"))}
            />
          )}
          {!loadCatalog && <button
            type="button"
            onClick={() => void runTest()}
            disabled={testing || (isCustom ? !baseUrl.trim() : !providerInfo?.baseUrl)}
            className="settings-action"
          >{testing ? uiText("ui.ProviderSettings.testing") : uiText("ui.PluginsTab.testConnection")}</button>}
        </div>
        {probe?.detail && (
          <p className={`text-[length:var(--text-2xs)] mt-1.5 ${probe.ok ? "text-success" : "text-danger"}`}>
            {probe.ok ? uiText("ui.ProviderSettings.connected", { v0: appText(probe.detail) }) : uiText("ui.ProviderSettings.connectionFailed", { v0: appText(probe.detail) })}
          </p>
        )}
      </div>
      <div>
        <label className="text-xs text-text-secondary block mb-1.5">{uiText("ui.ProviderSettings.apiProtocol")}</label>
        {isCustom ? (
          <Select
            block
            borderless
            className="[&>button]:h-8 [&>button]:text-xs"
            value={apiType}
            onChange={setApiType}
            options={[
              { value: "anthropic-messages", label: "Anthropic Messages" },
              { value: "openai-completions", label: "OpenAI Completions" },
              { value: "openai-responses", label: "OpenAI Responses" },
            ]}
          />
        ) : (
          <input
            readOnly
            className="em-input em-input-compact w-full h-8 px-2.5 text-xs text-text-secondary"
            value={providerInfo ? (providerInfo.apis.length > 0 ? providerInfo.apis.map(apiTypeLabel).join(" · ") : "—") : uiText("ui.EditorPanel.loading")}
          />
        )}
      </div>
      {/* 认证方式分段：只在该供应商**两种接入方式都支持**时出现，其余整段不存在 */}
      {showAuthMode && (
        <div>
          <label className="text-xs text-text-secondary block mb-1.5">{uiText("ui.ProviderSettings.authentication")}</label>
          <div className="flex gap-1.5">
            {AUTH_MODE_OPTIONS.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setAuthType(m.id)}
                aria-pressed={effectiveAuthType === m.id}
                className="em-settings-choice flex-1 h-8 rounded-[var(--radius-lg)] text-xs"
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {usesAccountLogin ? (
        <ProviderAccountAuth
          providerId={presetId}
          providerLabel={providerLabel}
          hint={ACCOUNT_LOGIN_HINTS[presetId]}
          status={oauthStatus}
          onChanged={refreshOAuthStatus}
        />
      ) : (
        /* API Key */
        <div>
          <div className="flex flex-wrap items-center gap-1 text-xs text-text-secondary mb-1.5">API Key
            <KeyStorageHelp host={!!loadCatalog} name="API Key" />
            {!isCustom && isImageProvider(presetId) && IMAGE_PRESETS[presetId].key && <a href={IMAGE_PRESETS[presetId].key} target="_blank" rel="noreferrer" className="text-accent hover:underline">{uiText("pi.getImageKey")}</a>}
          </div>
          <SecretInput key={presetId} savedLength={keyLengthOf(initial)} className="em-input em-input-compact w-full h-8 px-2.5 text-text-primary text-xs transition-colors"
            configured={!!(loadCatalog && initial && "keyConfigured" in initial && initial.keyConfigured)}
            placeholder={preset?.keyPlaceholder || "sk-..."} value={apiKey}
            onChange={(e) => setApiKey(e.target.value)} />
        </div>
      )}

      {/* 默认模型:这个供应商用哪个模型。子 Agent 的模型与思考等级跟随主会话,不在此配置 */}
      <div>
        <label className="text-xs text-text-secondary block mb-1.5">{uiText("ui.ProviderSettings.defaultModel")}</label>
        <Select
          block
          borderless
          className="[&>button]:h-8 [&>button]:text-xs"
          placeholder={!isCustom && officialModels === null ? uiText("ui.EditorPanel.loading") : (availableModels.length === 0 ? uiText("ui.ProviderSettings.noModelsAvailable") : uiText("ui.ProviderSettings.chooseModel"))}
          value={model}
          onChange={(v: string) => setModel(v)}
          options={availableModels.map((m) => ({ value: m, label: labelOf(m) }))}
        />
      </div>
      {availableModels.length > 0 && <p className="text-[length:var(--text-2xs)] text-text-muted -mt-2">{uiText("counts.modelsAvailable", { count: availableModels.length })}</p>}

      {choices.length > 1 && (
        <div className="space-y-1.5">
          <div className="text-xs text-text-secondary">{uiText("ui.ProviderSettings.codexWindow")}</div>
          <Select block borderless aria-label={uiText("ui.ProviderSettings.codexWindow")} className="[&>button]:h-8 [&>button]:text-xs"
            value={String(windowValue)} onChange={value => setWindowDrafts(prev => ({ ...prev, [model]: Number(value) }))}
            options={choices.map(value => ({ value: String(value), label: `${value / 1000}K` }))}
          />
        </div>
      )}

      <ModelManager
        isCustom={isCustom}
        officialModels={officialModels}
        defaultModel={model}
        extraModels={extraModels}
        modelSupports={modelSupports}
        onDefaultModelChange={setModel}
        onChange={(next) => { setExtraModels(next.extraModels); }}
      />

      {/* 保存/取消条(仅非 bare 宿主,如 Onboarding 内联场景):sticky 底部始终可见。
          **例外保留底色**:本栏 sticky 在滚动区之内,去底色会让内容从栏下露出;
          独立弹窗(ProviderFormDialog)的头/尾栏在滚动区之外,不设色块分区。
          横向不再写负边距/内边距:本表单根节点自身不带 padding,内缩量应由宿主给
          (引导页把它包在 `bg-surface-alt … p-4` 的卡片里)。原先的 `-mx-6 px-6` 是按
          「宿主有 px-6」写的,但在引导页那个无内边距的 540px 列里会把整条撑出两侧各 24px,
          看起来就像"保存按钮单独躺在一个色块里"。底色与本表单所在卡片同色,滚动时仍盖得住。 */}
      {!bare && (
        <div className="sticky bottom-0 pt-2 pb-1 flex justify-end gap-2 bg-surface-alt">
          {onCancel && (
            <button type="button" onClick={onCancel} className="settings-action" data-tone="quiet">{uiText("ui.ProviderSettings.cancelSetup")}</button>
          )}
          <button type="button" onClick={handleSave} className="settings-action btn-accent">
            {uiText("ui.ProviderSettings.saveProvider")}</button>
        </div>
      )}
    </div>
  );
  },
);

// ── 供应商表单独立弹窗 ────────────────────────────────────────────

/** 添加/编辑供应商的独立弹窗。视觉遵循设计语言：
 *  头/尾与内容同为面板面(不设色块分区、不做分隔横线),靠留白分隔;头 py-1.5 / 尾 py-1
 *  收紧(仅比按钮高一点);点遮罩 / Esc / ✕ / 取消 关闭。
 *  Portal 到 body:设置弹窗面板带 transform(scale)会劫持 fixed 包含块;
 *  Esc 用捕获阶段 + stopImmediatePropagation——下层设置弹窗的 Esc( bubble 监听)
 *  不会同时触发,避免一次按键关两层。 */
export function ProviderFormDialog({ initial, onSave, onClose, loadCatalog }: {
  initial?: ProviderConfig | null;
  onSave: (cfg: ProviderConfig) => void | Promise<void>;
  onClose: () => void;
  loadCatalog?: ProviderFormProps["loadCatalog"];
}): JSX.Element {
  useUiLocale();
  const saveRef = useRef<ProviderFormHandle>(null);
  // 遮罩完整点击判定:仅当 mousedown 也落在遮罩上才算「点击外部」(拖选文字从表单拖到遮罩松开,click 会派发到遮罩但起点在框内,不应关闭)
  const overlayDownRef = useRef(false);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        // 上层还有 Modal 弹窗（账号登录授权框等）时让位：本弹窗先挂载、先收到 Esc，
        // 不让位会把下层弹窗关掉而把上层留在屏幕上
        if (hasOpenModal()) return;
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onClose]);

  return createPortal(
    <div className="no-drag fixed inset-0 z-modal flex items-center justify-center bg-black/40"
      onMouseDown={(e) => { overlayDownRef.current = e.target === e.currentTarget; }}
      onClick={(e) => { if (e.target === e.currentTarget && overlayDownRef.current) onClose(); }}
    >
      <div
        className="em-flat-settings provider-editor-dialog relative bg-[var(--modal-fill)] rounded-[var(--radius-lg)] shadow-2xl flex flex-col overflow-hidden"
        style={{ width: "min(580px, calc(100vw - 32px))", height: "min(640px, calc(100vh - 96px))" }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* 头部:与内容/底部同为面板面(不设色块分区),仅比文字高一点 */}
        <div className="flex items-center gap-2 px-4 py-1.5 shrink-0">
          <span className="text-sm font-medium text-text-secondary truncate flex-1 min-w-0">
            {initial ? uiText("ui.ProviderSettings.editProvider", { v0: initial.name ? ` · ${initial.name}` : "" }) : uiText("ui.ProviderSettings.addProvider")}
          </span>
          <DialogCloseButton onClick={onClose} />
        </div>
        {/* 内容区:唯一滚动区——滚动条只存在于此,不会侵入底部操作栏。
            pb-4 与上方 pt-4 对称:滚到底时最后一块内容不贴底栏(间距靠内容区内边距,不靠底栏外边距) */}
        <div className="settings-body flex-1 min-h-0 overflow-y-auto px-6 pt-4 pb-4">
          <ProviderForm ref={saveRef} bare initial={initial} onSave={onSave} onCancel={onClose} loadCatalog={loadCatalog} />
        </div>
        {/* 底部操作栏:滚动区外(flex 列结构),与头部一致不用色块分区,无分隔线 */}
        <div className="flex items-center justify-end gap-2 px-4 py-1 shrink-0">
          <button onClick={onClose}
            className="settings-action" data-tone="quiet">{uiText("ui.ProviderSettings.cancelSetup")}</button>
          <button onClick={() => saveRef.current?.save()}
            className="settings-action btn-accent">{uiText("ui.ProviderSettings.saveProvider")}</button>
        </div>
      </div>
    </div>,
    document.body
  );
}

// ── Provider 列表管理器 ──────────────────────────────────────────

/**
 * 「添加供应商」时该不该按重复拦下：**判据是"这里已经有一份用户配置"**，不是"configs 里有这条"。
 *
 * 分两种既有条目：
 * 1. `createdAt > 0` —— 用户在 EM 里真正保存过（偏好记录就是那时写的）→ 重复，引导去编辑。
 * 2. `createdAt === 0` —— 没有偏好记录。两种来源会产生这种条目：
 *    · 账号登录（OAuth）刚把凭据写进 auth.json，主进程投影顺手把它列了进来（`native-config.ts` 的
 *      `createdAt: pref.createdAt ?? 0`）。那说明"能登录"而不是"已配置"，**必须放行**，
 *      否则这类供应商永远存不下来（用户实测：授权完点保存报"该供应商已存在"）。
 *    · 从 pi 配置导入的供应商——导入只写 models.json，不写偏好记录，`createdAt` 同样是 0。
 *      这种条目**带着连接信息或自添加模型**，放行会走 add 形态的 upsert：`saveProviders` 对
 *      `baseUrl`/`apiType` 与 models 的回写都是「cfg 为空则删」，等于把原有配置抹掉。
 *      所以只要它带了这些字段就仍然拦下，让用户去「编辑」改。
 */
export function isDuplicateProvider(existing: ProviderConfig | undefined): boolean {
  if (!existing) return false;
  if (existing.createdAt) return true;
  if (existing.baseUrl || existing.apiType) return true;
  return (existing.extraModels?.length ?? 0) > 0;
}

/** 保存/删除供应商要走的两件事（抽成参数以便直接测"拦/放"，见 __providers-tab.test.ts） */
export interface ProviderSaveDeps {
  /** 读主进程当前配置（以它为基底合并：渲染态可能是慢一步的快照） */
  readSaved: () => Promise<ApiProvidersData | undefined>;
  /** 落盘并重取（= store 的 setApiProviders，返回 false 表示失败） */
  persist: (data: ApiProvidersData) => Promise<boolean>;
}

/**
 * 保存一个供应商。`mode="add"` 时先判重（判据见 isDuplicateProvider），命中即抛给界面提示。
 *
 * 抽成独立函数的原因：这段是"用户点了保存之后到底存不存"的全部分支，只有把它从组件里拿出来
 * 才能直接断言拦/放（组件内联的那个版本只能靠手点）。
 */
export async function saveProviderConfig(
  mode: "add" | "edit",
  cfg: ProviderConfig,
  deps: ProviderSaveDeps,
): Promise<boolean> {
  const saved = await deps.readSaved();
  if (mode === "add" && isDuplicateProvider(saved?.configs?.[cfg.id])) {
    throw new Error(uiText("ui.ProviderSettings.thisProviderAlreadyExistsEditItsExisting"));
  }
  return deps.persist({
    ...saved,
    current: saved?.current ?? cfg.id,
    configs: { ...(saved?.configs ?? {}), [cfg.id]: cfg },
  });
}

export function ProvidersManager() {
  const { apiProviders, setApiProviders, activateProvider, loadFromElectron } = useSettingsStore();
  return <ProviderList apiProviders={apiProviders ?? undefined} persist={setApiProviders} activate={activateProvider}
    readSaved={async () => (await window.electronAPI.settings.get()).apiProviders} reload={loadFromElectron} />;
}

export function ProviderList({ compactHeader, apiProviders, persist, readSaved, reload, loadCatalog, activate }: ProviderSaveDeps & {
  compactHeader?: boolean;
  activate?: (providerId: string) => Promise<boolean>;
  apiProviders?: ApiProvidersData;
  reload: () => Promise<void>;
  loadCatalog?: ProviderFormProps["loadCatalog"];
}) {
  useUiLocale();
  // null = 未打开;{ mode: "add" } = 新增;{ mode: "edit", cfg } = 编辑
  const [dialog, setDialog] = useState<{ mode: "add" } | { mode: "edit"; cfg: ProviderConfig } | null>(null);
  const configs = Object.values(apiProviders?.configs ?? {});

  // 关弹窗一律重取一次配置：账号登录（OAuth）会在**弹窗开着的时候**就往 auth.json 写凭据，
  // 主进程的投影随之把该供应商列进来 —— 列表用的 store 快照还是旧的，不重取就要等下次
  // 打开设置才看得见（用户实测的「保存完不刷新，得重开设置」）。
  const closeDialog = () => {
    setDialog(null);
    void reload();
  };

  const handleSave = async (cfg: ProviderConfig) => {
    // setApiProviders 成功时内部已经重取过配置，这里不必再经 closeDialog 拉一遍
    const ok = await saveProviderConfig(dialog?.mode ?? "edit", cfg, { readSaved, persist });
    if (ok) setDialog(null);
  };

  const handleDelete = async (id: string) => {
    const ok = await confirmDialog({
      title: uiText("ui.ProviderSettings.deleteProvider"),
      message: uiText("ui.ProviderSettings.deleteAndItsApiKeyAndModel", { v0: apiProviders?.configs?.[id]?.name ?? "" }),
      confirmText: uiText("ui.AgentTemplateSettings.delete"),
      danger: true,
    });
    if (!ok) return;
    const next = { ...(apiProviders?.configs ?? {}) };
    delete next[id];
    const current: string | null = apiProviders?.current === id ? (Object.keys(next)[0] ?? null) : (apiProviders?.current ?? null);
    await persist({ ...apiProviders!, current, configs: next });
  };

  return (
    <div className="space-y-3">
      {!compactHeader && <div className="flex items-center justify-between">
        <h3 className="text-sm font-medium text-text-secondary">{uiText("ui.ProviderSettings.apiProviders")}</h3>
        <button onClick={() => setDialog({ mode: "add" })}
          className="settings-action" data-tone="accent">
          {uiText("ui.ProviderSettings.addProvider2")}</button>
      </div>}
      {configs.length === 0 ? compactHeader ? null : (
        <p className="text-xs text-text-secondary">{uiText("ui.ProviderSettings.noProvidersUseTheButtonAboveTo")}</p>
      ) : (
        configs.map((cfg) => {
          const isActive = apiProviders?.current === cfg.id;
          const brand = BRAND_BY_PI_ID.get(cfg.presetId);
          return (
            <div key={cfg.id} data-provider-active={isActive} className={`em-settings-provider-card group flex flex-wrap items-center gap-3 p-3 rounded-[var(--radius-lg)] transition-colors ${isActive ? "bg-accent-soft" : "bg-surface-alt"}`}>
              {/* 品牌图标 */}
              {brand?.icon && <img src={brand.icon} className="w-5 h-5 rounded-[var(--radius-lg)] shrink-0 object-contain" alt="" />}
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium text-text-primary truncate">{cfg.name}</span>
                  {isActive && <span className="text-[length:var(--text-3xs)] px-1.5 py-0.5 rounded-full bg-accent text-text-inverse shrink-0">{uiText("ui.ProviderSettings.current")}</span>}
                </div>
                <div className="text-[length:var(--text-11)] text-text-secondary mt-0.5 truncate">
                  <span className="font-mono">{cfg.model}</span>
                </div>
                {!loadCatalog && <ProviderUsagePreview config={cfg} />}
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {!isActive && (
                  <button onClick={() => void (activate ? activate(cfg.id) : persist({ ...apiProviders!, current: cfg.id, configs: apiProviders!.configs }))}
                    className="settings-action settings-action--compact" data-tone="accent">{uiText("ui.ProviderSettings.enable")}</button>
                )}
                <button onClick={() => setDialog({ mode: "edit", cfg })}
                  className="settings-action settings-action--compact">{uiText("menu.edit")}</button>
                <button onClick={() => handleDelete(cfg.id)}
                  className="settings-action" data-tone="danger">{uiText("ui.AgentTemplateSettings.delete")}</button>
              </div>
            </div>
          );
        })
      )}
      {compactHeader && <button type="button" className="settings-action settings-action--compact" onClick={()=>setDialog({mode:"add"})}>
        {uiText("ui.ProviderSettings.addProvider2")}
      </button>}
      {/* 添加/编辑供应商:独立弹窗(悬浮于设置弹窗之上) */}
      {dialog && (
        <ProviderFormDialog
          initial={dialog.mode === "edit" ? dialog.cfg : null}
          loadCatalog={loadCatalog}
          onSave={handleSave}
          onClose={closeDialog}
        />
      )}
    </div>
  );
}
