import {useProjectCommands} from "./project-plugins/Dock";
import { File as FileIcon, Folder, FolderOpen } from "lucide-react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useEffect, useEffectEvent, useMemo, useRef, useState, type CSSProperties } from "react";
import { appText, uiText, useUiLocale } from "../lib/i18n";
import { ContextMenu, type ContextMenuData } from "./ContextMenu";
import { toast } from "./ui/Toast";
import type { ProjectDirectoryBookmark } from "@shared/project-files";

interface FileTreePanelProps {
  projectPath: string;
  additionalRoots?: string[];
  active?: boolean;
  onReferenceFile?: (file: FileNode) => void;
  onOpenFile?: (file: FileNode) => void;
}

interface DirectoryListing {
  nodes?: FileNode[];
  error?: string;
  revision?: string;
  cursor?: string;
  bookmark?: ProjectDirectoryBookmark;
  loading?: boolean;
}

type FileRow =
  | { kind: "node"; node: FileNode; depth: number }
  | { kind: "more"; directory: string; cursor: string; depth: number }
  | { kind: "error"; directory: string; error: string; depth: number };

const rowHeight = 28;
const virtualizationThreshold = 150;

function getVisibleRows(root: string, additional: string[], directories: Map<string, DirectoryListing>, expanded: Set<string>): FileRow[] {
  const rows: FileRow[] = [];
  function append(directory: string, depth: number) {
    const listing = directories.get(directory);
    for (const node of listing?.nodes ?? []) {
      rows.push({ kind: "node", node, depth });
      if (node.isDirectory && expanded.has(node.path)) append(node.path, depth + 1);
    }
    if (listing?.error) rows.push({ kind: "error", directory, error: listing.error, depth });
    else if (listing?.cursor) rows.push({ kind: "more", directory, cursor: listing.cursor, depth });
  }
  if (!additional.length) append(root, 0);
  else for (const path of [root, ...additional]) {
    const name = path.split(/[\\/]/).filter(Boolean).pop() || path;
    rows.push({ kind: "node", node: { name, path, isDirectory: true }, depth: 0 });
    if (expanded.has(path)) append(path, 1);
  }
  return rows;
}

export function FileTreePanel(props: FileTreePanelProps): JSX.Element {
  return <ProjectFileTree key={JSON.stringify([props.projectPath, props.additionalRoots])} {...props} />;
}

function ProjectFileTree({ projectPath, additionalRoots = [], active = true, onReferenceFile, onOpenFile }: FileTreePanelProps): JSX.Element {
  useUiLocale();
  const [directories, setDirectories] = useState(() => new Map<string, DirectoryListing>());
  const [expanded, setExpanded] = useState(() => new Set<string>(additionalRoots.length ? [projectPath] : []));
  const [selectedPath, setSelectedPath] = useState<string>();
  const [menu, setMenu] = useState<ContextMenuData | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const listings = useRef(directories);
  const pending = useRef(new Map<string, { append: boolean }>());
  const cursors = useRef(new Set<string>());
  const rows = useMemo(() => getVisibleRows(projectPath, additionalRoots, directories, expanded), [projectPath, additionalRoots, directories, expanded]);
  const virtualized = rows.length > virtualizationThreshold;
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    getItemKey: (index) => keyFor(rows[index]!),
    estimateSize: () => rowHeight,
    overscan: 8,
    enabled: active && virtualized,
    useFlushSync: false,
  });
  const virtualItems = virtualizer.getVirtualItems();

  function release(cursor?: string) {
    if (!cursor) return;
    cursors.current.delete(cursor);
    void window.electronAPI.file.releaseTreeCursor?.(cursor).catch(() => {});
  }

  function loadDirectory(directory: string, requestCursor?: string, force = false) {
    const cached = listings.current.get(directory);
    const inFlight = pending.current.get(directory);
    if (inFlight?.append || (requestCursor && (requestCursor !== cached?.cursor || inFlight))) return;
    const append = Boolean(requestCursor);
    const request = { append };
    pending.current.set(directory, request);
    update({ loading: true, error: undefined });

    function update(patch: DirectoryListing) {
      const previous = listings.current;
      const next = new Map(previous).set(directory, { ...previous.get(directory), ...patch });
      listings.current = next;
      setDirectories(next);
    }
    const options = requestCursor
      ? { cursor: requestCursor, ...(cached?.bookmark && { bookmark: cached.bookmark }) }
      : { revision: force ? undefined : cached?.revision };
    void window.electronAPI.file.readTree(directory, options).then(
      (page) => {
        if (requestCursor) cursors.current.delete(requestCursor);
        if (pending.current.get(directory) !== request) {
          release(page.cursor);
          return;
        }
        pending.current.delete(directory);
        if (page.restart) {
          loadDirectory(directory, undefined, true);
          return;
        }
        if (page.unchanged) {
          update({ loading: false });
          return;
        }
        if (!append) release(cached?.cursor);
        if (page.cursor) cursors.current.add(page.cursor);
        update({
          nodes: append ? [...(cached?.nodes ?? []), ...page.nodes] : page.nodes,
          revision: page.revision,
          cursor: page.cursor,
          bookmark: page.bookmark,
          error: undefined,
          loading: false,
        });
      },
      (error: unknown) => {
        release(requestCursor);
        if (pending.current.get(directory) !== request) return;
        pending.current.delete(directory);
        update({
          loading: false,
          error: error instanceof Error ? appText(error.message) : uiText("ui.FileTreePanel.couldNotLoadFileTree"),
        });
      },
    );
  }

  const refreshVisible = useEffectEvent(() => {
    loadDirectory(projectPath);
    if (expanded.size === 0) return;
    for (const row of rows) {
      if (row.kind === "node" && row.node.path !== projectPath && row.node.isDirectory && expanded.has(row.node.path)) loadDirectory(row.node.path);
    }
  });

  useEffect(() => {
    const requests = pending.current;
    const openCursors = cursors.current;
    return () => {
      requests.clear();
      for (const cursor of openCursors) void window.electronAPI.file.releaseTreeCursor?.(cursor).catch(() => {});
      openCursors.clear();
    };
  }, []);

  useEffect(() => {
    if (!active) setMenu(null);
    else if (projectPath) refreshVisible();
  }, [active, projectPath]);

  const readVisiblePages = useEffectEvent(() => {
    for (const item of virtualItems) {
      const row = rows[item.index];
      if (row?.kind === "more") loadDirectory(row.directory, row.cursor);
    }
  });

  useEffect(() => {
    if (active && virtualized) readVisiblePages();
  }, [active, virtualized, virtualItems, rows]);

  function toggleDirectory(path: string) {
    const isExpanded = expanded.has(path);
    setExpanded((previous) => {
      const next = new Set(previous);
      if (isExpanded) next.delete(path);
      else next.add(path);
      return next;
    });
    if (!isExpanded && !pending.current.has(path)) loadDirectory(path);
  }

  async function copyPath(path: string) {
    try {
      await navigator.clipboard.writeText(path);
      toast(uiText("common.copied"));
    } catch (error) {
      toast(uiText("messages.copyFailed", { v0: error instanceof Error ? error.message : String(error) }));
    }
  }

  const fileCommands=useProjectCommands(projectPath,"em.file.actions");
  function openMenu(node: FileNode, x: number, y: number, anchor?: HTMLElement) {
    setSelectedPath(node.path);
    const items: ContextMenuData["items"] = [
      { id: "copy", label: uiText("ui.FileTreePanel.copyFullPath"), onClick: () => void copyPath(node.path) },
    ];
    if (onReferenceFile) {
      items.push({ id: "reference", label: uiText("ui.FileTreePanel.referenceInChat"), onClick: () => onReferenceFile(node) });
    }
    for(const c of fileCommands)items.push({...c,onClick:()=>c.run({path:node.path})});
    setMenu({ x, y, anchor, items });
  }

  function keyFor(row: FileRow) {
    if (row.kind === "node") return row.node.path;
    return row.directory + "/\0" + (row.kind === "more" ? row.cursor : "error");
  }

  function renderRow(row: FileRow, position?: CSSProperties) {
    const key = keyFor(row);
    const indent = `min(${14 + row.depth * 16}px, 45%)`;
    if (row.kind === "more") {
      const loading = directories.get(row.directory)?.loading;
      return (
        <button key={key} type="button" className="w-full pr-2 text-left text-xs text-text-secondary hover:bg-surface-hover"
          style={{ ...position, height: rowHeight, paddingInlineStart: indent }}
          disabled={loading} onClick={() => loadDirectory(row.directory, row.cursor)}>
          {uiText(loading ? "ui.FileTreePanel.loading" : "ui.FileTreePanel.loadMore")}
        </button>
      );
    }
    if (row.kind === "error") {
      return (
        <div key={key} className="flex w-full items-center gap-2 pr-2 text-xs text-danger"
          style={{ ...position, height: rowHeight, paddingInlineStart: indent }}>
          <span role="alert" className="min-w-0 flex-1 truncate" data-em-tooltip={row.error}>{row.error}</span>
          <button type="button" className="shrink-0 rounded px-1 hover:bg-surface-hover"
            onClick={() => loadDirectory(row.directory, directories.get(row.directory)?.cursor)}>
            {uiText("ui.ChatPanel.retry")}
          </button>
        </div>
      );
    }

    const { node } = row;
    const isExpanded = expanded.has(node.path);
    const TreeIcon = node.isDirectory ? (isExpanded ? FolderOpen : Folder) : FileIcon;
    const selected = selectedPath === node.path;
    const listing = directories.get(node.path);
    const loading = isExpanded && !listing?.nodes && !listing?.error;
    return (
      <button
        key={key}
        type="button"
        className={`w-full flex items-center gap-1.5 pr-2 text-left text-xs font-mono text-text-primary transition-colors ${selected ? "bg-accent-high" : "hover:bg-surface-hover"}`}
        style={{ ...position, height: rowHeight, paddingInlineStart: indent }}
        data-em-tooltip={node.path}
        aria-expanded={node.isDirectory ? isExpanded : undefined}
        aria-busy={loading || undefined}
        aria-haspopup="menu"
        onClick={() => {
          if (node.isDirectory) toggleDirectory(node.path);
          else {
            setSelectedPath(node.path);
            onOpenFile?.(node);
          }
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          openMenu(node, event.clientX, event.clientY);
        }}
        onKeyDown={(event) => {
          if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
            event.preventDefault();
            openMenu(node, 0, 0, event.currentTarget);
          }
        }}
      >
        <TreeIcon size={14} strokeWidth={1.5} className="w-3.5 h-3.5 shrink-0 text-text-secondary" aria-hidden="true" />
        <span className="truncate">{node.name}</span>
      </button>
    );
  }

  const root = directories.get(projectPath);
  return (
    <div ref={scrollRef} className="sb-content" hidden={!active} onScroll={menu ? () => setMenu(null) : undefined}>
      {!additionalRoots.length && root?.error && !root.nodes?.length ? (
        <div className="p-4 text-center">
          <p role="alert" className="mb-2 text-sm text-danger">{root.error}</p>
          <button type="button" className="settings-action" onClick={() => loadDirectory(projectPath)}>
            {uiText("ui.ChatPanel.retry")}
          </button>
        </div>
      ) : !projectPath || (!additionalRoots.length && root?.nodes?.length === 0) ? (
        <p className="py-8 text-center text-xs text-text-secondary">{uiText("ui.FileTreePanel.noProjectFiles")}</p>
      ) : !additionalRoots.length && !root?.nodes ? (
        <p role="status" className="py-4 text-center text-xs text-text-secondary">{uiText("ui.FileTreePanel.loading")}</p>
      ) : virtualized ? (
        <div className="relative" style={{ height: virtualizer.getTotalSize() }}>
          {virtualItems.map(({ index, start }) => renderRow(rows[index]!, {
            position: "absolute", insetInlineStart: 0, top: 0, transform: `translateY(${start}px)`,
          }))}
        </div>
      ) : rows.map((row) => renderRow(row))}
      <ContextMenu menu={active ? menu : null} keyboard onClose={() => setMenu(null)} />
    </div>
  );
}
