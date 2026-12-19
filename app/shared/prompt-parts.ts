/** Ordered data-only sections. Callers own scope and permissions. No keyword
 * routing or implicit lookups here; an absent section contributes no text. */
export interface PromptPart {
  source:string;
  text?:string;
  heading?:string;
}
export function renderPrompt(parts:readonly PromptPart[],separator="\n\n"){
  return parts.flatMap(({heading,text})=>text?.trim()?[heading?heading+"\n"+text:text]:[]).join(separator);
}
