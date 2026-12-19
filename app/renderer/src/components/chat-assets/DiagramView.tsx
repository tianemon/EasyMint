import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { uiText as t } from "../../lib/i18n";
import { useViewerStore } from "../../stores/viewer-store";
import { ContextMenu, type ContextMenuData } from "../ContextMenu";
import { toast } from "../ui/Toast";
import { AssetIcon } from "./AssetIcon";
import { showAssetError } from "./asset-context";

export function DiagramImage({
  url,
  title,
  source,
  summary,
  svgText,
  onUseInChat,
}: {
  url: string;
  title: string;
  source: string;
  summary?: string;
  svgText?: string;
  onUseInChat?: () => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<ContextMenuData | null>(null);
  const close = useCallback(() => {
    setMenu(null);
    if (document.activeElement?.closest("[data-context-menu]"))
      trigger.current?.focus({ preventScroll: true });
  }, []);
  const svg = async () => {
    if (svgText !== undefined) return new Blob([svgText], { type: "image/svg+xml;charset=utf-8" });
    const response = await fetch(url);
    if (!response.ok) throw new Error(t("assets.unavailable"));
    return response.blob();
  };
  const expand = async () => {
    // The reader owns a standalone URL even if virtualization releases this message's lease.
    const data = await (await svg()).text();
    if (!trigger.current?.isConnected) return;
    useViewerStore
      .getState()
      .openImage("data:image/svg+xml;charset=utf-8," + encodeURIComponent(data), title, { diagram: true });
  };
  const download = async () => {
    const objectUrl = URL.createObjectURL(await svg());
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = title.replace(/\.(?:mmd|mermaid|svg)$/i, "") + ".svg";
    link.click();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 3000);
  };
  const toggleMenu = () => {
    if (menu) {
      close();
      return;
    }
    const anchor = trigger.current;
    if (!anchor) return;
    setMenu({
      x: 0,
      y: 0,
      anchor,
      items: [
        ...(onUseInChat ? [{ label: t("assets.useInChat"), onClick: onUseInChat }] : []),
        {
          label: t("assets.copyCode"),
          icon: <AssetIcon name="code" />,
          onClick: () => {
            if (!source.trim()) {
              showAssetError(t("assets.unavailable"));
              return;
            }
            void navigator.clipboard
              .writeText(source)
              .then(() => toast(t("common.copied")))
              .catch(showAssetError);
          },
        },
        {
          label: t("assets.downloadImage"),
          icon: <AssetIcon name="download" />,
          onClick: () => {
            void download().catch(showAssetError);
          },
        },
      ],
    });
  };
  return (
    <figure
      aria-label={title}
      className="em-diagram em-visual"
      data-menu-open={menu ? true : undefined}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <img src={url} alt={summary || title} draggable={false} />
      <div className="em-visual-actions">
        <button
          ref={trigger}
          type="button"
          className="em-overlay-button"
          data-em-tooltip={t("assets.diagramOptions")}
          aria-label={t("assets.diagramOptions")}
          aria-haspopup="menu"
          aria-expanded={!!menu}
          onClick={toggleMenu}
        >
          <AssetIcon name="more" />
        </button>
        <button
          type="button"
          className="em-overlay-button"
          data-em-tooltip={t("assets.expand")}
          aria-label={t("assets.expand")}
          onClick={() => void expand().catch(showAssetError)}
        >
          <AssetIcon name="expand" />
        </button>
      </div>
      {menu && createPortal(<ContextMenu menu={menu} onClose={close} keyboard borderless />, document.body)}
    </figure>
  );
}
export function DiagramSource({
  source,
  readOnly,
  title,
  onUseInChat,
  fallbackUrl,
}: {
  source: string;
  readOnly?: boolean;
  title?: string;
  onUseInChat?: () => void;
  fallbackUrl?: string;
}) {
  const [image, setImage] = useState<{ url: string; summary: string; svg: string } | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true,
      url = "";
    setImage(null);
    setError("");
    if (!window.electronAPI?.assets) {
      setError(t("assets.unavailable"));
      return;
    }
    window.electronAPI.assets
      .diagram(source)
      .then((result) => {
        if (!live) return;
        url = URL.createObjectURL(new Blob([result.svg], { type: "image/svg+xml" }));
        setImage({ url, summary: result.summary, svg: result.svg });
      })
      .catch((e) => {
        if (live) setError(String(e.message || e));
      });
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [source]);
  const name = title || t("assets.diagram");
  if (error && fallbackUrl)
    return readOnly ? (
      <img className="em-asset-image" data-diagram-preview src={fallbackUrl} alt={name} />
    ) : (
      <DiagramImage url={fallbackUrl} source={source} title={name} onUseInChat={onUseInChat} />
    );
  if (error)
    return (
      <details>
        <summary>{error}</summary>
        <pre>{source}</pre>
      </details>
    );
  if (!image) return <small>{t("assets.loading")}</small>;
  return readOnly ? (
    <img className="em-asset-image" data-diagram-preview src={image.url} alt={image.summary || name} />
  ) : (
    <DiagramImage
      url={image.url}
      svgText={image.svg}
      source={source}
      summary={image.summary}
      title={name}
      onUseInChat={onUseInChat}
    />
  );
}
