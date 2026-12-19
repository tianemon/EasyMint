import { describe, expect, it } from "vitest";
import { chatDocumentAccept, chatImageAccept, chatUploadKind } from "./chat-upload-types";
import { attachmentFormat } from "./mintbot-attachments";

describe("chat attachment type gates", () => {
  it("keeps Mint's picker list and paste/drop extension checks in sync", () => {
    for (const ext of chatImageAccept.split(",")) expect(chatUploadKind("Screenshot" + ext.toUpperCase())).toBe("image");
    for (const ext of chatDocumentAccept.split(",")) expect(chatUploadKind("Notes" + ext.toUpperCase())).toBe("doc");
    for (const name of ["archive.zip", "setup.exe", "Movie.mp4", "audio.mp3", "Disk.dmg", "notes.pdf.zip", "pdf"]) {
      expect(chatUploadKind(name)).toBeUndefined();
    }
  });

  it("uses the same restricted formats for MiBo picker and file paste", () => {
    for (const name of ["pack.zip", "clip.mp4", "setup.exe", "notes.txt.zip"]) {
      expect(() => attachmentFormat(name, "", "file")).toThrow("支持的文档");
      expect(() => attachmentFormat(name, "application/octet-stream")).toThrow("支持的图片或文档");
      expect(() => attachmentFormat(name, "image/png")).toThrow("支持的图片");
    }
    expect(attachmentFormat("report.md", "", "file").mime).toBeUndefined();
    expect(attachmentFormat("Sheet.XLSX", "", "file").workbook).toBe(true);
    expect(attachmentFormat("截图", "image/png").mime).toBe("image/png");
    expect(() => attachmentFormat("screen.png", "", "file")).toThrow("支持的文档");
    expect(() => attachmentFormat("report.md", "", "image")).toThrow("支持的图片");
  });
});
