import { appText } from "../lib/i18n";
import { uiText, useUiLocale } from "../lib/i18n";
import { useState, useEffect, useRef, useCallback } from "react";
import { flushSync } from "react-dom";
import Editor, { loader, type OnMount } from "@monaco-editor/react";
import * as monaco from "monaco-editor";
import type { editor } from "monaco-editor";
import { useTabStore } from "../stores/tab-store";
import { useSettingsStore } from "../stores/settings-store";
import { conf as mdConf, language as mdLanguage } from "../lib/markdown-monarch";
import { dirOf, isMarkdownPath } from "../lib/markdown-path";
import { MarkdownView } from "./MarkdownView";
import { FILE_READ_HINTS } from "@shared/file-read";
import { toast } from "./ui/Toast";

// Load Monaco from local bundle, not CDN.
// Worker loading handled by @dvaji/vite-plugin-monaco-editor
loader.config({ monaco });

interface EditorPanelProps {
  filePath?: string;
  fileName?: string;
}

/** markdown 面板右上角的查看方式分段（顺序即界面顺序） */
const MD_VIEW_OPTIONS: Array<{ id: "preview" | "source"; label: string }> = [
  { id: "preview", get label() { return uiText("ui.EditorPanel.preview"); } },
  { id: "source", get label() { return uiText("ui.EditorPanel.source"); } },
];

function readCSS(name: string): string {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  // Monaco 不接受 3 位 hex（如 #ccc），自动展开为 6 位
  const m = /^#([0-9a-fA-F])([0-9a-fA-F])([0-9a-fA-F])$/.exec(raw);
  return m ? `#${m[1]}${m[1]}${m[2]}${m[2]}${m[3]}${m[3]}` : raw;
}

/** 读取 CSS 字号变量的计算像素值(变量可能是 calc() 表达式,需实际测量)。
     probe 为模块级单例:复用同一隐藏元素,避免每次渲染 append/remove DOM(渲染副作用) */
let fontProbe: HTMLDivElement | null = null;
function readPx(name: string, fallback: number): number {
  if (!fontProbe) {
    fontProbe = document.createElement("div");
    fontProbe.style.position = "absolute";
    fontProbe.style.visibility = "hidden";
    document.body.appendChild(fontProbe);
  }
  fontProbe.style.fontSize = getComputedStyle(document.documentElement).getPropertyValue(name);
  const px = Number.parseFloat(getComputedStyle(fontProbe).fontSize);
  return Number.isFinite(px) && px > 0 ? px : fallback;
}

function buildMonacoTheme(): editor.IStandaloneThemeData {
  const isDark = document.documentElement.getAttribute("data-theme") === "dark";
  return {
    base: isDark ? "vs-dark" : "vs",
    inherit: true,
    // 语法高亮走 --color-code-* 语义变量（亮暗两套自动适配，与代码块统一）
    rules: [
      { token: "comment", foreground: readCSS("--color-code-cm"), fontStyle: "italic" },
      { token: "keyword", foreground: readCSS("--color-code-kw") },
      { token: "string", foreground: readCSS("--color-code-str") },
      { token: "number", foreground: readCSS("--color-code-num") },
      { token: "type", foreground: readCSS("--color-code-type") },
      { token: "function", foreground: readCSS("--color-code-fn") },
      // markdown 标题：正文色（GitHub 风格），不继承 keyword
      { token: "markup.heading", foreground: readCSS("--color-text-primary") },
    ],
    colors: {
      "editor.background": readCSS("--color-monaco-bg"),
      "editor.foreground": readCSS("--color-monaco-fg"),
      "editor.lineHighlightBackground": readCSS("--color-monaco-line-highlight"),
      "editor.selectionBackground": readCSS("--color-monaco-selection"),
      "editor.inactiveSelectionBackground": readCSS("--color-monaco-inactive-selection"),
      "editorCursor.foreground": readCSS("--color-monaco-cursor"),
      "editorLineNumber.foreground": readCSS("--color-monaco-line-number"),
      "editorLineNumber.activeForeground": readCSS("--color-monaco-line-number-active"),
      "editorGutter.background": readCSS("--color-monaco-gutter-bg"),
      "editorWidget.background": readCSS("--color-monaco-widget-bg"),
      "editorWidget.border": readCSS("--color-monaco-widget-border"),
      "input.background": readCSS("--color-monaco-widget-bg"),
      "input.border": readCSS("--color-monaco-widget-border"),
      "focusBorder": readCSS("--color-monaco-focus"),
    },
  };
}

function langForFile(name: string | undefined): string {
  if (!name) return "plaintext";
  const ext = name.split(".").pop()?.toLowerCase();
  switch (ext) {
    case "json": return "json";
    case "js":
    case "jsx":
    case "mjs":
    case "cjs": return "javascript";
    case "ts":
    case "tsx": return "typescript";
    case "css":
    case "scss":
    case "less": return "css";
    case "html":
    case "htm": return "html";
    case "md":
    case "mdx": return "markdown";
    default: return "plaintext";
  }
}

export function EditorPanel({ filePath, fileName }: EditorPanelProps): JSX.Element {
  useUiLocale();
  const [content, setContent] = useState<string>("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null);
  const dirtyRef = useRef(false);
  const fileVersion = useRef<{ path: string; hash: string } | null>(null);
  const loadRequest = useRef(0);
  const savePending = useRef(false);

  // 主题是全局的（monaco.setTheme），多个文件 tab 的 EditorPanel 实例共存时
  // 会互相覆盖——只有当前激活的实例才设置主题（切 tab 激活变化触发）。
  // data-theme 变化时同样重建（亮暗自适应）。
  const tabs = useTabStore((s) => s.tabs);
  const activeTabId = useTabStore((s) => s.activeTabId);
  const myTab = tabs.find((t) => t.type === "file" && t.filePath === filePath);
  const myTabId = myTab?.id;
  const isActive = myTabId !== undefined && myTabId === activeTabId;

  const isMarkdown = !!filePath && isMarkdownPath(filePath);
  // markdown 默认预览（tab 未设置过 mdView 即默认值）；非 markdown 恒走 Monaco
  const view: "preview" | "source" = isMarkdown ? (myTab?.mdView ?? "preview") : "source";
  const showPreview = isMarkdown && view === "preview";

  /** 切换查看方式：选择按 tab 记忆（切走/切回、关掉重开同一文件都保持） */
  const switchView = (next: "preview" | "source"): void => {
    if (next === view || !myTabId) return;
    if (next === "preview") {
      // 切走前把 Monaco 缓冲区写回 state：预览显示当前编辑内容；切回源码时 Editor 以 value
      // 重新初始化，否则未保存的修改会随下面那次卸载一起丢
      const ed = editorRef.current;
      if (ed) setContent(ed.getValue());
      editorRef.current = null;
    }
    useTabStore.getState().updateTab(myTabId, { mdView: next });
  };

  useEffect(() => {
    const root = document.documentElement;
    const rebuild = () => {
      monaco.editor.defineTheme("easymint", buildMonacoTheme());
      monaco.editor.setTheme("easymint");
    };
    const observer = new MutationObserver(rebuild);
    observer.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
    if (isActive) rebuild();
    return () => observer.disconnect();
  }, [isActive, myTabId]);

  // 阅读字号缩放变化时同步 Monaco 编辑器字号与行高（编辑器属阅读型内容:--text-detail
  // 随 --chat-scale 缩放;行高保持 13px→22px 的原比例,字号放大时行距不挤压）
  const chatFontScale = useSettingsStore((s) => s.chatFontScale);
  useEffect(() => {
    const size = readPx("--text-detail", 13);
    editorRef.current?.updateOptions({ fontSize: size, lineHeight: Math.round(size * 1.7) });
  }, [chatFontScale]);

  // Load file content：失败给一句可读的提示（原因码 → 文案），不留一片空白编辑器
  // （口径见 @shared/file-read：空文件与读失败必须区分得开）
  const load = useCallback(async (): Promise<void> => {
    const request = ++loadRequest.current;
    fileVersion.current = null;
    if (!filePath) { setContent(""); setError(null); dirtyRef.current = false; return; }
    setLoading(true);
    setError(null);
    dirtyRef.current = false;
    try {
      const res = await window.electronAPI.file.readContent(filePath, true);
      if (request !== loadRequest.current) return;
      if (res.ok) { setContent(res.content); fileVersion.current = { path: filePath, hash: res.hash }; }
      else { setContent(""); setError(FILE_READ_HINTS[res.reason]); }
    } catch (e: unknown) {
      if (request === loadRequest.current) setError(e instanceof Error ? e.message : uiText("ui.EditorPanel.couldNotLoadFile"));
    } finally {
      if (request === loadRequest.current) setLoading(false);
    }
  }, [filePath]);

  useEffect(() => { void load(); return () => { loadRequest.current++; fileVersion.current = null; }; }, [load]);

  // Reload only clean buffers when a recorded turn changes their on-disk file.
  // A user edit or save that starts while the read is pending always wins.
  useEffect(() => {
    if (!filePath || !window.electronAPI?.turnFileChanges) return;
    const normalize = (value: string) => window.electronAPI.platform === "win32" ? value.replaceAll("/", "\\").toLowerCase() : value;
    return window.electronAPI.turnFileChanges.onChange((_project, _session, paths) => {
      if (!paths?.some(candidate => normalize(candidate) === normalize(filePath)) || dirtyRef.current || savePending.current) return;
      const request = ++loadRequest.current;
      const version = fileVersion.current;
      void window.electronAPI.file.readContent(filePath, true).then(result => {
        if (request !== loadRequest.current) return;
        if (dirtyRef.current || savePending.current || fileVersion.current !== version) { setLoading(false); return; }
        flushSync(() => {
          if (result.ok) {
            setContent(result.content); setError(null);
            fileVersion.current = { path: filePath, hash: result.hash };
          } else {
            setContent(""); setError(FILE_READ_HINTS[result.reason]); fileVersion.current = null;
          }
          setLoading(false);
        });
      }).catch(error => {
        if (request === loadRequest.current) {
          setLoading(false);
          if (!version && !dirtyRef.current) setError(error instanceof Error ? error.message : uiText("ui.EditorPanel.couldNotLoadFile"));
        }
        console.warn("[editor] 无法刷新文件:", error);
      });
    });
  }, [filePath]);

  const handleMount: OnMount = (editor) => {
    editorRef.current = editor;
    editor.addCommand(2097 /* KeyMod.CtrlCmd | KeyCode.KeyS */, () => {
      if (!filePath || savePending.current) return;
      const version = fileVersion.current;
      if (!version || version.path !== filePath) { toast(uiText("ui.EditorPanel.fileVersionUnavailable")); return; }
      const text = editor.getValue();
      savePending.current = true;
      window.electronAPI.file.writeContent(filePath, text, version.hash).then(result => {
        if (fileVersion.current?.path !== filePath) return;
        fileVersion.current = { path: filePath, hash: result.hash };
        // A save acknowledges its submitted snapshot, never edits typed while it was pending.
        if (editorRef.current !== editor || editor.getValue() !== text) return;
        const tabs = useTabStore.getState().tabs;
        const tab = tabs.find((t) => t.filePath === filePath);
        if (tab) useTabStore.getState().setDirty(tab.id, false);
        dirtyRef.current = false;
        setSaved(true);
        setTimeout(() => setSaved(false), 1500);
      }).catch(cause => {
        toast(appText(cause instanceof Error ? cause.message : String(cause)));
        if (fileVersion.current?.path !== filePath) return;
        dirtyRef.current = true;
        const tab = useTabStore.getState().tabs.find(value => value.filePath === filePath);
        if (tab) useTabStore.getState().setDirty(tab.id, true);
      }).finally(() => { savePending.current = false; });
    });
  };

  const handleChange = () => {
    setSaved(false);
    if (fileName && !dirtyRef.current) {
      dirtyRef.current = true;
      const tabs = useTabStore.getState().tabs;
      const tab = tabs.find((t) => t.filePath === filePath);
      if (tab) useTabStore.getState().setDirty(tab.id, true);
    }
  };

  // Welcome page
  if (!filePath) {
    return (
      <div className="flex items-center justify-center h-full text-text-secondary">
        <div className="text-center -mt-10">
          <p className="text-base font-medium text-text-primary mb-1">{uiText("onboarding.welcome")}</p>
          <p className="text-sm">{uiText("ui.EditorPanel.useTheButtonsOrChatWithMint")}</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex items-center justify-center h-full">
        <div className="text-center">
          <p className="text-danger text-sm mb-3">{appText(error)}</p>
          <button className="px-3 py-1 text-xs btn-accent rounded-[var(--radius-lg)]"
            onClick={() => { void load(); }}>
            {uiText("ui.ChatPanel.retry")}</button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full overflow-hidden">
      <div className="flex-1 flex flex-col min-w-0">
        {isMarkdown && (
          // 查看方式分段在面板右上角:预览/源码两态,选择按 tab 记忆（见 switchView）
          <div className="flex items-center justify-end gap-1 px-3 py-1.5 border-b border-border shrink-0">
            {MD_VIEW_OPTIONS.map((o) => (
              <button
                key={o.id}
                type="button"
                onClick={() => switchView(o.id)}
                className={`px-2.5 h-6 rounded-[var(--radius-lg)] text-xs transition-all ${
                  view === o.id
                    ? "bg-[var(--preset-active)] text-text-primary"
                    : "bg-[var(--preset-idle)] hover:shadow-[inset_0_0_0_999px_var(--preset-hover)] text-text-secondary"
                }`}
              >
                {o.label}
              </button>
            ))}
          </div>
        )}
        {showPreview ? (
          loading ? (
            <div className="flex-1 flex items-center justify-center text-text-secondary text-sm">{uiText("ui.EditorPanel.loading")}</div>
          ) : (
            <div className="flex-1 overflow-y-auto px-6 py-5">
              <MarkdownView text={content} baseDir={dirOf(filePath)} />
            </div>
          )
        ) : (
          // 预览时不挂载 Monaco（切回源码重新初始化）：markdown 默认预览，留着实例等于白占一份编辑器状态
          <div className="flex-1 min-h-0 relative">
            <Editor
              key={filePath}
              height="100%"
              language={langForFile(fileName)}
              value={content}
              loading={<div className="flex items-center justify-center h-full text-text-secondary text-sm">{uiText("ui.EditorPanel.loading")}</div>}
              beforeMount={(monaco) => {
                // 使用本地修正版 markdown 定义（标题 token = markup.heading）
                monaco.languages.setMonarchTokensProvider("markdown", mdLanguage);
                monaco.languages.setLanguageConfiguration("markdown", mdConf);
                monaco.editor.defineTheme("easymint", buildMonacoTheme());
              }}
              onMount={handleMount}
              onChange={handleChange}
              theme="easymint"
              options={{
                fontSize: readPx("--text-detail", 13), // 阅读档(13px 基准,与旧 --text-sm 等值,默认 100% 视觉不变)
                fontFamily: "'SF Mono', 'Cascadia Code', 'JetBrains Mono', Menlo, Consolas, monospace",
                lineHeight: Math.round(readPx("--text-detail", 13) * 1.7), // 13px→22px 原比例,随字号缩放
                lineNumbersMinChars: 4,
                // 行号与代码间距 = lineDecorationsWidth(默认10) + folding(16) = 26px
                // 收紧：装饰区 0（折叠箭头保留，间距 16px）
                lineDecorationsWidth: 10,
                minimap: { enabled: false },
                scrollbar: { vertical: "hidden", horizontal: "hidden", verticalScrollbarSize: 0, horizontalScrollbarSize: 0 },
                scrollBeyondLastLine: false,
                wordWrap: "on",
                tabSize: 2,
                renderWhitespace: "selection",
                bracketPairColorization: { enabled: true },
                guides: { bracketPairs: true },
                padding: { top: 8 },
                smoothScrolling: false,
                cursorBlinking: "blink",
                cursorSmoothCaretAnimation: "off",
              }}
            />
          </div>
        )}
        {saved && (
          <div className="absolute bottom-2 right-2 px-2 py-0.5 rounded-[var(--radius-lg)] bg-accent-bg text-accent text-xs">
            {uiText("ui.EditorPanel.saved")}</div>
        )}
      </div>
    </div>
  );
}
