import DOMPurify from "dompurify";
import {Marked,Renderer} from "marked";

const renderer=new Renderer();
// 预览不需要原始 HTML、可点击链接、远程图片或交互表单。
renderer.html=()=> "";
renderer.image=()=> "";
renderer.checkbox=()=> "";
renderer.code=function(token){
  if(/^(?:mermaid|mmd|em-preview)(?:\s|$)/iu.test(token.lang??""))return "";
  return Renderer.prototype.code.call(this,token);
};
renderer.heading=function({tokens}){return "<p><strong>"+this.parser.parseInline(tokens)+"</strong></p>\n";};
renderer.link=function({tokens}){return this.parser.parseInline(tokens);};
const parser=new Marked({gfm:true,breaks:true,renderer});

/** 通知等紧凑只读界面共用安全的 Markdown 子集。 */
export function renderMarkdownPreview(text:string):DocumentFragment {
  const template=document.createElement("template");
  template.innerHTML=DOMPurify.sanitize(parser.parse(text,{async:false}),{
    ALLOWED_TAGS:["p","br","strong","em","del","code","pre","ul","ol","li","blockquote",
      "h1","h2","h3","h4","h5","h6","table","thead","tbody","tr","th","td"],ALLOWED_ATTR:[],ALLOW_DATA_ATTR:false,ALLOW_ARIA_ATTR:false,
  });
  return template.content;
}

export function plainMarkdownPreview(text:string,firstLine=false):string {
  if(!/[\n\\`*_#~[\]>|<&]/u.test(text))return text.trim();
  const body=renderMarkdownPreview(text);
  const boundary=/^(P|BR|LI|H[1-6]|PRE|TR|TD|TH|BLOCKQUOTE)$/u;
  const flatten=(node:Node):string=>{
    if(node.nodeType===3)return node.textContent??"";
    if(firstLine&&node.nodeName==="PRE")return "";
    const wrap=boundary.test(node.nodeName);
    return (wrap?"\n":"")+Array.from(node.childNodes,flatten).join("")+(wrap?"\n":"");
  };
  const lines=flatten(body).split(/\n/u).map(line=>line.replace(/\s+/gu," ").trim()).filter(Boolean);
  return firstLine?lines[0]??"":lines.join(" ");
}
