import type {Api, Context, Model, ModelsSimpleStreamOptions} from "@earendil-works/pi-ai";
import type {MemoryBackend} from "./memory/background";
import {cancellable} from "./form-assist-service";

/** Only missing progress expires work. Never reset or replace a caller cancellation. */
export function idleWatch(parent:AbortSignal,ms:number){
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(new Error("模型或工具长时间没有响应。")),ms);
  timer.unref?.();
  let closed=false;
  const signal=AbortSignal.any([parent,controller.signal]);
  return {signal, progress(){if(!closed&&!signal.aborted)timer.refresh();},
    close(){closed=true;clearTimeout(timer);}};
}

export async function completeWithProgress(runtime:MemoryBackend["runtime"],model:Model<Api>,context:Context,
    options:ModelsSimpleStreamOptions & {signal:AbortSignal},ms:number){
  options.signal.throwIfAborted();
  const watch=idleWatch(options.signal,ms);
  const settings={...options,signal:watch.signal};
  try{
    if(!runtime.streamSimple)return await cancellable(runtime.completeSimple(model,context,settings),watch.signal);
    const stream=runtime.streamSimple(model,context,settings);
    return await cancellable((async()=>{
      for await(const _event of stream)watch.progress();
      return stream.result();
    })(),watch.signal);
  }finally{watch.close();}
}
