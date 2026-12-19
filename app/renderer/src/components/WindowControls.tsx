import { Copy, Minus, Square, X } from "lucide-react";
import { uiText, useUiLocale } from "../lib/i18n";
import { useEffect, useState } from "react";

/** Windows 自绘窗口按钮（最小化/最大化/关闭）——仅 win32 渲染，主题跟随 CSS 变量；
    位置与 TabBar 右侧预留（padding-right 120px）对齐 */
export function WindowControls({ includeLinux = false }: { includeLinux?: boolean } = {}): JSX.Element | null {
  useUiLocale();
  const platform = window.electronAPI?.platform;
  const showControls = platform === "win32" || (includeLinux && platform === "linux");
  const [isMaximized, setIsMaximized] = useState(false);

  // 最大化状态：初始化查询 + 订阅广播；只在状态实际变化时 setState
  // （Proma 注释的坑：频繁重渲染会让 Chromium 重算拖拽区域，期间点击按钮会被 OS 误判为标题栏点击）
  useEffect(() => {
    if (!showControls) return;
    let alive = true;
    window.electronAPI.win.isMaximized()
      .then((m) => { if (alive) setIsMaximized(m); })
      .catch((e: unknown) => console.error("[window] isMaximized failed", e));
    const unsub = window.electronAPI.win.onMaximizedChanged((m) => {
      setIsMaximized((prev) => (prev === m ? prev : m));
    });
    return () => { alive = false; unsub(); };
  }, [showControls]);

  if (!showControls) return null;

  // 注意：hover 背景类不能放公共字符串里拼接覆盖（Tailwind 按自身排序决定生效者，会导致关闭按钮的 hover:bg-danger 被 surface-hover 覆盖）
  const btnCls = "w-10 h-7 flex items-center justify-center text-text-secondary hover:text-text-primary transition-colors";
  const btnHover = "hover:bg-surface-hover";
  return (
    <div
      className="window-controls absolute top-0 right-0 z-float flex select-none"
    >
      <button type="button" aria-label={uiText("window.minimize")} className={`${btnCls} ${btnHover}`} onClick={() => { window.electronAPI.win.minimize(); }}>
        <Minus size={12} aria-hidden="true" />
      </button>
      <button type="button" aria-label={uiText(isMaximized ? "window.restore" : "window.maximize")} className={`${btnCls} ${btnHover}`}  onClick={() => { window.electronAPI.win.maximize(); }}>
        {isMaximized ? (
          <Copy size={12} aria-hidden="true" />
        ) : (
          <Square size={12} aria-hidden="true" />
        )}
      </button>
      <button type="button" aria-label={uiText("common.close")} className={`${btnCls} hover:bg-danger hover:text-white`} onClick={() => { window.electronAPI.win.close(); }}>
        <X size={12} aria-hidden="true" />
      </button>
    </div>
  );
}
