export function estimateMemoryTokens(text: string): number {
  return Math.ceil(Buffer.byteLength(text, "utf8") / 3);
}

export function memoryAllowance(usage?: { tokens: number | null; contextWindow: number }, limit = 1_500): number {
  if (!usage) return limit;
  if (usage.tokens === null) return 0;
  return Math.min(limit, Math.max(0, usage.contextWindow - usage.tokens - Math.min(4_000, Math.floor(usage.contextWindow / 3))));
}

// Background requests own their batch size, never the user's original document.
// Leave room for the provider's reply, tool envelopes and estimation error.
export function backgroundInputBudget(model:{contextWindow:number;maxTokens:number}){
  const window=model.contextWindow||16_384;
  return Math.max(0,window-Math.min(model.maxTokens||window/4,Math.ceil(window/4))-Math.ceil(window/10));
}
export class BackgroundCapacityError extends Error {}
export function backgroundBatch<T>(rows:readonly T[],model:{contextWindow:number;maxTokens:number},fixed:string,render:(row:T)=>string,independent=false){
  let remaining=backgroundInputBudget(model)-estimateMemoryTokens(fixed);
  const selected:T[]=[];
  let deferred=0;
  for(const row of rows){
    const cost=estimateMemoryTokens(render(row))+2;
    if(cost>remaining){
      if(independent&&!selected.length){deferred++;continue;}
      break;
    }
    selected.push(row);
    remaining-=cost;
  }
  if(rows.length&&!selected.length)throw new BackgroundCapacityError("当前模型的上下文不足以容纳背景资料和一条完整材料，未发送，原文仍在队列中。");
  if(deferred)console.warn("[后台整理] "+deferred+" 条材料超出当前模型单批容量，已保留待处理。");
  return selected;
}
