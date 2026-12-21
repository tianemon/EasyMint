import { expect,it } from "vitest";
import { planChannelFormulaReply,type ChannelFormulaReply } from "./formula-reply";

async function collect(...args:Parameters<typeof planChannelFormulaReply>) {
  const parts:ChannelFormulaReply[]=[];
  for await(const part of planChannelFormulaReply(...args))parts.push(part);
  return parts;
}
import { liteAdaptor } from "mathjax-full/js/adaptors/liteAdaptor.js";
import { renderChannelFormula,sanitizeFormulaDrawing } from "./formula-png";

const pngHeader="89504e470d0a1a0a";
const unchanged=(text:string)=>[{type:"text",text}];

it("plans separately rendered display blocks amongst neighboring text without using any network",async()=>{
  const text=String.raw`解释：
$$\frac{a}{b}=c$$
再看矩阵：
\[\begin{pmatrix}1 & 2 \\ 3 & 4\end{pmatrix}\]
完成。`;
  const plan=await collect(text);
  expect(plan.map(p=>p.type)).toEqual(["text","formula","text","formula","text"]);
  expect(plan.map(p=>p.type==="text"?p.text:p.raw).join("")).toBe(text);
  const images=plan.flatMap(p=>p.type==="formula"?[p.png]:[]);
  for(const png of images){
    expect(png.subarray(0,8).toString("hex")).toBe(pngHeader);
    expect(png.readUInt32BE(16)).toBeGreaterThan(45);
    expect(png.readUInt32BE(20)).toBeGreaterThan(45);
    expect(png.length).toBeLessThan(260*1024);
  }
  expect(images[0]).not.toEqual(images[1]);
});

it("keeps all long prose and can still render a display formula near its end",async()=>{
  const text="原文".repeat(12000)+"\n\n$$x^2=1$$\n\n"+ "结尾".repeat(400);
  const plan=await collect(text);
  expect(plan.map(p=>p.type)).toEqual(["text","formula","text"]);
  expect(plan.map(p=>p.type==="text"?p.text:p.raw).join("")).toBe(text);
});

it("keeps a lone glyph crisp at useful dimensions and encodes neutral pixels losslessly",async()=>{
  const {createCanvas,loadImage}=await import("@napi-rs/canvas");
  const png=await renderChannelFormula("x",()=>true);
  expect(png).toBeDefined();
  expect(png!.readUInt32BE(16)).toBeGreaterThanOrEqual(224);
  expect(png!.readUInt32BE(20)).toBeGreaterThanOrEqual(144);
  expect(png!.subarray(24,26)).toEqual(Buffer.from([8,0])); // 8-bit grayscale, not RGBA/JPEG
  expect(png!.length).toBeLessThan(2*1024);
  const art=await loadImage(png!),canvas=createCanvas(art.width,art.height);
  const ctx=canvas.getContext("2d");ctx.drawImage(art,0,0);
  const data=ctx.getImageData(0,0,canvas.width,canvas.height).data;
  let ink=0;
  for(let y=0;y<canvas.height;y++){
    for(let x=0;x<canvas.width;x++){
      const i=(y*canvas.width+x)*4;
      if(data[i]!==data[i+1]||data[i]!==data[i+2]||data[i+3]!==255)throw Error("Colored or transparent pixel");
      if(data[i]!<250){
        if(x<16||y<16||x>=canvas.width-16||y>=canvas.height-16)throw Error("Ink on the margin");
        ink++;
      }
    }
  }
  expect(ink).toBeGreaterThan(1000);
});

it("keeps a wide one-line formula legible, lossless and uncropped within the 2400px image cap",async()=>{
  const {createCanvas,loadImage}=await import("@napi-rs/canvas");
  // With the pinned MathJax font this valid one-line sum spans 63,328.1
  // logical units. It exceeds 35,000 without needing unbounded pixels.
  const original="F="+Array(28).fill("x^2").join("+");
  const png=await renderChannelFormula(original,()=>true);
  expect(png).toBeDefined();
  const [width,height]=[png!.readUInt32BE(16),png!.readUInt32BE(20)];
  expect(width).toBe(2400);
  expect(height).toBeGreaterThanOrEqual(144);
  expect(width*height).toBeLessThanOrEqual(1_200_000);
  expect(png!.length).toBeLessThanOrEqual(260*1024);
  expect(png!.subarray(24,26)).toEqual(Buffer.from([8,0]));
  const art=await loadImage(png!),canvas=createCanvas(width,height);
  const ctx=canvas.getContext("2d");ctx.drawImage(art,0,0);
  const data=ctx.getImageData(0,0,width,height).data;
  let left=width, right=0, ink=0;
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    if(data[(y*width+x)*4]!>=250)continue;
    if(y<20||y>=height-20)throw new Error("Formula lost its vertical margin");
    left=Math.min(left,x);right=Math.max(right,x);
    ink++;
  }
  expect(left).toBeGreaterThanOrEqual(24);
  expect(right).toBeLessThan(width-24);
  expect(right-left).toBeGreaterThan(2200);
  expect(ink).toBeGreaterThan(2000);
  const source="开头\n$$"+original+"$$\n末尾";
  const plan=await collect(source,{maxImages:1});
  expect(plan.map(part=>part.type==="text"?part.text:part.raw).join("")).toBe(source);
  expect(plan.filter(part=>part.type==="formula")).toHaveLength(1);
});

it("keeps an equation literal when its logical width cannot fit at the readability minimum",async()=>{
  // More than 246k logical units but below the independent 640-character TeX cap.
  const wide="F="+Array(110).fill("x^2").join("+");
  await expect(renderChannelFormula(wide,()=>true)).resolves.toBeUndefined();
  const source="$$"+wide+"$$";
  expect(await collect(source)).toEqual(unchanged(source));
});

it.each([
  "\\left\\{\\begin{aligned}a&=1\\\\b&=2\\\\c&=3\\\\d&=4\\\\e&=5\\end{aligned}\\right.",
  "\\left[\\begin{matrix}1&2\\\\3&4\\\\5&6\\\\7&8\\\\9&10\\\\11&12\\end{matrix}\\right]",
  "\\underbrace{a+b+c+d+e+f+g+h}_{n}",
])("renders bounded MathJax nested viewports with stretchy delimiters: %s",async tex=>{
  const png=await renderChannelFormula(tex,()=>true);
  expect(png?.subarray(0,8).toString("hex")).toBe(pngHeader);
  expect(png!.length).toBeLessThanOrEqual(260*1024);
  expect(png!.subarray(24,26)).toEqual(Buffer.from([8,0]));
  const raw="前\n$$"+tex+"$$\n后";
  const plan=await collect(raw,{maxImages:1});
  expect(plan.map(part=>part.type==="text"?part.text:part.raw).join("")).toBe(raw);
  expect(plan.filter(part=>part.type==="formula")).toHaveLength(1);
});

it("preserves clipping of a local glyph inside a numeric nested viewport",async()=>{
  const light=liteAdaptor(), path=light.node("path",{d:"M90 -10H130V30H90Z"});
  const nested=light.node("svg",{x:"10",y:"10",width:"20",height:"20",viewBox:"100 0 20 20",preserveAspectRatio:"xMidYMid",
    "data-inert-metadata":"must not be serialized"},[path]);
  const root=light.node("svg",{},[light.node("g",{transform:"translate(0 60) scale(1 -1)"},[nested])]);
  const result=sanitizeFormulaDrawing(root);
  expect(result).toBeDefined();
  expect(result).not.toContain("data-");
  const {createCanvas,loadImage}=await import("@napi-rs/canvas");
  const canvas=createCanvas(60,60),ctx=canvas.getContext("2d");
  const decoded=await loadImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="60" height="60">'+result+'</svg>'));
  ctx.drawImage(decoded,0,0);
  const bytes=ctx.getImageData(0,0,60,60).data;
  expect(bytes[(40*60+15)*4+3]).toBe(255);
  // The glyph extends past all four edges. Clip in MathJax's inverted
  // Y coordinates instead of letting the native renderer bleed its strokes.
  for(const [x,y] of [[5,40],[35,40],[15,25],[15,55]] as const)expect(bytes[(y*60+x)*4+3]).toBe(0);
});

it("never passes nested external resources, active style or unbounded numeric geometry to the native decoder",()=>{
  const light=liteAdaptor(),good={x:"10",y:"10",width:"20",height:"20",viewBox:"100 0 20 20"};
  const path=light.node("path",{d:"M90 0H130V20H90Z"});
  const draw=(nested:ReturnType<typeof light.node>)=>sanitizeFormulaDrawing(light.node("svg",{},[nested]));
  for(const overrides of [
    {href:"https://example.invalid/test"}, {"clip-path":"url(https://example.invalid/test)"}, {style:"fill:black"}, {onload:"unexpected"}, {width:"100%"},
    {height:"0"}, {viewBox:"0 0 0.000001 20"}, {viewBox:"0 0 Infinity 20"}, {x:"1e999"},
    {x:"200000"}, {width:"9999999",viewBox:"0 0 9999999 20"}, {preserveAspectRatio:"xMidYMid arbitrary"},
  ])expect(draw(light.node("svg",{...good,...overrides},[path]))).toBeUndefined();
  for(const tag of ["text","style","image","foreignObject","script","use","defs","clipPath"])
    expect(draw(light.node("svg",good,[light.node(tag,{href:"https://example.invalid/test"})]))).toBeUndefined();
  for(const unsafePath of [light.node("path",{d:"M1e999 0Z"}),
    light.node("path",{d:"M0 0L1 1",transform:"scale(1e30)"}),light.node("path",{d:"M0 0L1 1",transform:"matrix(1 0 0 1 300000 0)"})])
    expect(draw(light.node("svg",good,[unsafePath]))).toBeUndefined();
});

it("supports bounded aligned equations and rejects commands, unavailable glyphs or unsafe TeX",async()=>{
  const aligned=await renderChannelFormula(String.raw`\begin{aligned}x&=1\\ y&=\frac{2}{3}\end{aligned}`,()=>true);
  expect(aligned?.subarray(0,8).toString("hex")).toBe(pngHeader);
  expect((await renderChannelFormula("0<x<2",()=>true))?.subarray(0,8).toString("hex")).toBe(pngHeader);
  for(const tex of [String.raw`\href{https://example.org}{x}`,String.raw`\require{html}`,String.raw`\input{/etc/passwd}`,
    String.raw`\text{中文}`,String.raw`\includegraphics{https://example.org/a}`,String.raw`\begin{unknown}x\end{unknown}`,"<img src=local>","x".repeat(641)]){
    await expect(renderChannelFormula(tex,()=>true)).resolves.toBeUndefined();
  }
});

it.each([
  "价格 $5-$10 和普通 $x^2$。",
  "中间 $$z=2$$ 不应拆泡泡",
  "未关闭\n$$\nx=2\n",
  String.raw`\$$ x=1 $$`,
  "    $$x=2$$\n",
  ["~~~tex","$$x=2$$","~~~"].join("\n"),
  "- 列表\n  $$x=2$$\n",
  "> $$x=2$$\n",
  "行内 `$$x=2$$`",
])("does not render embedded, escaped, code or incomplete math: %s",async text=>{
  expect(await collect(text)).toEqual(unchanged(text));
});

it("retains CRLF and invalid blocks exactly, and has no formula count cap in the normal path",async()=>{
  const bad=Array.from({length:10},()=>String.raw`$$\href{https://bad.example}{x}$$`);
  const good=["$$a=b$$","$$c=d$$","$$e=f$$","$$g=h$$","$$j=k$$"];
  const text=["前",...bad,...good,"后"].join("\r\n");
  const plan=await collect(text);
  expect(plan.map(p=>p.type==="text"?p.text:p.raw).join("")).toBe(text);
  expect(plan.filter(p=>p.type==="formula")).toHaveLength(5);
  expect(plan[0]).toMatchObject({type:"text",text:expect.stringContaining("\href")});
  expect(plan.at(-1)).toEqual(unchanged("后")[0]);
});

it("stops new rendering after the first yielded image without dropping the suffix",async()=>{
  const source="$$x=2$$\n后\n$$y=3$$";
  let live=true;
  const plan=planChannelFormulaReply(source,{shouldContinue:()=>live});
  const a=await plan.next();
  expect(a.value).toMatchObject({type:"formula",raw:"$$x=2$$\n"});
  live=false;
  expect((await plan.next()).value).toEqual(unchanged("后\n$$y=3$$")[0]);
  expect((await plan.next()).done).toBe(true);
});

it.each([0,1,2])("limits the shared planner to %i images without removing extra formulas",async maxImages=>{
  const raw=["先说", "$$a=b$$","再说","$$c=d$$","最后","$$e=f$$","结束"].join("\n");
  const plan=await collect(raw,{maxImages});
  expect(plan.filter(part=>part.type==="formula")).toHaveLength(maxImages);
  expect(plan.map(part=>part.type==="formula"?part.raw:part.text).join("")).toBe(raw);
  const tail=plan.at(-1);
  expect(tail?.type).toBe("text");
  if(tail?.type==="text")expect(tail.text).toContain("$$e=f$$");
});

it("aborts cheaply, then preserves exact text for subsequent transport handling",async()=>{
  const raw="先说\n$$a=b$$\n结束";
  const shouldContinue=()=>false;
  expect(await collect(raw,{maxImages:2,shouldContinue})).toEqual(unchanged(raw));
  let calls=0;
  expect(await collect(raw,{maxImages:2,shouldContinue:()=>++calls===1})).toEqual(unchanged(raw));
});
