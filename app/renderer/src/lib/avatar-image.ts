import {uiText} from "./i18n";
/** Only decoded raster pixels leave this device's file picker; never persist the source path or file. */
export async function avatarImage(file:File):Promise<string> {
  if(!["image/png","image/jpeg","image/webp"].includes(file.type)||file.size>5*1024*1024)
    throw new Error(uiText("collaboration.avatarInvalid"));
  const image=await createImageBitmap(file);
  try{
    const canvas=document.createElement("canvas"),scale=Math.min(1,256/Math.max(image.width,image.height));
    canvas.width=Math.max(1,Math.round(image.width*scale));canvas.height=Math.max(1,Math.round(image.height*scale));
    const ctx=canvas.getContext("2d");
    if(!ctx)throw new Error(uiText("collaboration.avatarInvalid"));
    ctx.drawImage(image,0,0,canvas.width,canvas.height);
    return canvas.toDataURL("image/webp",0.9);
  }finally{image.close();}
}
