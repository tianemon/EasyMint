import { useState } from 'react';
import type { DisplayAttachment } from '../../core/messages';
import { AttachmentKindIcon } from './icons';
import { ChatDialog } from './ChatDialog';

const rasterMime = /^image\/(?:avif|bmp|gif|jpe?g|png|webp)$/i;

function saveAttachment(name: string, data: string, mime: string): void {
  const binary = atob(data);
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  const href = URL.createObjectURL(new Blob([bytes], { type: mime }));
  const link = document.createElement('a');
  link.href = href;
  link.download = name;
  document.body.append(link);
  try { link.click(); }
  finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
  }
}

export function ChatAttachment({ item }: { item: DisplayAttachment }): React.ReactElement {
  const [preview, setPreview] = useState(false);
  const [brokenSource, setBrokenSource] = useState<string>();
  const [downloadFailed, setDownloadFailed] = useState(false);
  const name = item.name.split(/[/\\]/u).pop() || '附件';
  const mime = item.mimeType ?? 'image/jpeg';
  const imageSource = item.kind === 'image' && item.data && rasterMime.test(mime)
    ? `data:${mime};base64,${item.data}` : undefined;
  const src = imageSource === brokenSource ? undefined : imageSource;
  // A filename may come from a stripped snapshot with no content. This card
  // never fetches an inferred path or exposes hosting-machine paths.
  const downloadable = !!item.data;
  const download = (): void => {
    if (!downloadable || !item.data) return;
    try {
      saveAttachment(name, item.data, src ? mime : 'application/octet-stream');
      setDownloadFailed(false);
    } catch {
      setDownloadFailed(true);
    }
  };
  const label = <><AttachmentKindIcon kind={item.kind} /><span>{name}</span></>;
  return <div className="chat-attachment">
    {src
      ? <button type="button" className="chat-attachment-preview" aria-label={'查看图片 ' + name}
        onClick={() => { setDownloadFailed(false); setPreview(true); }}>
        <img className="user-attachment-image" src={src} alt={name} onError={() => setBrokenSource(src)} loading="lazy" />
      </button>
      : downloadable
        ? <button type="button" className="user-attachment-doc" onClick={download} aria-label={'下载附件 ' + name}>
          {label}{item.kind === 'image' && <small>图片不可预览</small>}
        </button>
        : <div className="user-attachment-doc" title={name}>{label}<small>仅附件记录</small></div>}
    {preview && src && <ChatDialog title={name} onClose={() => setPreview(false)}>
      <img className="chat-attachment-full" src={src} alt={name} />
      <button type="button" className="chat-attachment-save" onClick={download}>下载图片</button>
      {downloadFailed && <span className="chat-detail-hint" role="status">附件无法下载</span>}
    </ChatDialog>}
    {downloadFailed && !preview && <span className="chat-detail-hint" role="status">附件无法下载</span>}
  </div>;
}
