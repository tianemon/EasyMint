import {imageMemoryKeyInput,imageMemoryScope,type NativeAiSettings} from "../../../shared/native-ai";
import {memoryPassages} from "../../../shared/memory-passages";
import {renderPrompt} from "../../../shared/prompt-parts";
import {hashText} from "./codec";
import {relevantNotes} from "./relevance";

/** Match on device; only unchanged, approved text may leave with this request.
 * Neither the local search query nor the enclosing memory document is sent. */
export function imagePrompt(request:string,settings:NativeAiSettings,document:string,context:string){
  const {imageModel,imageMemoryKeys,customImages}=settings;
  if(!imageModel||!imageMemoryKeys?.length)return request;
  const scope=imageMemoryScope(imageModel,customImages);
  const approved=memoryPassages(document).filter(({text})=>text.length<=240&&
    imageMemoryKeys.includes(hashText(imageMemoryKeyInput(scope,text))));
  const text=relevantNotes(approved.map(row=>({title:"画面偏好",body:row.text})),request,360,context);
  if(!text)return request;
  return renderPrompt([
    {source:"approved-image-style",heading:"可参考的审美偏好，仅在适合本次要求时使用，不要在画面中抄写：",text},
    {source:"image-request",heading:"本次画面要求（优先）：",text:request},
  ]);
}
