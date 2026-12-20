import React,{useRef,useState} from 'react';
import type {ChatQueueAction,ChatQueueDraft,ChatQueueItem} from './app/shared/chat-message-queue';
import {toast} from './app/renderer/src/components/ui/Toast';
import {SessionStatsPopup} from './app/renderer/src/components/SessionStatsPopup';
import {ChatInput,type PermissionMode} from './app/renderer/src/components/ChatInput';
import {useSettingsStore} from './app/renderer/src/stores/settings-store';
import {useTabStore} from './app/renderer/src/stores/tab-store';
import {model,models,modelLabels,deepseekLevels,projectRoot,sessionId} from './data';

export function seedWorkspace(){
  const screen=new URLSearchParams(location.search).get('screen');
  const cx={id:'openai-codex',name:'Codex',presetId:'openai-codex',authType:'oauth'};
  const ds={id:'deepseek',name:'DeepSeek',presetId:'deepseek',authType:'apiKey',baseUrl:'https://api.deepseek.com'};
  useSettingsStore.setState({availableModels:models,modelLabels,apiProviders:{current:'deepseek',configs:{deepseek:ds,'openai-codex':cx}},
    ...(screen==='quota'?{availableModels:['gpt-6.1'],modelLabels:{'gpt-6.1':'GPT-6.1'},apiProviders:{current:'openai-codex',configs:{'openai-codex':cx}}}:{})} as never);
  useTabStore.setState({tabs:[{type:'chat',id:'film-tab',sessionId,title:'发布准备'}],activeTabId:'film-tab'});
}
const noop=()=>{};
type Attachment={name:string;path:string;kind:'image'|'doc'};
export function Composer({root=projectRoot,draftKey='local',onSend,busy=false,queueItems,onQueueAction,onStop=noop}:{
  root?:string;draftKey?:string;busy?:boolean;queueItems?:ChatQueueItem[];
  onQueueAction?:(id:string,action:ChatQueueAction)=>Promise<ChatQueueDraft|void>;
  onStop?:()=>void;
  onSend?:(text:string,options?:{queueWhenBusy?:boolean})=>boolean|void;
}={}){
  const [selected,setSelected]=useState(model),[level,setLevel]=useState('high');
  const [permission,setPermission]=useState<PermissionMode>('standard');
  const [stats,setStats]=useState<HTMLElement|null>(null);
  const [attaches,setAttaches]=useState<Attachment[]>([]);
  const imgInputRef=useRef<HTMLInputElement>(null),docInputRef=useRef<HTMLInputElement>(null);
  function attach(event:React.ChangeEvent<HTMLInputElement>,kind:Attachment['kind']){
    // Only the picked names are reflected in the workbench; no contents are read or uploaded.
    const names=Array.from(event.currentTarget.files??[],(f,i)=>({name:f.name,path:'demo:'+Date.now()+':'+i,kind}));
    setAttaches(items=>[...items,...names]);event.currentTarget.value='';
  }
  const props={projectPath:root,projectId:'xingzhou',draftKey:'demo-'+draftKey,sessionId,
    onStatsClick:(element:HTMLElement)=>setStats(element),busy,queueItems,onQueueAction,attaches,setAttaches,onSend:(text:string,options?:{queueWhenBusy?:boolean})=>{
      const combined=[text,attaches.length?'附件：'+attaches.map(a=>a.name).join('、'):''].filter(Boolean).join('\n');
      if(onSend){const accepted=onSend(combined,options);setAttaches([]);return accepted;}
      else toast('请先完成上方配置选项。');
    },
    onStop,onPaste:noop,onOptimizePrompt:async(text:string)=>{
      await new Promise(resolve=>setTimeout(resolve,320));
      return text.trim()+'\n\n请先说明范围，再按步骤列出要做的事和验收结果。';
    },
    imgInputRef,docInputRef,onImgChange:(e:React.ChangeEvent<HTMLInputElement>)=>attach(e,'image'),onDocChange:(e:React.ChangeEvent<HTMLInputElement>)=>attach(e,'doc'),
    permissionMode:permission,onPermissionModeChange:setPermission,
    chatModel:selected,onModelChange:(next:string,thinking?:string)=>{setSelected(next);setLevel(thinking??deepseekLevels[next]?.[0]??'high');},
    thinkingLevel:level,thinkingLevels:deepseekLevels[selected]};
  return <div className="shrink-0" data-fixture="composer"><ChatInput {...props}/>{stats&&<SessionStatsPopup anchor={stats} sessionId={sessionId} projectPath={root} onClose={()=>setStats(null)}/>}</div>;
}
