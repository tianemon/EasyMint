import { Folder, FolderPlus, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { WorkspaceAction, WorkspaceFolder } from "@shared/project-workspaces";
import { uiText } from "../lib/i18n";
import { Modal } from "./ui/Modal";
import { DialogCloseButton } from "./ui/DialogCloseButton";

export function useWorkspaceDirectories(id: string, path: string) {
  const [visible, setVisible] = useState(false);
  const [folders, setFolders] = useState<WorkspaceFolder[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const sequence = useRef(0);
  const update = useCallback(async (action: WorkspaceAction) => {
    if (!id || !window.electronAPI?.project?.workspaces) return;
    const request = ++sequence.current;
    setBusy(true);
    setError("");
    try {
      const result = await window.electronAPI.project.workspaces(id, action);
      if (request !== sequence.current) return;
      if ("error" in result) setError(uiText(result.error));
      else setFolders(result.folders);
    } catch {
      if (request === sequence.current) setError(uiText("workspace.failed"));
    } finally {
      if (request === sequence.current) setBusy(false);
    }
  }, [id]);
  useEffect(() => {
    setVisible(false);
    setFolders([]);
    const refresh = () => void update({ type: "list" });
    refresh();
    const off = window.electronAPI?.project?.onWorkspacesChanged?.(changed => { if (id === changed) refresh(); });
    return () => { sequence.current++; off?.(); };
  }, [id, path, update]);
  const close = () => setVisible(false);
  const dialog = visible && <Modal overlayClassName="creation-dialog-overlay modal-overlay" onClose={close}>
    <section className="modal-card project-mini" role="dialog" aria-modal="true" aria-labelledby="workspace-title">
      <header><h2 id="workspace-title">{uiText("nav.workspaces")}</h2><DialogCloseButton onClick={close} /></header>
      <p className="project-note">{uiText("workspace.shared")}</p>
      <div>
        <div className="project-root"><Folder size={17} className="shrink-0" /><span className="flex-1">{path}</span>
          <small className="project-note">{uiText("workspace.primary")}</small></div>
        {folders.map(folder => <div key={folder.id} className="project-root">
          <Folder size={17} className="shrink-0" />
          <span className="flex-1">{folder.path}{!folder.available && <small className="block text-danger">{uiText("workspace.missing")}</small>}</span>
          <button type="button" className="p-2 rounded-lg" disabled={busy} aria-label={uiText("workspace.remove") + " " + folder.path}
            data-em-tooltip={uiText("workspace.remove")} onClick={() => void update({ type: "remove", id: folder.id })}><X size={16} /></button>
        </div>)}
      </div>
      {error && <p role="alert" className="text-danger">{error}</p>}
      <footer><button className="btn-accent" disabled={busy} onClick={() => void update({ type: "add" })}>
        <FolderPlus size={16} />{uiText("workspace.add")}</button></footer>
    </section>
  </Modal>;
  return {
    open: () => { setVisible(true); void update({ type: "list" }); },
    dialog,
    roots: folders.filter(folder => folder.available).map(folder => folder.path),
  };
}
