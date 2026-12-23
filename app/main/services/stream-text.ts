import type {FileHandle} from "node:fs/promises";
import {pageToolText} from "./tool-text-page";

export interface TextRange {offset?:number;maxChars?:number;lines?:number;query?:string}
// A UTF-16 unit can occupy six JSON bytes; reserve space for the device envelope.
// The offset refers to the selected text (after filtering), not raw UTF-8 bytes.
const frameChars=4*1024*1024;
export async function streamText(file:FileHandle,range:TextRange,signal?:AbortSignal,ignoreBOM=false){
  const offset=range.offset??0,needle=range.query?.toLowerCase();
  const count=Math.min(range.maxChars??(needle||range.lines!==undefined?16*1024:frameChars),frameChars);
  const end=offset+count;
  const decoder=new TextDecoder("utf-8",{fatal:true,ignoreBOM});
  const buf=Buffer.alloc(32*1024);
  let pos=0,total=0,text="",pending="",matches=0,lines=0,done=false;
  function append(value:string){
    if(total+value.length>offset && total<=end+1){
      const start=Math.max(0,offset-total);
      if(start && /[\uDC00-\uDFFF]/.test(value[start]??""))throw new Error("无效的正文字符偏移。");
      text+=value.slice(start,end+2-total);
    }
    total+=value.length;
  }
  function line(value:string,separator:string){
    if(!needle||value.toLowerCase().includes(needle)){
      if(needle&&matches++)append("\n");
      append(value);
      if(++lines===range.lines){done=!!separator;return;}
      if(!needle)append(separator);
    }
  }
  for(;;){
    signal?.throwIfAborted();
    const {bytesRead}=await file.read(buf,0,buf.length,pos);
    pos+=bytesRead;
    const chunk=buf.subarray(0,bytesRead);
    if(chunk.includes(0))throw new Error("不支持二进制文件，请直接发送原文件。");
    const value=decoder.decode(chunk,{stream:!!bytesRead});
    if(!needle && range.lines===undefined)append(value);
    else{
      const scanFrom=Math.max(0,pending.length-1);
      pending+=value;
      if(needle&&pending.length>frameChars+buf.length)throw new Error("检索遇到超长单行，未返回完整结果。请去掉 query，按 offset 和 maxChars 分段读取原文。");
      const separators=/\r\n|\n|\r/g;
      separators.lastIndex=scanFrom;
      let start=0;
      for(let match; (match=separators.exec(pending));){
        if(bytesRead&&match[0]==="\r"&&separators.lastIndex===pending.length)break;
        line(pending.slice(start,match.index),match[0]);start=separators.lastIndex;
        if(done||total>end+1)break;
      }
      pending=pending.slice(start);
      if(!bytesRead&&!done)line(pending,"");
      // A single long line must not defeat a prefix request.
      if(!needle&&!done&&bytesRead&&pending.length){const n=pending.endsWith("\r")?pending.length-1:pending.length;append(pending.slice(0,n));pending=pending.slice(n);}
    }
    if(!bytesRead||done||total>end+1)break;
  }
  if(offset>total)throw new Error("读取起点超出正文范围。");
  const part=pageToolText(text,0,count);
  const next=offset+part.text.length;
  const more=next<total||(done&&(pending.length>0||pos<(await file.stat()).size));
  return {text:part.text,offset,truncated:more,nextOffset:more?next:undefined,...(!more?{total}:{}),
    ...(next<total && (range.maxChars===undefined || range.maxChars>count)
      ?{notice:"本次仅返回部分内容，原文未删除，按 nextOffset 设置 offset 可继续读取。"}:{})};
}
