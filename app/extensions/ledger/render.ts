import { deflateSync } from "node:zlib";

export function offlineHtml(text: string) {
  const plain = text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  return (
    '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src \'none\';base-uri \'none\';form-action \'none\'"><title>收支汇总</title><body><main>' +
    plain
      .split("\n")
      .map((line) => "<div>" + line + "</div>")
      .join("\n") +
    "</main></body></html>"
  );
}

// Basic print fallback. Pages contain compressed grayscale pixel planes so recipients need no fonts.
function pdf(pages: Buffer[], w: number, h: number) {
  const parts: Buffer[] = [];
  let offset = 0;
  function push(part: string | Buffer) {
    const bytes = Buffer.isBuffer(part) ? part : Buffer.from(part);
    parts.push(bytes);
    offset += bytes.length;
  }
  const offsets: number[] = [];
  function object(header: string, data?: Buffer) {
    offsets.push(offset);
    push(offsets.length + " 0 obj\n<< " + header);
    if (data) {
      push(" /Length " + data.length + " >>\nstream\n");
      push(data);
      push("\nendstream");
    } else push(" >>");
    push("\nendobj\n");
  }
  push("%PDF-1.4\n");
  object("/Type /Catalog /Pages 2 0 R");
  object("/Type /Pages /Count " + pages.length + " /Kids [" + pages.map((_, i) => 3 + i * 3 + " 0 R").join(" ") + "]");
  pages.forEach((bytes, i) => {
    const id = 3 + i * 3;
    object(
      "/Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im " +
        (id + 1) +
        " 0 R >> >> /Contents " +
        (id + 2) +
        " 0 R",
    );
    object(
      "/Type /XObject /Subtype /Image /Width " +
        w +
        " /Height " +
        h +
        " /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode",
      bytes,
    );
    object("", Buffer.from("q 595 0 0 842 0 0 cm /Im Do Q"));
  });
  const start = offset;
  push("xref\n0 " + (offsets.length + 1) + "\n0000000000 65535 f \n");
  for (const pos of offsets) push(String(pos).padStart(10, "0") + " 00000 n \n");
  push("trailer\n<< /Size " + (offsets.length + 1) + " /Root 1 0 R >>\nstartxref\n" + start + "\n%%EOF\n");
  return Buffer.concat(parts);
}
export async function render(text: string, format: "png" | "pdf") {
  const { createCanvas, GlobalFonts } = await import("@napi-rs/canvas");
  const family = GlobalFonts.families.find((f) =>
    /Noto Sans (CJK )?SC|Source Han Sans|Microsoft YaHei|WenQuanYi|Songti SC|PingFang SC|Arial Unicode MS|Droid Sans Fallback/i.test(
      f.family,
    ),
  );
  if (!family) throw Error("主机缺少中文字体，请安装 Noto Sans CJK SC 后重启，或导出 HTML、文字。");
  const font = '30px "' + family.family + '"',
    width = 1190,
    margin = 56,
    lineHeight = 46;
  const measure = createCanvas(1, 1).getContext("2d");
  measure.font = font;
  const lines: string[] = [];
  for (const line of text.split("\n")) {
    let current = "";
    for (const c of line) {
      if (current && measure.measureText(current + c).width > width - margin * 2) {
        lines.push(current);
        current = "";
      }
      current += c;
    }
    lines.push(current);
  }
  const height = format === "pdf" ? 1684 : margin * 2 + lineHeight * lines.length;
  if (height > 32767) throw Error("内容超出单张图片画布，请用多页 PDF 或 HTML。");
  const per = Math.floor((height - 2 * margin) / lineHeight),
    pages: Buffer[] = [];
  const canvas = createCanvas(width, height),
    ctx = canvas.getContext("2d");
  for (let start = 0; start < lines.length; start += per) {
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = "black";
    ctx.font = font;
    lines.slice(start, start + per).forEach((line, i) => ctx.fillText(line, margin, margin + 32 + i * lineHeight));
    if (format === "png") return canvas.toBuffer("image/png");
    const data = ctx.getImageData(0, 0, width, height).data,
      gray = Buffer.alloc(width * height);
    for (let i = 0; i < gray.length; i++) gray[i] = data[4 * i];
    pages.push(deflateSync(gray));
  }
  return pdf(pages, width, height);
}
