import type { AgentSession } from "../pi-sdk";
import { Marked, type Token, type Tokens } from "marked";
import { mathTokens } from "../../../shared/chat-math-tokens";

const markdown = new Marked({gfm:true},mathTokens());
const nativeTypes = new Set(["heading","strong","em","del","code","codespan","blockquote","list","table","hr","image"]);
const maxInputLength = 16_000;

function format(text:string) {
  if(text.length>maxInputLength||!/[\x60*_~#>\[\]|\-+]/.test(text)&&!/^\s*\d+[.)]\s/m.test(text)) return;
  try {
    const tokens=markdown.lexer(text);
    let native=false,unsafeNative=false;
    markdown.walkTokens(tokens,token=>{
      if(token.type==="html"||token.type==="image"||token.type==="link"&&!printableHref((token as Tokens.Link).href))unsafeNative=true;
      // Bare and autolinked URLs already read cleanly as plaintext.
      if(nativeTypes.has(token.type)||token.type==="link"&&(token as Tokens.Link).raw.startsWith("[")) native=true;
    });
    return {tokens,native,unsafeNative};
  } catch { return; }
}

export function hasNativeMarkdown(text:string):boolean {
  const parsed=format(text);
  return parsed?.native===true&&!parsed.unsafeNative;
}

function printableHref(href:string):string|undefined {
  if(/[\s\p{Cc}\p{Cf}]/u.test(href)||href.length>2048) return;
  try {
    const url=new URL(href);
    if((url.protocol==="http:"||url.protocol==="https:")&&!url.username&&!url.password) return href;
  } catch { /* Relative/file/app-command destinations are not platform links. */ }
}

// A GFM lexer may pad short rows or silently discard extra cells. Only
// simplify a table whose source confirms the same complete rectangular data.
function tableWidth(line:string):number {
  let cells=1, slash=false, starts=false, ends=false;
  const value=line.trim();
  for(let i=0;i<value.length;i++){
    const ch=value[i];
    if(ch==="|"&&!slash){cells++;if(i===0)starts=true;if(i===value.length-1)ends=true;}
    slash=ch==="\\"&&!slash;
  }
  return cells-Number(starts)-Number(ends);
}

export function channelPlainText(text:string):string {
  const parsed=format(text);
  if(!parsed?.native)return text;
  const walk=(tokens:readonly Token[], depth=0):string=>tokens.map(token=>item(token,depth)).join("");
  const children=(token:Token,depth:number)=>walk((token as Tokens.Paragraph).tokens,depth+1);
  function item(token:Token,depth:number):string {
    if(depth>32)return token.raw;
    switch(token.type){
      case "displayMath":return token.raw.trimEnd()+"\n\n";
      case "inlineMath":return token.raw;
      case "paragraph":case "heading":return children(token,depth)+"\n\n";
      case "strong":case "em":case "del":return children(token,depth);
      // Do not interpret, unescape or strip formatting from literal code.
      case "code":return token.raw.trimEnd()+"\n\n";
      case "codespan":return token.raw;
      case "blockquote":return children(token,depth).trimEnd().split("\n").map(line=>line?"> "+line:">").join("\n")+"\n\n";
      case "table":{
        const table=token as Tokens.Table;
        const source=table.raw.trimEnd().split(/\r?\n/);
        const width=table.header.length;
        const preserve=()=>table.raw.trimEnd()+"\n\n";
        if(width<2||width>5||table.rows.length<1||table.rows.length>12||
          source.length!==table.rows.length+2||source.some(line=>tableWidth(line)!==width))return preserve();
        const labels=table.header.map(cell=>walk(cell.tokens,depth+1).trim());
        if(new Set(labels).size!==width||labels.some(label=>!label||label.length>24||/[\r\n]/.test(label)))return preserve();
        const rows=table.rows.map(row=>row.map(cell=>walk(cell.tokens,depth+1).trim()));
        if(rows.some(row=>row.length!==width||row.some(value=>!value||value.length>72||/[\r\n]/.test(value))))return preserve();
        return rows.map(row=>row.map((value,index)=>labels[index]+"："+value).join("；")).join("\n")+"\n\n";
      }
      case "list":{
        const list=token as Tokens.List;
        return list.items.map((line,index)=>{
          const prefix=list.ordered?(Number(list.start)+index)+". ":"- ";
          // Marked normalizes task items; do not duplicate a checkbox already inside the first item.
          const value=walk(line.tokens,depth+1).trimEnd();
          const checkbox=line.task&&!/^\[[ xX]\]\s/.test(value)?(line.checked?"[x] ":"[ ] "):"";
          return prefix+checkbox+value.replace(/\n/g,"\n  ");
        }).join("\n")+"\n\n";
      }
      case "link":{
        const {href,raw,text:label,tokens}=token as Tokens.Link;
        if(!raw.startsWith("["))return raw;
        const title=walk(tokens,depth+1)||label;
        const target=printableHref(href);
        return target?(title&&title!==target?title+" ("+target+")":target):title;
      }
      case "image":return (token as Tokens.Image).text;
      case "text":{
        const value=token as Tokens.Text;
        return value.tokens?walk(value.tokens,depth+1):value.text;
      }
      case "escape":return (token as Tokens.Escape).text;
      case "space":return "";
      case "br":return "\n";
      default:return token.raw;
    }
  }
  // A syntactically empty marker shouldn't replace a reply with nothing.
  try{return walk(parsed.tokens).trim()||text;}catch{return text;}
}

/** Read only public assistant text from the just-accepted channel turn.
 * Transport failure or an incomplete provider stop must not erase paid text. */
export function channelModelOutput(session:AgentSession, previous:string|null, interrupted=false):string|undefined {
  const branch=session.sessionManager.getBranch();
  const start=previous===null?-1:branch.findIndex(entry=>entry.id===previous);
  if(previous!==null&&start<0)return;
  const pieces:string[]=[];
  let last:string|undefined;
  for(const entry of branch.slice(start+1)){
    if(entry.type!=="message"||entry.message.role!=="assistant")continue;
    const message=entry.message;
    last=message.stopReason;
    const text=message.content.flatMap(block=>block.type==="text"?[block.text]:[]).join("");
    if(text.trim())pieces.push(text);
  }
  if(!pieces.length)return;
  const status=last==="length"?"[回复达到模型输出上限，未完]":
    interrupted||last!=="stop"?"[回复生成中断，以下仅保留已生成内容]":undefined;
  return status&&last!=="length"?status+"\n\n"+pieces.join("\n\n"):
    pieces.join("\n\n")+(status?"\n\n"+status:"");
}
