/** Independent Markdown notes, retaining continuation lines and section titles.
 * A list of ten adjacent bullets must not turn into one ten-topic context. */
export function parseMemoryMarkdown(markdown:string){
  const result:{title:string;text:string;section?:string}[]=[];
  const headings:{title:string;offset:number}[]=[];
  let title="",section="",lines:string[]=[],fence="";
  const flush=()=>{
    const text=lines.join("\n").trim();
    if(text)result.push({title,text,...(section&&section!==title?{section}:{})});
    lines=[];
  };
  for(const match of markdown.matchAll(/([^\r\n]*)(?:\r\n?|\n|$)/gu)){
    const line=match[1]!;
    const marker=line.trimStart().match(/^(`{3,}|~{3,})/u)?.[1];
    if(fence){
      lines.push(line);
      if(marker?.startsWith(fence))fence="";
      continue;
    }
    if(marker){fence=marker;lines.push(line);continue;}
    const heading=line.match(/^(#{1,6})\s+(.+)$/u);
    if(heading){
      flush();
      title=heading[2]!.trim();
      if(title.toUpperCase()==="MEMORY")title="";
      if(heading[1]!.length<=2)section=title;
      headings.push({title,offset:match.index});
      continue;
    }
    if(!line.trim()){flush();continue;}
    if(/^(?:[-+*]|\d+[.)])\s/u.test(line))flush();
    lines.push(line);
  }
  flush();
  return {passages:result,headings};
}

export function memoryPassages(markdown:string){
  return parseMemoryMarkdown(markdown).passages;
}
