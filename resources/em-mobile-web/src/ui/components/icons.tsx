import type { CSSProperties } from 'react';
import {
  Bot, Brain, Bug, Check, ChevronDown, ChevronLeft, ChevronRight, Clock, Compass, Contrast, Copy,
  Eye, FilePen, FileSearchCorner, FileText, Folder, FolderKanban, FolderOpen, Image, Info,
  Link, ListClock, LoaderCircle, MessageCirclePlus, MessageCircleQuestionMark, Moon, Paperclip,
  PenLine, Plug, Plus, RefreshCw, Settings, Share2, ShieldAlert, ShieldCheck,
  ShieldLock, Square, SquareTerminal, Sun, TriangleAlert, Wrench, X,
} from 'lucide-react';

/** 图标尺寸五档，取值与 App components/icons.tsx 的 iconSize 一致。 */
export const iconSize = {
  /** 10：工具卡成功 / 失败状态符 */
  status: 10,
  /** 11：后台浮层行的转圈 */
  pill: 11,
  /** 12：系统卡 kind 图标、工具执行中转圈 */
  card: 12,
  /** 13：工具图标、思考块标识 */
  tool: 13,
  /** 14：列表行与导航箭头 */
  nav: 14,
} as const;

// 局部按需引入，不把 Lucide 的完整动态图标字典装入手机首包。
const ICONS = {
  back: ChevronLeft,
  chevron: ChevronRight,
  chevronDown: ChevronDown,
  settings: Settings,
  clip: Paperclip,
  plus: Plus,
  plusChat: MessageCirclePlus,
  think: Brain,
  close: X,
  check: Check,
  cross: X,
  copy: Copy,
  bash: SquareTerminal,
  bot: Bot,
  link: Link,
  refresh: RefreshCw,
  alert: TriangleAlert,
  clock: Clock,
};

type IconName = keyof typeof ICONS;
const strokeWidths: Partial<Record<IconName, number>> = {
  check: 2.5, cross: 2.5, think: 2, bot: 2, bash: 2,
  clip: 1.8, plusChat: 1.8, settings: 1.6, clock: 1.6,
};

export function Icon({ name, size = 20, className, style }: {
  name: IconName; size?: number; className?: string; style?: CSSProperties;
}): React.ReactElement {
  const Glyph = ICONS[name];
  return <Glyph size={size} strokeWidth={strokeWidths[name] ?? 1.7} className={className} style={style} aria-hidden="true" />;
}

export function AppearanceIcon({ mode, size = 17 }: {
  mode: 'light' | 'dark' | 'system'; size?: number;
}): React.ReactElement {
  const Glyph = mode === 'light' ? Sun : mode === 'dark' ? Moon : Contrast;
  return <Glyph size={size} strokeWidth={1.7} aria-hidden="true" />;
}

/** 与桌面端工具名对齐；保留 Tabler 的 world-search、world-download 和 photo-ai。 */
export function ToolIcon({ name, size = iconSize.tool }: { name: string; size?: number }): React.ReactElement | null {
  const n = name.toLowerCase();
  const isMcp = n.startsWith('mcp__') || n === 'search_mcp_tools' || n === 'call_mcp_tool';
  const props = { size, className: 'tool-icon', 'aria-hidden': true };
  const tabler = {
    width: size, height: size, className: 'tool-icon', 'aria-hidden': true,
    viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2,
    strokeLinecap: 'round', strokeLinejoin: 'round',
  } as const;
  switch (isMcp ? 'mcp' : n) {
    case 'create_scheduled_task': case 'update_scheduled_task': case 'read_scheduled_tasks':
      return <Clock {...props} />;
    case 'bash': case 'powershell': return <SquareTerminal {...props} />;
    case 'edit': return <FilePen {...props} />;
    case 'read': return <Eye {...props} />;
    case 'list_image_models': return <Image {...props} />;
    case 'write': return <PenLine {...props} />;
    case 'grep': return <FileSearchCorner {...props} />;
    case 'find': return <FolderOpen {...props} />;
    case 'ls': return <Folder {...props} />;
    case 'subagent': case 'task': case 'create_agent_template': case 'list_agents': case 'read_agent_log': case 'stop_agent':
      return <Bot {...props} />;
    case 'memory': case 'experience': case 'learn': case 'search_experiences': case 'use_skill': case 'manage_skill':
    case 'import_skill': case 'import_mcp_server':
      return <Wrench {...props} />;
    case 'mcp': return <Plug {...props} />;
    case 'show_confirm_dev': case 'refresh_tasks': case 'set_task_status': case 'show_prototype':
      return <FolderKanban {...props} />;
    case 'list_issues': case 'set_issue_status': return <Bug {...props} />;
    case 'todo_write': case 'todo_user': return <ListClock {...props} />;
    case 'ask_user': case 'offer_domain_guidance': return <MessageCircleQuestionMark {...props} />;
    case 'browser': return <Compass {...props} />;
    case 'web_search': return (
      <svg {...tabler}>
        <path d="M21 12a9 9 0 1 0 -9 9" />
        <path d="M3.6 9h16.8" />
        <path d="M3.6 15h7.9" />
        <path d="M11.5 3a17 17 0 0 0 0 18" />
        <path d="M12.5 3a16.984 16.984 0 0 1 2.574 8.62" />
        <path d="M15 18a3 3 0 1 0 6 0a3 3 0 1 0 -6 0" />
        <path d="M20.2 20.2l1.8 1.8" />
      </svg>
    );
    case 'web_fetch': return (
      <svg {...tabler}>
        <path d="M21 12a9 9 0 1 0 -9 9" />
        <path d="M3.6 9h16.8" />
        <path d="M3.6 15h8.4" />
        <path d="M11.578 3a17 17 0 0 0 0 18" />
        <path d="M12.5 3c1.719 2.755 2.5 5.876 2.5 9" />
        <path d="M18 14v7m-3 -3l3 3l3 -3" />
      </svg>
    );
    case 'generate_image': case 'describe_image': case 'inline_image': return (
      <svg {...tabler}>
        <path d="M15 8h.01" />
        <path d="M10 21h-4a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v5" />
        <path d="M3 16l5-5c.928-.893 2.072-.893 3 0l1 1" />
        <path d="M14 21v-4a2 2 0 1 1 4 0v4" />
        <path d="M14 19h4" />
        <path d="M21 15v6" />
      </svg>
    );
    default: return null;
  }
}

export function SystemKindIcon({ kind, size = iconSize.card, color }: {
  kind: string; size?: number; color?: string;
}): React.ReactElement {
  const Glyph = kind === 'delegation' ? Bot : kind === 'shell' ? SquareTerminal : Info;
  return <Glyph className="system-kind-icon" size={size} style={color ? { color } : undefined} aria-hidden="true" />;
}

export function SpinIcon({ size = iconSize.card, className = '' }: {
  size?: number; className?: string;
}): React.ReactElement {
  return <LoaderCircle className={`spin-icon ${className}`.trim()} size={size} strokeWidth={3} aria-hidden="true" />;
}

/** 折叠箭头：收起指向右，展开/返回用 CSS 旋转。 */
export function ChevronIcon({ size = iconSize.status, direction = 'right', className = '' }: {
  size?: number; direction?: 'right' | 'down' | 'left'; className?: string;
}): React.ReactElement {
  return <ChevronRight className={`chevron-icon is-${direction} ${className}`.trim()} size={size} strokeWidth={3} aria-hidden="true" />;
}

export function SendIcon({ stop }: { stop: boolean }): React.ReactElement {
  return stop
    ? <Square size={16} stroke="none" fill="currentColor" aria-hidden="true" />
    : <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M1 1l14 7-14 7 4-7-4-7z" /></svg>;
}

/** 模型选择器静态，只有运行中的状态栏播放三点聚拢动效。 */
export function ModelGlyph({ size = 15, animated = false }: { size?: number; animated?: boolean }): React.ReactElement {
  return <Share2 className={animated ? 'model-glyph is-animated' : 'model-glyph'} size={size} aria-hidden="true" />;
}

export function ComposerIcon({ kind, permission }: {
  kind: 'model' | 'permission' | 'thinking'; permission?: 'readonly' | 'standard' | 'full';
}): React.ReactElement {
  if (kind === 'model') return <ModelGlyph size={15} />;
  if (kind === 'thinking') return <Icon name="think" size={15} />;
  const Glyph = permission === 'full' ? ShieldAlert : permission === 'readonly' ? ShieldLock : ShieldCheck;
  return <Glyph className="composer-permission-icon" size={15} aria-hidden="true" />;
}

export function AttachmentKindIcon({ kind }: { kind: 'image' | 'doc' }): React.ReactElement {
  const Glyph = kind === 'image' ? Image : FileText;
  return <Glyph size={15} aria-hidden="true" />;
}
