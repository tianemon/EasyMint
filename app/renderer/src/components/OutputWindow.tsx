import { ArrowDown, Folder, LoaderCircle } from "lucide-react";
import { uiText, useUiLocale } from "../lib/i18n";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { ansiToHtml } from "../lib/ansi-colors";
import { Modal } from "./ui/Modal";
import { DialogCloseButton } from "./ui/DialogCloseButton";

/** 整块输出（后台 shell 的 content 模式）——ANSI 解析按内容缓存：
 *  这个串每帧都在增长，内联写 ansiToHtml(content) 会让整块内容每帧重解析一遍 */
const ShellOutputBody = memo(function ShellOutputBody({ content }: { content: string }): JSX.Element {
  const html = useMemo(() => ansiToHtml(content), [content]);
  const inner = useMemo(() => ({ __html: html }), [html]);
  return <pre className="whitespace-pre-wrap break-words text-text-primary leading-relaxed" dangerouslySetInnerHTML={inner} />;
});

interface OutputWindowProps {
  command: string;
  running: boolean;
  content?: string;
  logPath?: string;
  truncated?: boolean;
  onClose: () => void;
}

export function OutputWindow({ command, running, content, logPath, truncated, onClose }: OutputWindowProps): JSX.Element {
  useUiLocale();
  const outputRef = useRef<HTMLDivElement>(null);
  // 自动贴底跟随:用户滚离底部(dist>8)停止,回底按钮恢复
  const autoScrollRef = useRef(true);
  const lastUserInputRef = useRef(0);
  const [awayFromBottom, setAwayFromBottom] = useState(false);

  const markUserInput = (): void => { lastUserInputRef.current = Date.now(); };
  const handleUserInput = (): void => markUserInput();
  const handleScroll = (): void => {
    if (Date.now() - lastUserInputRef.current > 500) return;
    const el = outputRef.current; if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const atBottom = distFromBottom < 8;
    autoScrollRef.current = atBottom;
    setAwayFromBottom(!atBottom);
  };
  const scrollToBottom = (): void => {
    const el = outputRef.current;
    if (el) el.scrollTop = el.scrollHeight;
    autoScrollRef.current = true;
    setAwayFromBottom(false);
  };

  // 自动滚底(仅自动跟随态)
  useEffect(() => {
    if (!autoScrollRef.current) return;
    if (outputRef.current) outputRef.current.scrollTop = outputRef.current.scrollHeight;
  }, [content]);

  // Ctrl+A 接管:焦点或选择锚点在窗口内时只全选输出区。聊天页有 document 级全局 Ctrl+A
  // 拦截(只认消息气泡),焦点在窗口外时事件到不了窗口 div 的 onKeyDown,输出区无法全选;
  // 此处按「焦点/锚点是否在 .output-window 内」判定归属,窗口内接管、窗口外让位聊天逻辑
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "a") return;
      const target = e.target as Element | null;
      const sel = window.getSelection();
      const anchor = sel && sel.rangeCount > 0 ? sel.anchorNode : null;
      const anchorEl = anchor ? (anchor.nodeType === Node.TEXT_NODE ? anchor.parentElement : (anchor as Element)) : null;
      const inWindow = (target && target.closest(".output-window")) || (anchorEl && anchorEl.closest(".output-window"));
      if (!inWindow) return;
      e.preventDefault();
      const el = outputRef.current;
      if (!el) return;
      const range = document.createRange();
      range.selectNodeContents(el);
      sel?.removeAllRanges();
      sel?.addRange(range);
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, []);

  // Modal 的遮罩关闭为 press-release 模式(按下+松开都在遮罩才算),复用原有双判断语义:
  // 拖拽选中日志移出边缘松开不误关。Modal 内部自行 portal + 注册弹窗栈。
  return (
    <Modal
      overlayClose="press-release"
      overlayClassName="bg-black/40"
      onClose={onClose}
    >
      <div
        className="output-window relative flex flex-col w-[80vw] h-[80vh] rounded-[var(--radius-lg)] bg-[var(--modal-fill)] shadow-2xl overflow-hidden"
        tabIndex={-1}
        // Cmd/Ctrl+A 只全选输出区内容(不选整个页面)
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a") {
            e.preventDefault(); e.stopPropagation();
            const el = outputRef.current;
            if (!el) return;
            const sel = window.getSelection();
            const range = document.createRange();
            range.selectNodeContents(el);
            sel?.removeAllRanges();
            sel?.addRange(range);
          }
        }}
      >
        {/* 头部:命令 + 状态 + 日志路径(logPath) + 关闭 */}
        <div className="flex items-center gap-2 px-4 py-2.5 shrink-0 bg-[var(--color-surface-alt)]">
          {running && (
            <LoaderCircle size={13} className="animate-spin text-accent shrink-0" aria-hidden="true" />
          )}
          <span className="text-sm font-medium text-text-primary truncate flex-1" >{command}</span>
          {logPath && (
            <button
              type="button"
              onClick={() => window.electronAPI.shell.revealInFolder(logPath)}
              className="shrink-0 flex items-center gap-1 max-w-[40%] text-[length:var(--text-2xs)] font-mono text-text-muted hover:text-accent transition-colors"
              
            >
              <Folder size={12} className="shrink-0" aria-hidden="true" />
              <span className="truncate">{logPath}</span>
            </button>
          )}
          <span className="text-[length:var(--text-11)] text-text-secondary shrink-0">
            {running ? uiText("ui.OutputWindow.running") : uiText("ui.OutputWindow.finished")}
          </span>
          <DialogCloseButton onClick={onClose} />
        </div>

        {/* 输出区(可选中复制;ANSI 转彩色渲染;自动换行) */}
        <div
          ref={outputRef}
          onScroll={handleScroll}
          onWheel={handleUserInput}
          onTouchStart={handleUserInput}
          onMouseDown={handleUserInput}
          className="shell-output flex-1 min-h-0 overflow-y-auto px-4 py-3 bg-[var(--color-sidebar)]/40 font-mono text-[length:var(--text-caption)] leading-relaxed"
        >
          {truncated && (
            <div className="text-[length:var(--text-code)] text-warning mb-2 break-all">
              {uiText("ui.OutputWindow.largeLogShowingRecentOutputOnlyFull")}{logPath})
            </div>
          )}
          {content ? (
            <ShellOutputBody content={content} />
          ) : (
            <span className="text-text-secondary">{running ? uiText("ui.OutputWindow.waitingForOutput2") : uiText("ui.OutputWindow.noOutput")}</span>
          )}
        </div>

        {/* 回底按钮:滚离底部时显示,点击贴底并恢复自动跟随 */}
        {awayFromBottom && (
          <button
            type="button"
            onClick={scrollToBottom}
            className="absolute right-4 bottom-10 w-8 h-8 rounded-full bg-accent text-text-inverse shadow-lg flex items-center justify-center hover:bg-accent-hover transition-colors"
          >
            <ArrowDown size={15} aria-hidden="true" />
          </button>
        )}
      </div>
    </Modal>
  );
}
