import { mkdtempSync,mkdirSync,writeFileSync,rmSync,symlinkSync,linkSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect,it,vi } from "vitest";
import { bindProjectDirectory } from "./project-directory";
import { openMiBoFile } from "./mibo-file-source";
vi.mock("electron",()=>({app:{isPackaged:false,getPath:()=>path.join(os.tmpdir(),"mibo-private-home")}}));

it("allows a bounded project result, denies traversal, symlinks, hardlinks and directories",async()=>{
 const dir=mkdtempSync(path.join(os.tmpdir(),"mibo-source-"));
 try {
  const root=bindProjectDirectory(dir);writeFileSync(path.join(dir,"result.pdf"),"synthetic");
  const source=await openMiBoFile(root,"result.pdf");expect(source.size).toBe(9);await source.handle.close();
  await expect(openMiBoFile(root,"../outside.pdf")).rejects.toThrow();
  await expect(openMiBoFile(root,dir)).rejects.toThrow();
  mkdirSync(path.join(dir,"folder"));
  await expect(openMiBoFile(root,"folder")).rejects.toThrow();
  symlinkSync(path.join(dir,"result.pdf"),path.join(dir,"alias.pdf"));
  await expect(openMiBoFile(root,"alias.pdf")).rejects.toThrow();
  linkSync(path.join(dir,"result.pdf"),path.join(dir,"hard.pdf"));
  await expect(openMiBoFile(root,"hard.pdf")).rejects.toThrow();
 }finally{rmSync(dir,{recursive:true,force:true});}
});
