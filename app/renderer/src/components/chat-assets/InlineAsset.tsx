import { createContext, useContext, useEffect, useRef, useState } from "react";
import { pageCallId, type PageReference, type PagePlacement } from "@shared/reply-parts";
import { assetRef, type AssetVersion } from "@shared/chat-assets";
import { uiText as t, useUiLocale } from "../../lib/i18n";
import { useAssets, type Selection } from "./asset-context";
import { DiagramImage, DiagramSource } from "./DiagramView";
import { InlinePage } from "./InlinePage";
import { AssetCard } from "./AssetWorkspace";
import { useAssetPreview } from "./AssetReader";

export const AssetChatVisible = createContext(true);
export const ReplyTimeline = createContext<{ versions: AssetVersion[]; pending: boolean }>({
  versions: [],
  pending: false,
});
export function ReplyPage({ reference, at }: { reference: PageReference; at?: PagePlacement }) {
  const { versions, pending } = useContext(ReplyTimeline);
  const stamp =
    at &&
    versions.find(
      (v) => v.sessionId === at.sessionId && v.entryId === at.entryId && v.callId === pageCallId(at.slot),
    );
  if (stamp)
    return <InlineAsset content={stamp.assetId + "/" + stamp.version + "\n" + stamp.title} at={at} />;
  if (at && !pending)
    return (
      <>
        <small role="status" className="text-text-muted">
          {t("assets.snapshotUnavailable")}
        </small>
        <AssetCard item={{ target: { path: reference.path }, name: reference.title || reference.path }} />
      </>
    );
  return (
    <small role="status" className="text-text-muted">
      {reference.title || reference.path} · {t("assets.loading")}
    </small>
  );
}
export function InlineAsset({
  content,
  diagram = false,
  at,
}: {
  content: string;
  diagram?: boolean;
  at?: PagePlacement;
}) {
  useUiLocale();
  const [id, ...description] = content.trim().split("\n");
  const target = assetRef(id ?? "");
  const workspace = useAssets();
  const activeTab = useContext(AssetChatVisible);
  const slot = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const height = useRef(0);
  useEffect(() => {
    const el = slot.current;
    if (!el || !near || !activeTab) return;
    const observer = new ResizeObserver(() => {
      height.current = Math.max(0, el.offsetHeight);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [near, activeTab]);
  useEffect(() => {
    if (!slot.current || !activeTab) return;
    if (typeof IntersectionObserver === "undefined") {
      setNear(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => setNear(!!entry?.isIntersecting), {
      rootMargin: "0px",
    });
    observer.observe(slot.current);
    return () => observer.disconnect();
  }, [activeTab]);
  const title = description[0] || t("assets.preview");
  return (
    <div
      ref={slot}
      className="em-asset-inline"
      style={!near && height.current ? { minHeight: height.current } : undefined}
    >
      {diagram && near && activeTab ? (
        <DiagramSource source={content} />
      ) : workspace && target && activeTab && near ? (
        <InlinePreview key={id} root={workspace.root} item={{ target, name: title, at }} />
      ) : (
        <span>{diagram ? t("assets.diagram") : title}</span>
      )}
    </div>
  );
}
function InlinePreview({ root, item }: { root: string; item: Selection }) {
  const ctx = useAssets();
  const { preview, error } = useAssetPreview(root, item, false);
  if (error)
    return (
      <p role="alert">
        {item.name} · {error}
      </p>
    );
  if (!preview) return <span>{item.name}</span>;
  const selected = {
    ...item,
    name: preview.stamp?.title || preview.name,
    stamp: preview.stamp,
  };
  if (preview.stamp?.display !== "inline" && !preview.stamp?.inlineOnly)
    return <AssetCard item={selected} />;
  if (preview.kind === "page" && preview.standalone !== false)
    return <InlinePage preview={preview} item={selected} />;
  if (preview.kind === "diagram")
    return preview.diagramSource ? (
      <DiagramSource
        source={preview.diagramSource}
        fallbackUrl={preview.url}
        title={selected.name}
        onUseInChat={() => ctx?.select(selected, { focusComposer: true })}
      />
    ) : (
      <DiagramImage
        url={preview.url}
        title={selected.name}
        source={preview.diagramSource ?? ""}
        onUseInChat={() => ctx?.select(selected, { focusComposer: true })}
      />
    );
  return <AssetCard item={selected} />;
}
