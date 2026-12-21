import { promisify } from "node:util";
import { crc32, deflate } from "node:zlib";
import { mathjax } from "mathjax-full/js/mathjax.js";
import { liteAdaptor } from "mathjax-full/js/adaptors/liteAdaptor.js";
import { LiteElement, type LiteNode } from "mathjax-full/js/adaptors/lite/Element.js";
import { RegisterHTMLHandler } from "mathjax-full/js/handlers/html.js";
import { TeX } from "mathjax-full/js/input/tex.js";
import "mathjax-full/js/input/tex/ams/AmsConfiguration.js";
import { SVG } from "mathjax-full/js/output/svg.js";

const adaptor=liteAdaptor();
RegisterHTMLHandler(adaptor);
const maxPixels=1_200_000,maxBytes=260*1024;
const pad=32,maxCanvasWidth=2400,maxArtHeight=820;
const maxArtWidth=maxCanvasWidth-2*pad;
const normalScale=0.108,minReadableScale=0.015,maxOriginOffset=35_000;
const deflateAsync=promisify(deflate);
const pngSignature=Buffer.from("89504e470d0a1a0a","hex");
const emptyPngData=Buffer.alloc(0);

function pngChunk(type:string,data:Buffer):Buffer{
  const header=Buffer.alloc(8),checksum=Buffer.alloc(4);
  header.writeUInt32BE(data.length);
  header.write(type,4,"ascii");
  checksum.writeUInt32BE(crc32(data,crc32(header.subarray(4))));
  return Buffer.concat([header,data,checksum]);
}

/** Our opaque white/neutral artwork has one channel. Save the antialiasing
 * exactly without encoding three identical color channels or using JPEG. */
async function grayPng(pixels:Uint8ClampedArray,width:number,height:number):Promise<Buffer>{
  const header=Buffer.alloc(13);
  header.writeUInt32BE(width);header.writeUInt32BE(height,4);header[8]=8;
  const stride=width+1, rows=Buffer.alloc(height*stride); // filter byte 0, then gray samples
  for(let y=0;y<height;y++){
    for(let x=0;x<width;x++)rows[y*stride+1+x]=pixels[(y*width+x)*4]!;
  }
  const data=await deflateAsync(rows,{level:9});
  return Buffer.concat([pngSignature,pngChunk("IHDR",header),pngChunk("IDAT",data),pngChunk("IEND",emptyPngData)]);
}

const svgTags=new Set(["g","path","rect","line","svg"]);
const maxLogicalCoordinate=200_000,maxTransformScale=2048;
const numeric=/^[+\-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+\-]?\d+)?$/u;
const pathData=/^[MmLlHhVvCcSsQqTtAaZzEe.0-9,+\-\s]{1,12000}$/u;
const transform=/^(?:(?:translate|scale|rotate|matrix)\([+\-0-9.eE,\s]+\)\s*){1,6}$/u;
const numericAttributes=new Set(["x","y","x1","y1","x2","y2","rx","ry","width","height","stroke-width"]);
const viewportFields=new Set(["x","y","width","height","viewBox","preserveAspectRatio"]);
const aspectRatios=new Set(["none","xMinYMid","xMidYMid","xMaxYMid"]);

function scalar(value:unknown,limit=maxLogicalCoordinate):number|undefined{
  if(typeof value!=="string"||value.length>32||!numeric.test(value))return;
  const number=Number(value);
  return Number.isFinite(number)&&Math.abs(number)<=limit?number:undefined;
}

function viewBox(value:unknown):[number,number,number,number]|undefined{
  if(typeof value!=="string"||value.length>150)return;
  const coordinates=value.trim().split(/\s+/u).map(part=>scalar(part));
  if(coordinates.length!==4||coordinates.some(n=>n===undefined))return;
  return coordinates as [number,number,number,number];
}

function localTransform(value:string){
  if(value.length>280||!transform.test(value))return false;
  for(const match of value.matchAll(/(translate|scale|rotate|matrix)\(([^)]+)\)/gu)){
    const parts=match[2]!.trim().split(/[,\s]+/u);
    const kind=match[1];
    const arity=kind==="matrix"?parts.length===6:kind==="rotate"?parts.length===1||parts.length===3:parts.length===1||parts.length===2;
    if(!arity||parts.some((part,i)=>scalar(part,kind==="scale"||(kind==="matrix"&&i<4)?maxTransformScale:
      kind==="rotate"&&i===0?360:maxLogicalCoordinate)===undefined))return false;
  }
  return true;
}

function localPath(value:string){
  return pathData.test(value)&&[...value.matchAll(/[+\-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+\-]?\d+)?/gu)]
    .every(match=>scalar(match[0])!==undefined);
}

function localViewport(node:LiteElement){
  const x=scalar(adaptor.getAttribute(node,"x")),y=scalar(adaptor.getAttribute(node,"y"));
  const width=scalar(adaptor.getAttribute(node,"width")),height=scalar(adaptor.getAttribute(node,"height"));
  const viewport=viewBox(adaptor.getAttribute(node,"viewBox"));
  // MathJax's delimiter extension crops a local glyph. Its viewport extent
  // equals its viewBox extent; never admit percentages/implicit sizing or
  // arbitrary rescaling. A valid viewport is a translated clipped glyph.
  if(x===undefined||y===undefined||width===undefined||height===undefined||width<=0||height<=0||
    width>maxArtWidth/minReadableScale||height>maxArtHeight/minReadableScale||
    Math.abs(x+width)>maxLogicalCoordinate||Math.abs(y+height)>maxLogicalCoordinate||
    !viewport||viewport[2]!==width||viewport[3]!==height||
    Math.abs(viewport[0]+width)>maxLogicalCoordinate||Math.abs(viewport[1]+height)>maxLogicalCoordinate)return;
  const dx=x-viewport[0],dy=y-viewport[1];
  if(Math.abs(dx)>maxLogicalCoordinate||Math.abs(dy)>maxLogicalCoordinate)return;
  return {x,y,width,height,dx,dy};
}

const blockedTeX=/\\(?:href|url|html\w*|class|style|cssId|unicode|includegraphics|require|input|write\w*|read\w*|open\w*|special|def|gdef|edef|xdef|let|newcommand|renewcommand|providecommand|newenvironment|renewenvironment)\b/i;
const environments=new Set(["aligned","alignedat","gathered","split","matrix","pmatrix","bmatrix","Bmatrix","vmatrix","Vmatrix","smallmatrix","cases","array"]);

/** Keep only MathJax's local numeric drawings. No arbitrary XML, text, IDs,
 * styles, links or other resources from the input reach the native decoder. */
export function sanitizeFormulaDrawing(svg:LiteElement):string|undefined {
  const clips:string[]=[];
  let count=0,total=0;
  function visit(node:LiteNode,depth:number):string {
    if(depth>24||++count>1400)throw Error("complex");
    const tag=adaptor.kind(node);
    if(!(node instanceof LiteElement)||!svgTags.has(tag))throw Error("unsupported SVG element");
    const viewport=tag==="svg"?localViewport(node):undefined;
    if(tag==="svg"&&!viewport)throw Error("unsupported viewport");
    const out:string[]=[];
    for(const {name,value} of adaptor.allAttributes(node)){
      if(name.startsWith("data-"))continue; // never serialize MathJax metadata
      const allowed=tag==="svg"
        ?viewportFields.has(name)&&(name!=="preserveAspectRatio"||aspectRatios.has(value))
        :name==="d"?tag==="path"&&localPath(value):
          name==="transform"?localTransform(value):numericAttributes.has(name)?scalar(value)!==undefined:
          name==="fill"||name==="stroke"?value==="currentColor"||value==="none":false;
      if(!allowed)throw Error("unsupported SVG attribute");
      if(!viewport)out.push(" "+name+'="'+value+'"');
    }
    let start="<"+tag+out.join("")+">", end="</"+tag+">", childDepth=depth+1;
    if(viewport){
      // The pinned native decoder does not clip nested <svg> at its viewport,
      // even with overflow=hidden. Generate a local clip explicitly; the
      // only ids and fragment references are emitted by this function itself.
      count+=clips.length?3:4; // two wrappers, a clipPath + rect, and first defs
      if(count>1400||++childDepth>24)throw Error("complex");
      const id="math-clip-"+clips.length;
      const clip='<clipPath id="'+id+'" clipPathUnits="userSpaceOnUse"><rect x="'+viewport.x+'" y="'+viewport.y+
        '" width="'+viewport.width+'" height="'+viewport.height+'"/></clipPath>';
      total+=clip.length+(clips.length?0:13);
      clips.push(clip);
      start='<g clip-path="url(#'+id+')"><g transform="translate('+viewport.dx+' '+viewport.dy+')">';
      end="</g></g>";
    }
    total+=start.length+end.length;
    if(total>300_000)throw Error("complex");
    return start+adaptor.childNodes(node).map(child=>visit(child,childDepth)).join("")+end;
  }
  try{
    const content=adaptor.childNodes(svg).map(node=>visit(node,0)).join("");
    return clips.length?"<defs>"+clips.join("")+"</defs>"+content:content||undefined;
  }catch{return;}
}

export async function renderChannelFormula(tex:string, active:()=>boolean):Promise<Buffer|undefined>{
  if(!active()||!tex||tex.length>640||/[\u0000-\u0009\u000b\u000c\u000e-\u001f]/u.test(tex)||/<\/?(?:a|img|svg|script|style|iframe|span|div)(?=[\s/>])/iu.test(tex)||blockedTeX.test(tex))return;
  if([...tex.matchAll(/\\(?:begin|end)\s*\{([^}]+)\}/gu)].some(match=>!environments.has(match[1]!)))return;
  // Both this entry and the native backend are only imported for a validated
  // outbound display block. If a host lacks its canvas binary, preserve text.
  const {createCanvas,loadImage}=await import("@napi-rs/canvas");
  if(!active())return;
  const input=new TeX({packages:["base","ams"],maxBuffer:800,maxMacros:140,formatError(_jax:unknown,error:unknown){throw error;}});
  const html=mathjax.document("",{InputJax:input,OutputJax:new SVG({fontCache:"none"})});
  let svg:LiteNode;
  try{svg=adaptor.firstChild(html.convert(tex,{display:true}));}catch{return;}
  if(!active()||!(svg instanceof LiteElement)||adaptor.kind(svg)!=="svg")return;
  const view=viewBox(adaptor.getAttribute(svg,"viewBox"));
  if(!view)return;
  const [x,y,w,h]=view;
  if(Math.abs(x)>maxOriginOffset||Math.abs(y)>maxOriginOffset||w<=0||h<=0||
     w>maxArtWidth/minReadableScale||h>maxArtHeight/minReadableScale)return;
  // MathJax width is in font-unit coordinates, not pixels. A normal long
  // one-line equation can exceed 35k units and still be readable at 2400px.
  const scale=Math.min(normalScale,maxArtWidth/w,maxArtHeight/h);
  if(scale<minReadableScale)return;
  // Tighten the integer output to the target dimensions against FP rounding.
  const width=Math.min(maxArtWidth,Math.ceil(w*scale)),height=Math.min(maxArtHeight,Math.ceil(h*scale));
  // A single glyph could previously be sent as a 69×64 image. Give short
  // equations a real pixel budget before the messenger shows a thumbnail.
  const canvasWidth=Math.max(224,width+2*pad),canvasHeight=Math.max(144,height+2*pad);
  if(width<1||height<1||canvasWidth*canvasHeight>maxPixels)return;
  const markup=sanitizeFormulaDrawing(svg);
  if(!markup||!active())return;
  const safeSvg='<svg xmlns="http://www.w3.org/2000/svg" width="'+width+'" height="'+height+'" viewBox="'+
    [x,y,w,h].join(" ")+'" color="#181818">'+markup+"</svg>";
  const art=await loadImage(Buffer.from(safeSvg));
  if(!active())return;
  const canvas=createCanvas(canvasWidth,canvasHeight);
  const ctx=canvas.getContext("2d");
  ctx.fillStyle="#ffffff";
  ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.drawImage(art,Math.floor((canvasWidth-width)/2),Math.floor((canvasHeight-height)/2));
  const png=await grayPng(ctx.getImageData(0,0,canvasWidth,canvasHeight).data,canvasWidth,canvasHeight);
  return active()&&png.length<=maxBytes?png:undefined;
}
