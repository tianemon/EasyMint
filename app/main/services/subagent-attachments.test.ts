import { expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { Workbook } from "exceljs";
vi.mock("electron",()=>({app:{isPackaged:false,getPath:()=>os.tmpdir()}}));

it("extracts selected office content into the request without accepting caller paths or exposing document bodies in history", async()=>{
  const root=mkdtempSync(path.join(os.tmpdir(),"em-child-upload-"));
  vi.stubEnv("EASYMINT_HOME",root);
  try {
    const {subagentPrompt}=await import("./subagent-attachments");
    const {attachmentHistory}=await import("./mintbot-attachments");
    const wb=new Workbook();wb.addWorksheet("Sheet 1").addRow(["invoice-42",27]);
    const data=new Uint8Array(await wb.xlsx.writeBuffer());
    const signal=new AbortController().signal;
    const {text}=await subagentPrompt("核对",[{name:"账单.xlsx",data}],signal);
    expect(text).toContain("invoice-42");
    expect(attachmentHistory(text+"\n\n[Image: original 2000x1000, displayed at 1000x500.]",0)).toMatchObject({text:"核对",attachedFileNames:["账单.xlsx"]});
    for(const name of ["../out.txt","a.zip","a.mp4",".env"]) await expect(subagentPrompt("",[{name,data}],signal)).rejects.toThrow();
    await expect(subagentPrompt("",[{name:"a.txt",data}],AbortSignal.abort())).rejects.toThrow();
  } finally {vi.unstubAllEnvs();rmSync(root,{recursive:true,force:true});}
});
