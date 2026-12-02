import { clipboard, type Rectangle, type WebContents } from "electron";
import { ownsHtmlLease } from "./chat-asset-stream";

interface FrameBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  viewportWidth: number;
  viewportHeight: number;
}

export function captureBounds(rect: FrameBounds | null, zoom: number): Rectangle {
  if (
    !rect ||
    ![rect.x, rect.y, rect.width, rect.height, rect.viewportWidth, rect.viewportHeight, zoom].every(
      Number.isFinite,
    ) ||
    zoom <= 0 ||
    rect.x < -0.5 ||
    rect.y < -0.5 ||
    rect.width < 1 ||
    rect.height < 1 ||
    rect.x + rect.width > rect.viewportWidth + 0.5 ||
    rect.y + rect.height > rect.viewportHeight + 0.5
  ) {
    throw new Error("Preview is not fully visible");
  }
  const x = Math.max(0, Math.ceil(rect.x * zoom)),
    y = Math.max(0, Math.ceil(rect.y * zoom));
  const width = Math.floor((rect.x + rect.width) * zoom) - x,
    height = Math.floor((rect.y + rect.height) * zoom) - y;
  if (width < 1 || height < 1 || width * height > 16_000_000) throw new Error("Invalid preview size");
  return { x, y, width, height };
}

/** Capture the current compositor pixels of one authorized inline HTML page.
 * Callers cannot supply screen coordinates, read the bitmap back or capture other apps. */
export async function copyInlinePreview(contents: WebContents, url: string): Promise<void> {
  const live = () =>
    !contents.isDestroyed() &&
    ownsHtmlLease(contents.id, url) &&
    contents.mainFrame.framesInSubtree.some((frame) => !frame.detached && frame.url === url + "?inline");
  if (!live()) throw new Error("Inline preview unavailable");
  const expected = JSON.stringify(url + "?inline");
  const measure =
    "(()=>{const frame=[...document.querySelectorAll('.em-html-surface:popover-open > iframe.em-html-live')].find(el=>el.src===" +
    expected +
    ");" +
    "if(!frame)return null;const r=frame.getBoundingClientRect();if(r.width<2||r.height<2)return null;for(const x of [r.left+1,r.right-1])for(const y of [r.top+1,r.bottom-1])if(document.elementFromPoint(x,y)!==frame)return null;return {x:r.left,y:r.top,width:r.width,height:r.height,viewportWidth:innerWidth,viewportHeight:innerHeight};})()";
  const rect = captureBounds(await contents.executeJavaScript(measure), contents.getZoomFactor());
  const image = await contents.capturePage(rect, { stayHidden: true, stayAwake: false });
  if (!live() || image.isEmpty()) throw new Error("Preview capture unavailable");
  const after = captureBounds(await contents.executeJavaScript(measure), contents.getZoomFactor());
  if (
    after.x !== rect.x ||
    after.y !== rect.y ||
    after.width !== rect.width ||
    after.height !== rect.height ||
    !live()
  )
    throw new Error("Preview changed while copying");
  clipboard.writeImage(image);
}
