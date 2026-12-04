import { useState, type ReactNode, type Ref } from "react";
import { uiText } from "../lib/i18n";
import { DocIcon } from "./ChatBubbleActions";

export interface SentChatImage {
  name?: string;
  src?: string | null;
}

function FileCard({ name }: { name: string }) {
  return <span className="chat-sent-file"><DocIcon name={name} /><span>{name}</span></span>;
}

function Thumbnail({ image }: { image: SentChatImage }) {
  if (image.src) return <img className="chat-sent-photo" src={image.src} alt="" draggable={false} />;
  if (image.src === null && image.name) return <FileCard name={image.name} />;
  return <span className="chat-sent-photo-placeholder" aria-hidden="true" />;
}

export function SentChatAttachments({ images, fileNames, onPreview, anchor, reservedHeight, children }: {
  images: readonly SentChatImage[];
  fileNames: readonly string[];
  onPreview?: (src: string) => void;
  anchor?: Ref<HTMLDivElement>;
  reservedHeight?: number;
  children?: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const count = images.length + fileNames.length;
  if (!count) return null;

  return (
    <div ref={anchor} className="chat-sent-attachments" style={reservedHeight ? { minBlockSize: reservedHeight } : undefined}>
      {children}
      {count > 1 && !expanded ? (
        <button type="button" className="chat-attachment-stack" aria-expanded={false}
          aria-label={uiText("ui.MintBot.expandAttachments", { count })} onClick={() => setExpanded(true)}>
          {images[0] ? <Thumbnail image={images[0]} /> : <FileCard name={fileNames[0]!} />}
          <span className="chat-attachment-count" aria-hidden="true">{count}</span>
        </button>
      ) : (
        <>
          <div className="chat-attachment-items">
            {images.map((image, index) => {
              const { src } = image;
              return src && onPreview ? (
                <button key={index} type="button" className="chat-sent-image" aria-label={uiText("ui.ImageViewer.imagePreview")}
                  onClick={() => onPreview(src)}><Thumbnail image={image} /></button>
              ) : <Thumbnail key={index} image={image} />;
            })}
            {fileNames.map((name, index) => <FileCard key={index} name={name} />)}
          </div>
          {count > 1 && <button type="button" className="settings-action" aria-expanded={true}
            onClick={() => setExpanded(false)}>{uiText("ui.MintBot.collapseAttachments")}</button>}
        </>
      )}
    </div>
  );
}
