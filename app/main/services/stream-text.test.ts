import {mkdtemp,open,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it,vi} from "vitest";
import {streamText} from "./stream-text";
import {readMemoryExcerpts} from "./memory/markdown";
async function sample(data:Buffer|string,run:(path:string)=>Promise<void>){
 const root=await mkdtemp(join(tmpdir(),"em-range-"));
 try{const file=join(root,"test.txt");await writeFile(file,data);await run(file);}
 finally{await rm(root,{recursive:true,force:true});}
}
it("reads only one block for a short range and never decodes an invalid distant tail",async()=>{
 await sample(Buffer.concat([Buffer.from("hello\n"),Buffer.alloc(8*1024*1024,97),Buffer.from([255])]),async path=>{
   const file=await open(path);
   try{
     const spy=vi.spyOn(file,"read");
     expect(await streamText(file,{maxChars:5})).toMatchObject({text:"hello",nextOffset:5,truncated:true});
     expect(spy).toHaveBeenCalledOnce();
     expect((await streamText(file,{lines:1})).text).toBe("hello");
     expect(spy).toHaveBeenCalledTimes(2);
     const part=await streamText(file,{});
     expect(part.truncated).toBe(true);
     expect(part.nextOffset).toBe(part.text.length);
     expect(part.notice).toContain("nextOffset");
     await expect(streamText(file,{offset:8*1024*1024})).rejects.toThrow(/utf-8/i);
   }finally{await file.close();}
 });
});
it("retains exact long lines, CRLF and Unicode across read boundaries",async()=>{
 const data="x".repeat(32767)+"\r\n"+"🙂".repeat(10000)+"尾";
 await sample(data,async path=>{
  const file=await open(path);
  try{
    const first=await streamText(file,{maxChars:32770});
    expect(first.text+(await streamText(file,{offset:first.nextOffset})).text).toBe(data);
    expect((await streamText(file,{lines:1,maxChars:40000})).text).toBe("x".repeat(32767));
    expect((await streamText(file,{query:"尾",maxChars:30000})).text).toBe(data.split("\r\n")[1]);
  }finally{await file.close();}
 });
});
it("indexes oversized automatic references but preserves explicit full reads",async()=>{
 const body="## 常驻约定\n- 说中文\n\n## 详情\n"+"资料".repeat(100000)+"末尾";
 await sample(body,async file=>{
   const sources=[{title:"全局",file}];
   const initial=readMemoryExcerpts(sources,Infinity,"",true);
   expect(initial).toContain("说中文");expect(initial).toContain("未载入全文");expect(initial).toContain("详情");
   expect(initial).not.toContain("末尾");
   expect(readMemoryExcerpts(sources,Infinity,"")).toContain(body);
 });
});
