import { useEffect, useLayoutEffect, useState, useRef, type ReactNode, type MouseEvent } from "react";
import type { AssetOpener, AssetVersion, FileAction } from "@shared/chat-assets";
import { assetFormat, assetRef, browserAssetMime, localAssetPath } from "@shared/chat-assets";
import { parsePageState } from "@shared/page-state";
import { useViewerStore } from "../../stores/viewer-store";
import { AssetGlyph } from "../../lib/asset-glyph";
import { AssetIcon } from "./AssetIcon";
import { ContextMenu, type ContextMenuData, type ContextMenuItem } from "../ContextMenu";
import { toast } from "../ui/Toast";
import { uiText as t, useUiLocale } from "../../lib/i18n";
import "./chat-assets.css";
import { AssetContext, useAssets, showAssetError, type Selection } from "./asset-context";

function browserFile(item: Selection) {
  return browserAssetMime("path" in item.target ? item.target.path : item.stamp?.filename ?? item.name);
}

function isProjectFilePath(root: string, file: string): boolean {
  if (!root) return false;
  const windows = /^[a-z]:[\\/]|^\\\\/i.test(root);
  const normalize = (value: string) => windows ? value.replaceAll("\\", "/").toLowerCase() : value;
  const prefix = normalize(root).replace(/\/+$/, "") + "/";
  const target = normalize(file);
  return target.startsWith(prefix) &&
    target.slice(prefix.length).split("/").every((part) => part && part !== "." && part !== "..");
}

export function AssetWorkspace({
  root,
  session,
  draftTab,
  onSource,
  children,
}: {
  root: string;
  session?: string;
  draftTab?: string;
  onSource: (sid: string) => void;
  children: ReactNode;
}) {
  useUiLocale();
  const [panel, setPanel] = useState<{ scope: string; item: Selection } | null>(null);
  const [focus, setFocus] = useState<{ scope: string; item: Selection; focusComposer?: boolean } | null>(
    null,
  );
  const opener = useRef<HTMLElement | null>(null);
  const [popup, setPopup] = useState<ContextMenuData | null>(null);
  const [jump, setJump] = useState<AssetVersion | null>(null);
  const scope = root + "\n" + (session ?? (draftTab ? "tab:" + draftTab : ""));
  const pendingKey = "em.pending-page:" + scope;
  const pendingSelections = useRef(new Map<string, Selection | null>());
  const selectionRevision = useRef(0);
  const sourceGeneration = useRef(0);
  useEffect(
    () => () => {
      sourceGeneration.current++;
    },
    [scope],
  );
  const current = panel?.scope === scope ? panel : null;
  useLayoutEffect(() => {
    setPanel(null);
    let saved = pendingSelections.current.get(scope) ?? null;
    if (session && !pendingSelections.current.has(scope)) {
      try {
        const value = JSON.parse(localStorage.getItem(pendingKey) || "null");
        const ref = assetRef(value?.target?.assetId + "/" + value?.target?.version);
        const path = value?.target?.path;
        const target = ref ?? (
          typeof path === "string" && (localAssetPath(path) || isProjectFilePath(root, path)) ? { path } : null
        );
        const at = value?.at;
        const validPlacement =
          !at ||
          (ref &&
            at.sessionId === session &&
            typeof at.entryId === "string" &&
            Number.isInteger(at.slot));
        if (target && validPlacement && typeof value.name === "string") {
          saved = { target, name: value.name, at, messageOnly: value.messageOnly === true };
          if (at && "modelContent" in value)
            saved.modelContent = parsePageState(
              JSON.stringify({ modelContent: value.modelContent }),
            ).modelContent;
        }
      } catch {
        /* A stale draft is optional when desktop storage is unavailable. */
      }
      pendingSelections.current.set(scope, saved);
    }
    selectionRevision.current++;
    setFocus(saved ? { scope, item: saved } : null);
    setPopup(null);
  }, [scope, pendingKey, root, session]);
  const select: NonNullable<ReturnType<typeof useAssets>>["select"] = (item, options) => {
    if (options?.expectedRevision !== undefined && options.expectedRevision !== selectionRevision.current)
      return;
    if (item?.at && item.at.sessionId !== session) return;
    selectionRevision.current++;
    pendingSelections.current.set(scope, item);
    try {
      if (session) {
        if (item) {
          const { at, target, name, messageOnly, modelContent } = item;
          localStorage.setItem(
            pendingKey,
            JSON.stringify({ at, target, name, messageOnly, modelContent }),
          );
        } else localStorage.removeItem(pendingKey);
      }
    } catch {
      /* The in-memory selection still works. */
    }
    setFocus(item ? { scope, item, focusComposer: options?.focusComposer } : null);
  };
  const takeSelection = (item: Selection) => {
    if (pendingSelections.current.get(scope) !== item) return false;
    select(null);
    return true;
  };
  const preview = (item: Selection) => setPanel({ scope, item });
  const show = (item: Selection, origin?: "chat") => {
    const mime = browserFile(item);
    if (origin==="chat" && mime?.startsWith("image/") && mime!=="image/svg+xml") {
      const generation=sourceGeneration.current;
      void useViewerStore.getState().openAssetImage(root,item.target,()=>generation===sourceGeneration.current).catch(showAssetError);
      return;
    }
    if (window.electronAPI.linkBrowser && (mime === "text/html" || mime === "image/svg+xml")) act(item, "open");
    else preview(item);
  };
  const act = (item: Selection, action: FileAction, application?: string) => {
    void window.electronAPI.assets.act(root, item.target, action, application).catch(showAssetError);
  };
  const menu: NonNullable<ReturnType<typeof useAssets>>["menu"] = (e, item, { card, onBrowse } = {}) => {
    e.preventDefault();
    e.stopPropagation();
    opener.current = (e.target as HTMLElement).closest("button,a") || null;
    const anchor = card ? opener.current : undefined;
    if (anchor && popup?.anchor === anchor) {
      setPopup(null);
      return;
    }
    const rect = opener.current?.getBoundingClientRect();
    const anchored = !!rect && (card || (!e.clientX && !e.clientY));
    const position = {
      anchor: anchor ?? undefined,
      x: anchored ? rect!.left : e.clientX,
      y: anchored ? rect!.bottom : e.clientY,
    };
    const api = window.electronAPI.assets;
    const target = item.target;
    const loadVersions =
      !card && "assetId" in target
        ? api.versions(root, target.assetId).catch(() => [])
        : Promise.resolve([]);

    const fileActions = (file: Selection): ContextMenuItem[] => {
      const stamp = file.stamp;
      const relativePath = "path" in file.target ? file.target.path : stamp?.sourcePath;
      const format = assetFormat(relativePath ?? file.name);
      const text = format?.[0] === "document" || format?.[1].startsWith("text/");
      const copyAction = text ? "copyText" : "copyFile";
      const actions: [string, () => void][] = [];
      if (!card)
        actions.push([
          "assets.preview",
          () => {
            preview(file);
            onBrowse?.();
          },
        ]);
      actions.push([browserFile(file) ? "assets.internalBrowser" : "assets.defaultOpen", () => act(file, "open")]);
      if (!card) {
        actions.push([
          "assets.useInChat",
          () => {
            const expectedRevision = selectionRevision.current;
            const reference = (record?: AssetVersion) => {
              if (expectedRevision !== selectionRevision.current) return;
              onBrowse?.();
              const name = record?.filename || relativePath?.split(/[\\/]/).pop() || file.name;
              const target = record?.currentFile ? { path: record.sourcePath } : file.target;
              select({ ...file, target, name, stamp: record }, { focusComposer: true, expectedRevision });
            };
            const fileTarget = file.target;
            if (stamp || "path" in fileTarget) reference(stamp);
            else
              void loadVersions.then((all) =>
                reference(all.find((v) => v.version === fileTarget.version)),
              );
          },
        ]);
        if (stamp)
          actions.push([
            "assets.source",
            () => {
              onBrowse?.();
              void source(stamp);
            },
          ]);
        if (stamp && !stamp.inlineOnly)
          actions.push([
            stamp.currentFile ? "assets.archive" : "assets.archiveRevision",
            () => {
              void api
                .archive(root, file.target)
                .then(() => toast(t("assets.archived")))
                .catch(showAssetError);
            },
          ]);
      }
      actions.push(
        ["assets.openWith", () => act(file, "openWith")],
        ["assets.save", () => act(file, "save")],
        ["assets.copyPath", () => act(file, "copyPath")],
        [text ? "assets.copyText" : "assets.copyFile", () => act(file, copyAction)],
        [
          window.electronAPI.platform === "darwin" ? "assets.finder" : "assets.reveal",
          () => act(file, "reveal"),
        ],
      );
      return actions.map(([key, onClick]) => ({ id: key, label: t(key), onClick }));
    };

    let rootMenu: ContextMenuData = { ...position, items: fileActions(item) };
    let apps: AssetOpener[] = [];
    let versions: AssetVersion[] = [];
    setPopup(rootMenu);
    const refresh = () => {
      const previousMenu = rootMenu;
      const stamp =
        item.stamp ??
        ("assetId" in target ? versions.find((v) => v.version === target.version) : undefined);
      const items = fileActions({ ...item, stamp });
      const preferred = apps.find((a) => a.preferred);
      const at = card ? 0 : 1;
      const inBrowser = browserFile({ ...item, stamp });
      if (preferred && !inBrowser)
        items[at] = {
          id: "assets.defaultOpen",
          label: t("assets.openIn", { name: preferred.name }),
          onClick: () => act(item, "open"),
        };
      if (card)
        items.splice(
          at + 1,
          0,
          ...apps
            .filter((a) => inBrowser || !a.preferred)
            .map((app) => ({
              id: "open-with:" + app.id,
              label: app.name,
              onClick: () => act(item, "openWith", app.id),
            })),
        );
      const resolved = { ...position, items };
      if (versions.length > 1) {
        const showVersions = () =>
          setPopup({
            ...position,
            items: [
              ...versions.map((version) => ({
                id: "version:" + version.version,
                label: version.currentFile ? t("assets.currentFile") : `V${version.version}`,
                onClick: () => {
                  const file = {
                    target: { assetId: version.assetId, version: version.version },
                    name: version.filename,
                    stamp: version,
                  };
                  setPopup({
                    ...position,
                    items: [
                      ...fileActions(file),
                      { id: "back", label: t("common.back"), onClick: showVersions },
                    ],
                  });
                },
              })),
              { id: "back", label: t("common.back"), onClick: () => setPopup(rootMenu) },
            ],
          });
        items.splice(4, 0, { id: "assets.versions", label: t("assets.versions"), onClick: showVersions });
      }
      rootMenu = resolved;
      setPopup((current) => (current === previousMenu ? resolved : current));
    };
    void loadVersions.then((all) => {
      if (!all.length) return;
      versions = all;
      refresh();
    });
    void api
      .openers(root, target)
      .then((openers) => {
        if (!openers.length) return;
        apps = openers;
        refresh();
      })
      .catch(() => {
        /* The default application remains available. */
      });
  };
  function handleLink(e: MouseEvent, right: boolean) {
    const anchor = (e.target as HTMLElement).closest?.("a");
    if (!anchor?.closest(".msg-ai-flow,.subagent-ai-content,[data-pin-content]")) return;
    const path = anchor.dataset.emFile;
    const version = anchor.dataset.emAsset && assetRef(anchor.dataset.emAsset);
    if (path || version) {
      e.preventDefault();
      e.stopPropagation();
      const item = {
        target: version || { path: path! },
        name: path || anchor.dataset.emFilename || anchor.textContent || "",
      };
      if (right) menu(e, item);
      else if (version && !browserFile(item)) {
        // Historical links may carry only an opaque delivery reference and a human label.
        const generation = sourceGeneration.current;
        void window.electronAPI.assets.versions(root, version.assetId).then(versions => {
          if (generation === sourceGeneration.current) show({...item, stamp: versions.find(v => v.version === version.version)},"chat");
        }).catch(showAssetError);
      } else show(item,"chat");
    } else if (right && /^https?:\/\//i.test(anchor.href)) {
      e.preventDefault();
      e.stopPropagation();
      opener.current = anchor;
      const url = anchor.href;
      setPopup({
        x: e.clientX,
        y: e.clientY,
        items: [
          {
            label: t("assets.browser"),
            onClick: () => window.open(url, "_blank", "noopener"),
          },
          {
            label: t("assets.copyLink"),
            onClick: () => {
              void navigator.clipboard.writeText(url).catch(showAssetError);
            },
          },
        ],
      });
    }
  }
  const source = async (v: AssetVersion) => {
    const generation = ++sourceGeneration.current;
    try {
      const history = await window.electronAPI.conv.messages(v.sessionId, root);
      if (generation !== sourceGeneration.current) return;
      if (!history.some((m) => m.uuid === v.entryId)) {
        toast(t("assets.unavailable"));
        return;
      }
      setJump(v);
      onSource(v.sessionId);
    } catch (e) {
      showAssetError(e);
    }
  };
  return (
    <AssetContext.Provider
      value={{
        root,
        session,
        jump,
        clearJump: () => setJump(null),
        viewing: current?.item ?? null,
        selection: focus?.scope === scope ? focus.item : null,
        focusComposer: focus?.scope === scope && !!focus.focusComposer,
        selectionRevision: () => selectionRevision.current,
        select,
        takeSelection,
        show,
        close: () => setPanel(null),
        act,
        menu,
        menuAnchor: popup?.anchor,
      }}
    >
      <div
        style={{ display: "contents" }}
        onClickCapture={(e) => handleLink(e, false)}
        onContextMenuCapture={(e) => handleLink(e, true)}
      >
        {children}
        <ContextMenu
          keyboard
          borderless
          menu={popup}
          onClose={() => {
            setPopup(null);
            opener.current?.focus({ preventScroll: true });
          }}
        />
      </div>
    </AssetContext.Provider>
  );
}

export function AssetCard({ item }: { item: Selection }) {
  const ctx = useAssets();
  const menuButton = useRef<HTMLButtonElement>(null);
  const [file, setFile] = useState("");
  const ref = "assetId" in item.target ? item.target : null;
  useEffect(() => {
    let live = true;
    setFile("");
    if (ctx && ref)
      void window.electronAPI.assets
        .versions(ctx.root, ref.assetId)
        .then((all) => {
          const version = all.find((v) => v.version === ref.version);
          if (live && version) setFile(version.filename);
        })
        .catch(() => {});
    return () => {
      live = false;
    };
  }, [ctx?.root, ref?.assetId, ref?.version]);
  if (!ctx) return null;
  const name =
    "path" in item.target ? item.target.path.split(/[\\/]/).pop() || item.name : file || item.name;
  const cardItem = { ...item, name };
  return (
    <div className="em-asset-card" onContextMenu={(e) => ctx.menu(e, cardItem)}>
      <button
        type="button"
        className="em-asset-card-name"
        data-em-tooltip={name}
        onClick={() => ctx.show(cardItem,"chat")}
      >
        <span className="em-asset-file-icon" aria-hidden="true">
          <AssetGlyph filename={name} kind={item.stamp?.kind} />
        </span>
        <span className="em-asset-file-text">
          <span className="em-asset-filename">{name}</span>
          <small>
            {/\.docx?$/i.test(name)
              ? "Word"
              : name.includes(".")
                ? name.split(".").pop()?.toUpperCase()
                : ""}
          </small>
        </span>
      </button>
      <div className="em-asset-split">
        <button type="button" onClick={() => ctx.act(cardItem, "open")}>
          {t("assets.open")}
        </button>
        <button
          type="button"
          ref={menuButton}
          aria-label={t("assets.openWith")}
          aria-haspopup="menu"
          aria-expanded={!!menuButton.current && ctx.menuAnchor === menuButton.current}
          onClick={(e) => ctx.menu(e, cardItem, { card: true })}
        >
          <AssetIcon name="chevron" />
        </button>
      </div>
    </div>
  );
}
