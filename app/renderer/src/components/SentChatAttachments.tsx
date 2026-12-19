import { useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { uiText } from "../lib/i18n";
import { PastedTextAttachment } from "./PastedTextAttachment";
import { DocIcon } from "./ChatBubbleActions";

export interface SentChatImage {
  name?: string;
  src?: string | null;
}

function FileCard({ name }: { name: string }) {
  return <span className="chat-sent-file"><DocIcon name={name} /><span>{name}</span></span>;
}

const visibleImageLimit = 3;

function Thumbnail({ image }: { image: SentChatImage }) {
  if (image.src) return <img className="chat-sent-photo" src={image.src} alt="" draggable={false} />;
  if (image.src === null && image.name) return <span className="chat-sent-photo-unavailable" data-em-tooltip={image.name}><DocIcon name={image.name}/><span>{image.name}</span></span>;
  return <span className="chat-sent-photo-placeholder" aria-hidden="true" />;
}

export function SentChatAttachments({ images, fileNames, filePaths, onPreview, anchor, reservedHeight, children }: {
  images: readonly SentChatImage[];
  fileNames: readonly string[];
  filePaths?: readonly string[];
  onPreview?: (src: string) => void;
  anchor?: Ref<HTMLDivElement>;
  reservedHeight?: number;
  children?: ReactNode;
}) {
  const [expandedFiles, setExpandedFiles] = useState(false);
  const [expandedImages, setExpandedImages] = useState(false);
  const expandButton = useRef<HTMLButtonElement>(null);
  const collapseButton = useRef<HTMLButtonElement>(null);
  const imageFocusPending = useRef(false);
  useLayoutEffect(() => {
    if (!imageFocusPending.current) return;
    imageFocusPending.current = false;
    (expandedImages ? collapseButton : expandButton).current?.focus();
  }, [expandedImages]);
  if (!images.length && !fileNames.length) return null;
  const manyImages = images.length > visibleImageLimit;
  const displayed = manyImages && !expandedImages ? images.slice(0, visibleImageLimit) : images;
  const toggleImages = () => {
    imageFocusPending.current = true;
    setExpandedImages(value => !value);
  };

  return (
    <div ref={anchor} className="chat-sent-attachments" style={reservedHeight ? { minBlockSize: reservedHeight } : undefined}>
      {children}
      {images.length > 0 && (
        <div className="chat-photo-grid">
          {displayed.map((image, index) => {
            if (manyImages && !expandedImages && index === visibleImageLimit - 1) {
              return <button key={index} ref={expandButton} type="button" className="chat-photo-tile chat-photo-stack" aria-expanded={false}
                aria-label={uiText("ui.MintBot.expandImages", { count: images.length })} onClick={toggleImages}>
                <Thumbnail image={image} />
                <span className="chat-photo-more-count" aria-hidden="true">+{images.length - visibleImageLimit}</span>
              </button>;
            }
            const src = image.src;
            return src && onPreview ? (
              <button key={index} type="button" className="chat-photo-tile chat-sent-image" aria-label={uiText("ui.ImageViewer.imagePreview")}
                onClick={() => onPreview(src)}><Thumbnail image={image} /></button>
            ) : <div key={index} className="chat-photo-tile"><Thumbnail image={image} /></div>;
          })}
        </div>
      )}
      {manyImages && expandedImages && <button ref={collapseButton} type="button" className="settings-action" aria-expanded={true}
        onClick={toggleImages}>{uiText("ui.MintBot.collapseImages")}</button>}
      {fileNames.length > 1 && !expandedFiles ? (
        <button type="button" className="chat-attachment-stack" aria-expanded={false}
          aria-label={uiText("ui.MintBot.expandAttachments", { count: fileNames.length })} onClick={() => setExpandedFiles(true)}>
          <FileCard name={fileNames[0]!} />
          <span className="chat-attachment-count" aria-hidden="true">{fileNames.length}</span>
        </button>
      ) : fileNames.length > 0 && (
        <>
          <div className="chat-attachment-items">
            {fileNames.map((name, index) => <PastedTextAttachment key={filePaths?.[index] || index} path={filePaths?.[index]} name={name}><FileCard name={name} /></PastedTextAttachment>)}
          </div>
          {fileNames.length > 1 && <button type="button" className="settings-action" aria-expanded={true}
            onClick={() => setExpandedFiles(false)}>{uiText("ui.MintBot.collapseAttachments")}</button>}
        </>
      )}
    </div>
  );
}
