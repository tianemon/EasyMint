import { Plus, Square } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { attachmentCount } from "@shared/mintbot-attachments";
import { childImageAccept, childDocumentAccept, subagentAttachmentKind, type SubagentUpload } from "@shared/subagent-history";
import { clipboardFiles } from "../lib/clipboard-files";
import { useVoiceInsertion } from "../lib/use-voice-insertion";
import { uiText } from "../lib/i18n";
import { useViewerStore } from "../stores/viewer-store";
import { composerEnterMode } from "./chat-utils";
import { ChatInputCard, ChatSendButton, ChatTextarea } from "./ChatInputCard";
import { ChatAttachmentChip } from "./ChatAttachmentChip";
import { VoiceInputButton, type DictationSendControl, type VoicePhase } from "./VoiceInputButton";
import { ChatAttachmentMenu } from "./ui/ChatAttachmentMenu";
import { registerLocalEscape } from "./ui/Modal";

function Preview({file, remove, disabled}: {file:File; remove:()=>void; disabled:boolean}) {
  const [image,setImage]=useState<string>();
  useEffect(()=>{
    if(subagentAttachmentKind(file.name)!=="image") return;
    const url=URL.createObjectURL(file);
    setImage(url);
    return ()=>URL.revokeObjectURL(url);
  },[file]);
  return <ChatAttachmentChip name={file.name} image={image} onRemove={remove} disabled={disabled}
    onPreview={(src,name)=>useViewerStore.getState().openImage(src,name)} />;
}

export function SubagentComposer({owner,running,stopping,onStop,onSend}: {
  owner:string; running:boolean; stopping:boolean; onStop:()=>void;
  onSend:(text:string,files:SubagentUpload[],followUp:boolean)=>Promise<void>;
}) {
  const [draft,setDraft]=useState("");
  const draftRef=useRef("");
  const update=(value:string)=>{draftRef.current=value;setDraft(value);};
  const [files,setFiles]=useState<File[]>([]);
  const [issue,setIssue]=useState("");
  const [menu,setMenu]=useState(false);
  const [preparing,setPreparing]=useState(false);
  const [phase,setPhase]=useState<VoicePhase>("idle");
  const control=useRef<DictationSendControl>(null);
  const anchor=useRef<HTMLButtonElement>(null);
  const imageInput=useRef<HTMLInputElement>(null), docInput=useRef<HTMLInputElement>(null);
  const textarea=useRef<HTMLTextAreaElement>(null);
  const voiceInsertion=useVoiceInsertion(textarea,draft,()=>draftRef.current,update);
  const menuId=useId();
  const live=useRef(true), pending=useRef(false);
  useEffect(()=>{live.current=true;return ()=>{live.current=false;};},[]);
  useEffect(()=>{if(menu && anchor.current)return registerLocalEscape(anchor.current,()=>{setMenu(false);anchor.current?.focus();});},[menu]);
  function add(incoming:File[],kind?:"image"|"doc") {
    if (!incoming.length || pending.current || stopping) return;
    if (files.length+incoming.length>attachmentCount) return setIssue(uiText("mintbot.attachment.count"));
    for (const file of incoming) {
      const actual=subagentAttachmentKind(file.name);
      if (!actual || (kind && actual!==kind)) return setIssue(uiText("mintbot.attachment.fileFormat"));
      const limit=actual==="image" ? 4 : 16;
      if (!file.size) return setIssue(uiText("mintbot.attachment.fileFormat"));
      if (file.size>limit*1024*1024) return setIssue(uiText("messages.fileExceedsTheMbLimitParsingRefused",{v0:limit}));
    }
    setIssue("");setFiles(old=>[...old,...incoming]);textarea.current?.focus();
  }
  async function send(followUp:boolean) {
    const text=draftRef.current.trim();
    if (pending.current || stopping || (!text && !files.length)) return;
    pending.current=true;setPreparing(true);setIssue("");
    const original=draftRef.current;
    try {
      const payload=await Promise.all(files.map(async file=>({name:file.name,data:new Uint8Array(await file.arrayBuffer())})));
      if (!live.current) return;
      update("");setFiles([]);
      await onSend(text,payload,followUp);
    } catch(error) {
      if(live.current){update(original);setFiles(files);setIssue(error instanceof Error ? error.message : String(error));}
    } finally {
      pending.current=false;
      if(live.current){setPreparing(false);textarea.current?.focus();}
    }
  }
  const voiceFollowUp=useRef(false);
  function requestSend(followUp=false){
    if (phase==="transcribing" || stopping || preparing) return;
    voiceFollowUp.current=followUp;
    if(!control.current?.finishForSend())void send(followUp);
  }
  const locked=stopping || preparing;
  return <div onDragOver={e=>{e.preventDefault();e.stopPropagation();}}
    onDrop={e=>{e.preventDefault();e.stopPropagation();add(Array.from(e.dataTransfer.files));}}>
    {issue && <div role="alert" className="pb-2 text-xs text-danger break-words">{issue}</div>}
    {!!files.length && <div className="flex gap-2 overflow-x-auto pb-2">{files.map((file,i)=><Preview key={`${i}:${file.name}:${file.lastModified}`} file={file}
      disabled={locked} remove={()=>{setIssue("");setFiles(old=>old.filter((_,index)=>index!==i));}} />)}</div>}
    <ChatInputCard className="mintbot-card subagent-composer">
      <input type="file" hidden multiple accept={childImageAccept} ref={imageInput} onChange={e=>{add(Array.from(e.target.files??[]),"image");e.target.value="";}} />
      <input type="file" hidden multiple accept={childDocumentAccept} ref={docInput} onChange={e=>{add(Array.from(e.target.files??[]),"doc");e.target.value="";}} />
      <button type="button" className="mintbot-add-attachment inp-icon-btn" ref={anchor} disabled={locked}
        aria-label={uiText("ui.ChatInput.attachments")} aria-haspopup="dialog" aria-expanded={menu} aria-controls={menu?menuId:undefined}
        onClick={()=>setMenu(v=>!v)}><Plus size={16} aria-hidden="true" /></button>
      {menu && <ChatAttachmentMenu anchor={anchor} id={menuId} imageLabel={uiText("ui.ChatInput.image")} fileLabel={uiText("ui.ChatInput.document")}
        onClose={()=>setMenu(false)} onChoose={kind=>(kind==="image"?imageInput:docInput).current?.click()} />}
      <ChatTextarea ref={textarea} rows={1} value={draft} readOnly={preparing} onChange={e=>update(e.target.value)}
        placeholder={uiText("ui.SubagentDrawer.placeholder")} aria-label={uiText("ui.SubagentDrawer.placeholder")}
        onPaste={e=>{const picked=clipboardFiles(e.clipboardData);if(picked.length){e.preventDefault();e.stopPropagation();add(picked);}}}
        onKeyDown={e=>{
          const mode=composerEnterMode({key:e.key,shiftKey:e.shiftKey,altKey:e.altKey,metaKey:e.metaKey,ctrlKey:e.ctrlKey,
            composing:e.nativeEvent.isComposing || e.keyCode===229,busy:running,platform:window.electronAPI.platform});
          if(!mode)return;
          e.preventDefault();if(!e.repeat && !locked) requestSend(mode==="followUp");}} />
      <div className="composer-send-controls flex shrink-0 items-center gap-1 self-end">
        {/* Dictation edits the draft like typing; execution does not lock the microphone. */}
        <VoiceInputButton owner={owner} active={!preparing} control={control} onPhaseChange={setPhase}
          onStart={voiceInsertion.begin} onText={voiceInsertion.insert} onReadyToSend={()=>void send(voiceFollowUp.current)} />
        {running && <button type="button" aria-label={uiText("ui.AgentBar.stop")} disabled={stopping}
          onClick={onStop} className="stop-btn disabled:opacity-40"><Square size={16} fill="currentColor" stroke="none" aria-hidden="true" /></button>}
        {(!running || phase!=="idle" || draft.trim() || files.length>0) &&
          <ChatSendButton transcribing={phase==="transcribing"} disabled={locked || (phase==="idle" && !draft.trim() && !files.length)} onClick={()=>requestSend()} />}
      </div>
    </ChatInputCard>
  </div>;
}
