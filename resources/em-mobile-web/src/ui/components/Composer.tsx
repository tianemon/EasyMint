import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import './composer-model.css';
import { Gauge, WandSparkles } from 'lucide-react';
import { ProjectAccountUsage } from './ProjectAccountUsage';
import type { AccountUsage } from '../../core/project-extras';
import type { PermissionMode } from '../../protocol/types';
import type { ModelCapabilities } from '../../protocol/types';
import type { AttachmentKind, DraftAttachment } from '../../core/attachments';
import type { ComposerControl } from '../../core/types';
import { THINKING_LABELS } from '../../core/thinking';
import { Glass } from './Glass';
import { detectPlatform } from '../../core/platform';
import { shouldSendOnEnter } from '../composer-keyboard';
import { AttachmentKindIcon, ComposerIcon, Icon, SendIcon, SpinIcon, iconSize } from './icons';

export type ComposerProps = {
  draft: string;
  attachments: DraftAttachment[];
  running: boolean;
  compacting: boolean;
  sending: boolean;
  recovering: boolean;
  connected: boolean;
  hasSession: boolean;
  permission: PermissionMode;
  permissionLabel: string;
  thinking: string;
  thinkingOptions: string[];
  model: string;
  provider: ModelCapabilities['providers'][number] | null;
  contextPercent: number | null;
  contextWindow: number | null;
  control: ComposerControl;
  readAccountUsage?: () => Promise<AccountUsage>;
  optimizePrompt?: (draft: string, signal: AbortSignal) => Promise<string | undefined>;
  onDraftChange: (value: string) => void;
  onControlChange: (control: ComposerControl) => void;
  onSend: () => void;
  onStop: () => void;
  onSelectModel: (modelId: string, level?: string) => Promise<void>;
  onSelectPermission: (mode: PermissionMode) => void;
  onSelectThinking: (level: string) => void;
  onPickAttachments: (kind: AttachmentKind) => void;
  onRemoveAttachment: (id: string) => void;
};

const PERMISSION_OPTIONS = [['readonly', '只读'], ['standard', '标准'], ['full', '完全访问']] as const;
const ATTACHMENT_OPTIONS = [['image', '图片'], ['doc', '文档']] as const;

// 上下文使用率环：与 App Composer 同一几何（20×20 / r=8 / stroke 2.5 / 12 点起画）
const RING_SIZE = 20;
const RING_R = 8;
const RING_STROKE = 2.5;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_R;

function formatTokenWindow(tokens: number): string {
  if (tokens >= 1_000_000) return `${Number((tokens / 1_000_000).toFixed(2))}M`;
  if (tokens % 1000 === 0) return `${tokens / 1000}K`;
  if (tokens % 1024 === 0) return `${tokens / 1024}K`;
  return `${Math.floor(tokens / 1000)}K`;
}

function contextTip(percent: number | null, windowTokens: number | null): string {
  if (windowTokens === null) return percent === null ? '上下文用量暂未上报' : `上下文使用率 ${Math.round(percent)}%`;
  const windowLabel = formatTokenWindow(windowTokens);
  return percent === null ? `上下文窗口 ${windowLabel} · 用量暂未上报` : `上下文窗口 ${windowLabel} · 已用 ${Math.round(percent)}%`;
}

/** 输入卡：多行输入 + 工具栏（权限/模型/思考/上下文圆环/发送）+ 卡内工具菜单。 */
export function Composer(props: ComposerProps): React.ReactElement {
  const {
    draft, attachments, running, compacting, sending, recovering, connected, hasSession, permission, thinking,
    thinkingOptions, model, provider, contextPercent, contextWindow, control,
    onDraftChange, onControlChange, onSend, onStop, onSelectModel, onSelectPermission,
    onSelectThinking, onPickAttachments, onRemoveAttachment, readAccountUsage, optimizePrompt,
  } = props;
  const [showContextTip, setShowContextTip] = useState(false);
  const [thinkingModel, setThinkingModel] = useState<string>();
  const [selecting, setSelecting] = useState(false);
  const selection = useRef(false);
  const activeModel = model || provider?.currentModel;
  const levelsFor = (item: NonNullable<ComposerProps['provider']>['models'][number]) =>
    item.thinkingLevels ?? (item.id === activeModel ? thinkingOptions : []);
  const expanded = provider?.models.find(({ id }) => id === thinkingModel);
  useEffect(() => { if (control !== 'model') setThinkingModel(undefined); }, [control]);
  const selectModel = async (modelId: string, level?: string) => {
    if (selection.current) return;
    selection.current = true;
    setSelecting(true);
    try { await onSelectModel(modelId, level); }
    finally { selection.current = false; setSelecting(false); }
    onControlChange(null);
  };
  const [optimizing, setOptimizing] = useState(false);
  const [optimizeError, setOptimizeError] = useState(false);
  const optimizeRun = useRef<AbortController | undefined>(undefined);
  const latest = useRef(props);
  latest.current = props;
  useLayoutEffect(() => {
    setOptimizing(false);
    setOptimizeError(false);
    return () => {
      const previous = optimizeRun.current;
      optimizeRun.current = undefined;
      previous?.abort();
    };
  }, [draft, optimizePrompt, compacting, sending]);
  const optimizeDraft = async () => {
    if (!optimizePrompt || !draft.trim() || optimizing || optimizeRun.current || compacting || sending) return;
    const run = new AbortController();
    optimizeRun.current = run;
    setOptimizing(true);
    setOptimizeError(false);
    onControlChange(null);
    try {
      const answer = await optimizePrompt(draft, run.signal);
      const current = latest.current;
      if (!run.signal.aborted && current.draft === draft && current.optimizePrompt === optimizePrompt) {
        if (answer) current.onDraftChange(answer);
        else setOptimizeError(true);
      }
    } catch {
      if (!run.signal.aborted) setOptimizeError(true);
    } finally {
      if (optimizeRun.current === run) { optimizeRun.current = undefined; setOptimizing(false); }
    }
  };
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const hasContent = draft.trim().length > 0 || attachments.length > 0;
  const showStop = !compacting && running && hasSession && !hasContent;
  const sendDisabled = !connected || sending || recovering || compacting || (!showStop && !hasContent);
  const tipText = contextTip(contextPercent, contextWindow);
  const toggle = (next: ComposerControl): void => onControlChange(control === next ? null : next);

  // 自动增高：52 起步、130 封顶；草稿被清空（发送后）也能缩回去。
  useEffect(() => {
    const node = inputRef.current;
    if (!node) return;
    node.style.height = 'auto';
    node.style.height = `${Math.min(130, Math.max(52, node.scrollHeight))}px`;
  }, [draft]);

  const submit = (): void => {
    if (sendDisabled) return;
    if (showStop) onStop();
    else if (hasContent) { optimizeRun.current?.abort(); onSend(); }
  };

  return (
    <div className="composer-wrap">
      <div className="composer-card">
        <Glass variant="frosted" contour contourDark={0.38} contourLight={0.38} blur radius={24} elevated={false} className="composer-glass" />

        {attachments.length > 0 && (
          <div className="composer-attachments">
            {attachments.map((item) => (
              <div key={item.id} className="composer-attachment">
                {item.kind === 'image' && (item.previewUrl || item.data)
                  ? <img src={item.previewUrl ?? `data:${item.mimeType};base64,${item.data}`} alt={item.name} />
                  : <span className="composer-attachment-name">{item.name}</span>}
                <button type="button" className="composer-attachment-remove"
                  aria-label={`移除 ${item.name}`} onClick={() => onRemoveAttachment(item.id)}>
                  <Icon name="close" size={10} />
                </button>
              </div>
            ))}
          </div>
        )}

        <textarea
          ref={inputRef}
          className="composer-input"
          value={draft}
          rows={1}
          enterKeyHint="enter"
          placeholder={compacting ? '正在整理上下文，请稍候' : running ? '输入以引导当前任务…' : '给 EasyMint 发送消息…'}
          disabled={compacting}
          onChange={(event) => onDraftChange(event.target.value)}
          onKeyDown={(event) => {
            if (shouldSendOnEnter({ key: event.key, shiftKey: event.shiftKey, isComposing: event.nativeEvent.isComposing, keyCode: event.nativeEvent.keyCode }, detectPlatform(navigator.userAgent, navigator.maxTouchPoints ?? 0))) {
              event.preventDefault();
              if (hasContent) submit();
            }
          }}
        />

        <div className="composer-toolbar">
          <button type="button" className={`composer-tool${control === 'attachment' ? ' is-active' : ''}`}
            aria-label="添加附件" onClick={() => toggle('attachment')}>
            <Icon name="clip" size={16} />
          </button>
          <span className="composer-spacer" />
          {optimizePrompt && <button type="button" className="composer-tool"
            aria-label="润色提示词" title="润色提示词" disabled={!draft.trim() || optimizing || compacting || sending}
            onClick={() => { void optimizeDraft(); }}>
            {optimizing ? <SpinIcon size={16} /> : <WandSparkles size={16} />}
          </button>}
          {readAccountUsage && <button type="button" className={`composer-tool${control === 'usage' ? ' is-active' : ''}`}
            aria-label="余额与额度" aria-expanded={control === 'usage'} title="余额与额度" onClick={() => toggle('usage')}>
            <Gauge size={16} />
          </button>}
          <button type="button"
            className={`composer-tool composer-tool-control${permission === 'full' ? ' is-danger' : ''}${control === 'permission' ? ' is-active' : ''}`}
            aria-label={`选择权限，当前 ${props.permissionLabel}`} onClick={() => toggle('permission')}>
            <ComposerIcon kind="permission" permission={permission} />
          </button>
          <button type="button"
            className={`composer-tool composer-tool-control${control === 'model' ? ' is-active' : ''}`}
            aria-label={`选择模型，当前 ${model || provider?.currentModel || '默认'}`} onClick={() => toggle('model')}>
            <ComposerIcon kind="model" />
          </button>
          <button type="button"
            className={`composer-tool composer-tool-control${control === 'thinking' ? ' is-active' : ''}`}
            aria-label={`选择思考等级，当前 ${THINKING_LABELS[thinking] ?? thinking}`} onClick={() => toggle('thinking')}>
            <ComposerIcon kind="thinking" />
          </button>
          <button type="button" className="composer-context" aria-label={tipText}
            onClick={() => setShowContextTip((value) => !value)}>
            <svg width={RING_SIZE} height={RING_SIZE} viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`} className="composer-context-ring">
              <circle cx={RING_SIZE / 2} cy={RING_SIZE / 2} r={RING_R} fill="none"
                stroke="rgba(185, 193, 191, .62)" strokeWidth={RING_STROKE} />
              <circle cx={RING_SIZE / 2} cy={RING_SIZE / 2} r={RING_R} fill="none"
                stroke="#16a34a" strokeWidth={RING_STROKE} strokeLinecap="round"
                strokeDasharray={RING_CIRCUMFERENCE}
                strokeDashoffset={contextPercent === null ? RING_CIRCUMFERENCE : RING_CIRCUMFERENCE * (1 - contextPercent / 100)} />
            </svg>
          </button>
          <button type="button" className={`composer-send${showStop ? ' is-stop' : ''}`}
            disabled={sendDisabled} aria-label={recovering ? '正在恢复会话' : sending ? '等待电脑确认' : showStop ? '打断' : '发送'}
            onClick={submit}>
            {sending || recovering ? <SpinIcon size={iconSize.card} /> : <SendIcon stop={showStop} />}
          </button>
        </div>

        {optimizeError && <div className="composer-menu-title" role="status">提示词优化失败，原文已保留</div>}
        {control === 'usage' && provider && readAccountUsage &&
          <ProjectAccountUsage providerName={provider.name} read={readAccountUsage} />}
        {showContextTip && <div className="context-tip"><span>{tipText}</span></div>}

        {control === 'attachment' && (
          <div className="composer-attachment-menu">
            {ATTACHMENT_OPTIONS.map(([kind, label]) => (
              <button key={kind} type="button" className="composer-attachment-option"
                onClick={() => { onControlChange(null); onPickAttachments(kind); }}>
                <AttachmentKindIcon kind={kind} />
                <span>{label}</span>
              </button>
            ))}
          </div>
        )}

        {control === 'model' && (
          <div className="composer-menu">
            <div className="composer-menu-title">{expanded?.name ?? provider?.name ?? '当前供应商'}</div>
            {expanded ? <>
              <button type="button" className="composer-option" onClick={() => setThinkingModel(undefined)}>返回模型</button>
              {levelsFor(expanded).map((level) => (
                <button key={level} type="button" className="composer-option" disabled={selecting}
                  onClick={() => { void selectModel(expanded.id, level); }}>
                  <span>{THINKING_LABELS[level] ?? level}</span>
                  {activeModel === expanded.id && thinking === level && <Icon name="check" size={iconSize.nav} className="composer-check" />}
                </button>
              ))}
            </> : (provider?.models ?? []).map((item) => (
              <div key={item.id} className="composer-model-row">
                <button type="button" className="composer-option" disabled={selecting}
                  onClick={() => { void selectModel(item.id); }}>
                  <span>{item.name}</span>
                  {activeModel === item.id && <Icon name="check" size={iconSize.nav} className="composer-check" />}
                </button>
                {levelsFor(item).length > 0 && (
                  <button type="button" className="composer-option composer-model-level" disabled={selecting}
                    aria-label={`${item.name}的思考等级`} onClick={() => setThinkingModel(item.id)}>
                    <span>{activeModel === item.id ? THINKING_LABELS[thinking] ?? thinking : '思考等级'}</span>
                    <Icon name="chevron" size={iconSize.nav} />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        {control === 'permission' && (
          <div className="composer-menu">
            {PERMISSION_OPTIONS.map(([value, label]) => (
              <button key={value} type="button" className="composer-option"
                onClick={() => { onSelectPermission(value); onControlChange(null); }}>
                <span>{label}</span>
                {permission === value && <Icon name="check" size={iconSize.nav} className="composer-check" />}
              </button>
            ))}
          </div>
        )}

        {control === 'thinking' && (
          <div className="composer-menu">
            {thinkingOptions.map((level) => (
              <button key={level} type="button" className="composer-option"
                onClick={() => { onSelectThinking(level); onControlChange(null); }}>
                <span>{THINKING_LABELS[level] ?? level}</span>
                {thinking === level && <Icon name="check" size={iconSize.nav} className="composer-check" />}
              </button>
            ))}
          </div>
        )}

        {compacting && (
          <div className="composer-compact-mask">
            <SpinIcon size={iconSize.card} className="composer-compact-spin" />
            <span>正在整理上下文，请稍候…</span>
          </div>
        )}
      </div>
    </div>
  );
}
