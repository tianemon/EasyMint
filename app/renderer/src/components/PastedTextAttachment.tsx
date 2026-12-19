import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { isPastedTextPath } from "@shared/pasted-text";
import { uiText } from "../lib/i18n";
import { ContextMenu } from "./ContextMenu";
import { PromptEditorDialog } from "./PromptEditorDialog";
import { toast } from "./ui/Toast";

export function PastedTextAttachment({ name, path, compact, children }: {
  name: string; path?: string; compact?: boolean; children: ReactNode;
}) {
  const [menu, setMenu] = useState<{x: number; y: number} | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  if (!path || !isPastedTextPath(path)) return <>{children}</>;

  const read = () => window.electronAPI.file.readPastedText(path);
  const open = async () => {
    try { setPreview(await read()); }
    catch { toast(uiText("assets.unavailable")); }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(preview ?? await read());
      toast(uiText("common.copied"));
    } catch (error) { toast(uiText("messages.copyFailed", {v0: String(error)})); }
  };
  const save = async () => {
    try {
      if (await window.electronAPI.file.savePastedTextAs(path)) toast(uiText("ui.EditorPanel.saved"));
    } catch { toast(uiText("assets.pasteSaveFailed")); }
  };
  const actions = [
    {label: uiText("assets.copyText"), onClick: copy},
    {label: uiText("assets.save"), onClick: save},
  ];
  return <>
    <button type="button" data-em-tooltip={name} className={`cursor-pointer hover:opacity-80 ${compact ? "flex items-center w-full h-full" : "max-w-full"}`}
      onClick={event => { event.stopPropagation(); void open(); }}
      onContextMenu={event => {
        event.stopPropagation(); event.preventDefault();
        setMenu({x: event.clientX, y: event.clientY});
      }}>{children}</button>
    {menu && createPortal(<ContextMenu keyboard onClose={() => setMenu(null)} menu={{...menu, items: [
      {label: uiText("assets.preview"), onClick: open}, ...actions,
    ]}} />, document.body)}
    {preview !== null && <PromptEditorDialog title={name} onClose={() => setPreview(null)}>
      <div className="selectable min-h-0 flex-1 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere] px-4 py-2 text-sm text-text-primary select-text" onContextMenu={event => event.stopPropagation()}>{preview}</div>
      <div className="flex justify-end gap-2 p-3">
        {actions.map(action => <button type="button" key={action.label} className="settings-action" onClick={action.onClick}>{action.label}</button>)}
      </div>
    </PromptEditorDialog>}
  </>;
}
