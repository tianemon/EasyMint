import { Marked } from "marked";
import { mathTokens, type MathValue } from "../../../shared/chat-math-tokens";

export type ChannelFormulaReply =
  | {type:"text";text:string}
  | {type:"formula";raw:string;png:Buffer};

type FormulaSpan={ start:number;end:number;tex:string };
const markdown=new Marked({gfm:true},mathTokens());
const maxFormula=640;
let rendering=false;

function blockSpans(text:string):FormulaSpan[] {
  if(!/(?:\$\$|\\\[)/u.test(text))return [];
  // Marked normalizes CRLF/CR. Map back only the finite ranges we remove, so
  // failed formulas are byte-for-byte the input and all surrounding text stays.
  const originalOffset:number[]=[];
  let normalized="";
  for(let index=0;index<text.length;index++){
    originalOffset.push(index);
    if(text[index]==="\r"){
      normalized+="\n";
      if(text[index+1]==="\n")index++;
    }else normalized+=text[index];
  }
  originalOffset.push(text.length);
  let cursor=0;
  const spans:FormulaSpan[]=[];
  for(const token of markdown.lexer(normalized)){
    if(!token.raw)continue;
    const start=normalized.indexOf(token.raw,cursor);
    if(start<0)return []; // An unexpected lexer rewrite must never remove text.
    cursor=start+token.raw.length;
    if(token.type!=="displayMath")continue; // No walking into quoted/list/code/link tokens.
    const m=token as typeof token & MathValue;
    if(!m.display||m.tex.length>maxFormula||!m.tex.trim())continue;
    spans.push({start:originalOffset[start]!,end:originalOffset[cursor]!,tex:m.tex});
  }
  return spans;
}

/** Yield at most one rendered buffer at a time. A consumer may supply a real
 * provider slot limit; absent that, display blocks are not counted against a
 * product quota. Any unsent supplement remains in the original text range. */
export async function* planChannelFormulaReply(text:string,
  options:{maxImages?:number;shouldContinue?:()=>boolean}={}):AsyncGenerator<ChannelFormulaReply,void,void> {
  const requested=options.maxImages;
  const slots=requested===undefined?Infinity:Number.isFinite(requested)?Math.max(0,Math.floor(requested)):0;
  const wanted=options.shouldContinue??(()=>true);
  let offset=0, rendered=0;
  try{
    if(slots&&wanted()){
      const spans=blockSpans(text);
      if(spans.length){
        const {renderChannelFormula}=await import("./formula-png");
        for(const span of spans){
          if(!wanted()||rendered>=slots)break;
          if(rendering)break; // Never queue optional media behind another chat.
          let png:Buffer|undefined;
          rendering=true;
          try{png=await renderChannelFormula(span.tex,wanted);}catch{/* Keep literal formula in its original text range. */}
          finally{rendering=false;}
          if(!wanted())break;
          if(!png)continue;
          if(span.start>offset)yield {type:"text",text:text.slice(offset,span.start)};
          offset=span.end;
          rendered++;
          yield {type:"formula",raw:text.slice(span.start,span.end),png};
        }
      }
    }
  }catch{/* Preserve all content from the last yielded source boundary. */}
  if(offset<text.length||!offset)yield {type:"text",text:text.slice(offset)};
}
