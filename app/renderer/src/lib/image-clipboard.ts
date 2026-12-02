import { uiText as t } from "./i18n";

export async function copyImage(image: HTMLImageElement) {
  await image.decode();
  const canvas = document.createElement("canvas");
  const scale = Math.min(2, 4096 / Math.max(image.naturalWidth, image.naturalHeight));
  canvas.width = Math.max(1, Math.ceil(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.ceil(image.naturalHeight * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error(t("assets.unavailable"));
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const png = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error(t("assets.unavailable")))), "image/png"),
  );
  await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
}
