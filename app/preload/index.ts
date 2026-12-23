import { workspaceConfirmationChannels, type WorkspaceConfirmationRequest } from "../shared/workspace-confirmation";
import {MIBO_COMPANION_ACTIVATE_EVENT} from "../shared/mibo-desktop-companion";
import {restorePastedText} from "../shared/pasted-text";
import type { MintBotApi, MintBotCompanionState } from "../shared/mintbot";
import type { UiLanguageState } from "../shared/i18n/locale";
import type { ConversationConfig, MainChatProfile, CollaborationMode } from "../shared/collaboration";
import type { McpServerConfig } from "../shared/mcp-config";
import { contextBridge, ipcRenderer } from "electron";

/** 与 main/services/mobile-web-service.ts 的 MobileWebStatus 对齐。 */
interface MobileWebStatusShape {
  enabled: boolean;
  port: number;
  running: boolean;
  lanAddresses: string[];
  onlineWebDevices: number;
  /** 47778（手机 App 通道）是否在听：浏览器接入依赖它，网页开关不替它启动 */
  bridgeReady: boolean;
}

const mintBot: MintBotApi = {
  chatAvatar:{
    get:()=>ipcRenderer.invoke("mintbot:chat-avatar-get"),
    edit:change=>ipcRenderer.invoke("mintbot:chat-avatar-edit",change),
    onChange:listener=>{
      const receive=(_event:Electron.IpcRendererEvent,value:Parameters<typeof listener>[0])=>listener(value);
      ipcRenderer.on("mintbot:chat-avatar-changed",receive);
      return ()=>ipcRenderer.off("mintbot:chat-avatar-changed",receive);
    },
  },
  petPreviewAsset:style=>ipcRenderer.invoke("mintbot:pet-preview",style),
  desktopCompanion: {
    throwCard:(card,point,reduce)=>ipcRenderer.invoke("mintbot:pet-throw-card",card,point,reduce),
    chatVisible:visible=>ipcRenderer.invoke("mintbot:desktop-companion-visible",visible),
    get:()=>ipcRenderer.invoke("mintbot:desktop-companion-get"),
    set:patch=>ipcRenderer.invoke("mintbot:desktop-companion-set",patch),
    onChange:listener=>{
      const receive=(_event:Electron.IpcRendererEvent,value:Parameters<typeof listener>[0])=>listener(value);
      ipcRenderer.on("mintbot:desktop-companion-changed",receive);
      return ()=>ipcRenderer.off("mintbot:desktop-companion-changed",receive);
    },
  },
  voiceAlpha: {
    otherWindowCall:()=>ipcRenderer.invoke("mintbot:voice-presence"),
    onCallPresence:listener=>{
      const notify=()=>listener();
      ipcRenderer.on("mintbot:voice-presence-changed",notify);
      return ()=>ipcRenderer.off("mintbot:voice-presence-changed",notify);
    },
    revealKey:(instanceId,provider)=>ipcRenderer.invoke("mintbot:voice-reveal-key",{instanceId,provider}),
    settings:()=>ipcRenderer.invoke("mintbot:voice-settings"),
    saveSettings:change=>ipcRenderer.invoke("mintbot:voice-save-settings",change),
    available:()=>ipcRenderer.invoke("mintbot:voice-available"),
    calls:()=>ipcRenderer.invoke("mintbot:voice-alpha-history",{kind:"list"}),
    details:id=>ipcRenderer.invoke("mintbot:voice-alpha-history",{kind:"detail",id}),
    start:()=>ipcRenderer.invoke("mintbot:voice-start"),
    rtc:{
      offer:(id,sdp)=>ipcRenderer.invoke("mintbot:voice-rtc-offer",id,sdp),
      signal:(id,kind,raw)=>ipcRenderer.send("mintbot:voice-rtc-event",id,kind,raw),
      commands:listener=>{
        const receive=(_event:Electron.IpcRendererEvent,id:string,json:string|null)=>listener(id,json);
        ipcRenderer.on("mintbot:voice-rtc-command",receive);
        return ()=>ipcRenderer.off("mintbot:voice-rtc-command",receive);
      },
    },
    stop:id=>ipcRenderer.invoke("mintbot:voice-stop",id),
    subscribe:listener=>{
      const fn=(_event:Electron.IpcRendererEvent, state:Parameters<typeof listener>[0])=>listener(state);
      ipcRenderer.on("mintbot:voice-state",fn);
      return ()=>ipcRenderer.off("mintbot:voice-state",fn);
    },
  },
  onHostUpdate: listener=>{
    const receive=(_event:Electron.IpcRendererEvent,offer:Parameters<typeof listener>[0])=>listener(offer);
    ipcRenderer.on("mibo:host-update-notice",receive);
    return ()=>ipcRenderer.off("mibo:host-update-notice",receive);
  },
  availability:mode=>ipcRenderer.invoke("mintbot:availability",mode),
  configure:({enabled,generation,revision,clear,link})=>ipcRenderer.invoke("mintbot:configure",{enabled,generation,revision,clear,instanceId:link?.instanceId}),
  activity:()=>ipcRenderer.invoke("mintbot:activity"),
  profile: () => ipcRenderer.invoke("mintbot:profile"),
  personaSettings:instanceId=>ipcRenderer.invoke("mintbot:persona-settings",...(instanceId===undefined?[]:[instanceId])),
  previewPersona:(input,id)=>ipcRenderer.invoke("mintbot:preview-persona",input,...(id?[id]:[])),
  savePersonaSettings:(edit,id)=>ipcRenderer.invoke("mintbot:save-persona-settings",edit,...(id?[id]:[])),
  resetPersonalization:id=>ipcRenderer.invoke("mintbot:reset-personalization",id),
  roleSettings: id => ipcRenderer.invoke("mintbot:role-settings",...(id?[id]:[])),
  saveRoleSettings: (role, revision,id) => ipcRenderer.invoke("mintbot:save-role-settings", { role, revision },...(id?[id]:[])),
  unread: () => ipcRenderer.invoke("mintbot:unread"),
  companionState: () => ipcRenderer.invoke("mintbot:companion-state"),
  onCompanionChanged: listener => {
    const handler = (_event: Electron.IpcRendererEvent, state:MintBotCompanionState) => listener(state);
    ipcRenderer.on("mintbot:companion-changed", handler);
    return () => ipcRenderer.removeListener("mintbot:companion-changed", handler);
  },
  petPacks:(request,instanceId)=>ipcRenderer.invoke("mintbot:pet-packs",request,instanceId),
  listTodos:()=>ipcRenderer.invoke("mintbot:list-todos"),
  mutateTodo:(change,instanceId)=>ipcRenderer.invoke("mintbot:mutate-todo",change,...(instanceId?[instanceId]:[])),
  setPinChecklist:change=>ipcRenderer.invoke("mintbot:set-pin-checklist",change),
  setPinCheckItem:change=>ipcRenderer.invoke("mintbot:set-pin-check-item",change),
  setUserReaction: change => ipcRenderer.invoke("mintbot:set-user-reaction",change),
  setPin: change => ipcRenderer.invoke("mintbot:set-pin",change),
  markRead: (generation, replyCount) => ipcRenderer.invoke("mintbot:mark-read", { generation, replyCount }),
  saveAppearance: style => ipcRenderer.invoke("mintbot:save-appearance", {style}),
  saveProfile: (name, preferences) => ipcRenderer.invoke("mintbot:save-profile", { name, preferences }),
  clearHistory: ({generation,revision,link}) => ipcRenderer.invoke("mintbot:configure", { generation, revision, enabled: true, clear: true, instanceId:link?.instanceId }),
  backgroundPersonalization:(instanceId,enabled)=>ipcRenderer.invoke("mintbot:background-personalization",{instanceId,enabled}),
  readMemory: () => ipcRenderer.invoke("mintbot:read-memory"),
  saveMemory: (content, hash) => ipcRenderer.invoke("mintbot:save-memory", { content, hash }),
  onMemoryChanged: listener => desktopApi.memory.onChanged(listener),
  open: (sessionId, settings) => ipcRenderer.invoke("mintbot:open", sessionId, settings),
  openSetupChat: prompt => ipcRenderer.invoke("mintbot:open-setup-chat", prompt),
  onWorkspaceView: listener => {
    const open = () => listener(true), close = () => listener(false);
    const activate=()=>{
      void mintBot.open().then(()=>window.dispatchEvent(new Event(MIBO_COMPANION_ACTIVATE_EVENT)))
        .catch(error=>console.error("[mibo-companion]",error));
    };
    ipcRenderer.on("mintbot:open-view",open).on("mintbot:close-view",close).on("mintbot:companion-activate",activate);
    return () => {ipcRenderer.off("mintbot:open-view",open).off("mintbot:close-view",close).off("mintbot:companion-activate",activate);};
  },
  onOpenSettings: listener => {
    ipcRenderer.on("mintbot:open-settings", listener);
    return () => ipcRenderer.removeListener("mintbot:open-settings", listener);
  },
  onSetupPrompt: callback => {
    const listener = (_event: Electron.IpcRendererEvent, prompt: string) => callback(prompt);
    ipcRenderer.on("mintbot:setup-prompt", listener);
    return () => ipcRenderer.removeListener("mintbot:setup-prompt", listener);
  },
  view: (historyLimit, includePlatform) => ipcRenderer.invoke("mintbot:view", historyLimit, ...(includePlatform ? [true] : [])),
  cachedHistory: (instanceId, historyLimit) => ipcRenderer.invoke("mintbot:cached-history", instanceId, historyLimit),
  models: () => ipcRenderer.invoke("mintbot:models"),
  providers: () => ipcRenderer.invoke("mintbot:providers"),
  importProvider: (instanceId, provider) => ipcRenderer.invoke("mintbot:import-provider",instanceId,provider),
  imageSettings: instanceId => ipcRenderer.invoke("mintbot:image-settings",null,instanceId),
  saveImageSettings: (input,instanceId) => ipcRenderer.invoke("mintbot:save-image-settings",input,instanceId),
  saveProviders: (data, instanceId) => ipcRenderer.invoke("mintbot:save-providers", data, instanceId),
  onProviderSettingsChanged: listener => {
    ipcRenderer.on("mintbot:settings-changed", listener);
    return () => ipcRenderer.removeListener("mintbot:settings-changed", listener);
  },
  onGroupTrafficAlert: callback => {
    const listener=(_event: Electron.IpcRendererEvent, group: import("../shared/mibo-connections").MiBoGroupTraffic) => callback(group);
    ipcRenderer.on("mintbot:group-traffic-alert",listener);
    return () => ipcRenderer.removeListener("mintbot:group-traffic-alert",listener);
  },
  hostConnections: () => ipcRenderer.invoke("mintbot:host-connections"),
  hostGroupResources: input => ipcRenderer.invoke("mintbot:host-group-resources", input),
  saveHostConnection: input => ipcRenderer.invoke("mintbot:save-host-connection", input),
  recognizeConnectionImage: png => ipcRenderer.invoke("mintbot:recognize-connection-image", png),
  clearHostConnectionHistory: input => ipcRenderer.invoke("mintbot:clear-host-connection-history", input),
  beginWeixinLogin: input => ipcRenderer.invoke("mintbot:begin-weixin-login", input),
  submitWeixinLoginPin: input => ipcRenderer.invoke("mintbot:submit-weixin-login-pin", input),
  cancelWeixinLogin: input => ipcRenderer.invoke("mintbot:cancel-weixin-login", input),
  hostWebSettings: () => ipcRenderer.invoke("mintbot:host-web-settings"),
  saveHostWebSettings: data => ipcRenderer.invoke("mintbot:save-host-web-settings", data),
  providerCatalog: provider => ipcRenderer.invoke("mintbot:provider-catalog", provider),
  devices: () => ipcRenderer.invoke("mintbot:devices"),
  deviceSettings: action => ipcRenderer.invoke("mintbot:device-settings", action),
  mobilePairingTarget: () => ipcRenderer.invoke("mintbot:mobile-pairing-target"),
  pendingMobilePairs: () => ipcRenderer.invoke("mintbot:mobile-pairing-pending"),
  acceptMobilePair: requestId => ipcRenderer.invoke("mintbot:mobile-pairing-accept", requestId),
  rejectMobilePair: requestId => ipcRenderer.invoke("mintbot:mobile-pairing-reject", requestId),
  onMobilePairRequest: listener => {
    const request = (_event: Electron.IpcRendererEvent, data: unknown) => listener(data as never);
    const changed = () => listener(undefined);
    ipcRenderer.on("mintbot:mobile-pairing-request", request);
    ipcRenderer.on("mintbot:mobile-pairing-changed", changed);
    return () => {
      ipcRenderer.removeListener("mintbot:mobile-pairing-request", request);
      ipcRenderer.removeListener("mintbot:mobile-pairing-changed", changed);
    };
  },
  onDevicesChanged: listener => {
    ipcRenderer.on("mintbot:devices-changed", listener);
    return () => ipcRenderer.removeListener("mintbot:devices-changed", listener);
  },
  pickAttachments: kind => ipcRenderer.invoke("mintbot:pick-attachments", kind),
  addAttachments: files => ipcRenderer.invoke("mintbot:add-attachments", files),
  attachmentImage: id => ipcRenderer.invoke("mintbot:attachment-image", id),
  sentAttachmentImages: ref => ipcRenderer.invoke("mintbot:sent-attachment-images", ref),
  removeAttachment: id => ipcRenderer.invoke("mintbot:remove-attachment", id),
  send: (text, requestId, source, attachmentIds,boundary) => ipcRenderer.invoke("mintbot:send", { text, requestId, source, attachmentIds,boundary }),
  stopReply: turnId => ipcRenderer.invoke("mintbot:stop-reply", turnId),
  topics: () => ipcRenderer.invoke("mintbot:topics"),
  followUps: () => ipcRenderer.invoke("mintbot:follow-ups"),
  editFollowUp: change => ipcRenderer.invoke("mintbot:follow-up-settings", change),
  topic: (topicId,historyLimit) => ipcRenderer.invoke("mintbot:topic",{topicId,historyLimit}),
  openDelivery: id => ipcRenderer.invoke("mintbot:open-delivery",id),
  browseDelivery: async id => { await ipcRenderer.invoke("mintbot:preview-delivery", id, true); },
  previewDelivery: id => ipcRenderer.invoke("mintbot:preview-delivery",id),
  releaseDeliveryPreview: url => ipcRenderer.invoke("mintbot:release-delivery-preview",url),
  refreshTasks: () => ipcRenderer.invoke("mintbot:refresh-tasks"),
  listTasks: () => ipcRenderer.invoke("mintbot:tasks"),
  sessionDirectory: () => ipcRenderer.invoke("mintbot:session-directory"),
  followSession: (projectId,sessionId) => ipcRenderer.invoke("mintbot:follow-session",{projectId,sessionId}),
  setTaskPaused: (taskId,runId,paused) => ipcRenderer.invoke("mintbot:task-hold",{taskId,runId,paused}),
  taskConversation: (taskId,runId) => ipcRenderer.invoke("mintbot:task-conversation", {taskId,runId}),
  taskInput: (taskId,runId,version,action,text,requestId,answerTo,requiresReport) => ipcRenderer.invoke("mintbot:task-input",{taskId,runId,version,action,text,requestId,answerTo,requiresReport}),
  taskRuns: taskId => ipcRenderer.invoke("mintbot:task-runs", taskId),
  stopResearch: (taskId, runId) => ipcRenderer.invoke("mintbot:stop-task", { taskId, runId }),
  onTasksChanged: listener => {
    ipcRenderer.on("mintbot:tasks-changed", listener);
    return () => ipcRenderer.removeListener("mintbot:tasks-changed", listener);
  },
  onChange: listener => {
    ipcRenderer.on("mintbot:changed", listener);
    return () => ipcRenderer.removeListener("mintbot:changed", listener);
  },
};

const composerDrafts = {
  read: (key: string) => ipcRenderer.invoke("composer-draft:read", key) as Promise<string>,
  save: (key: string, text: string) => ipcRenderer.invoke("composer-draft:save", { key, text }) as Promise<void>,
  move: (from: string, to: string) => ipcRenderer.invoke("composer-draft:move", { from, to }) as Promise<string>,
  readPasted: (key: string) => ipcRenderer.invoke("composer-draft:pasted-read", key) as Promise<import("../shared/pasted-text").PastedTextFile[]>,
  publishPasted: (key:string,ids:string[])=>ipcRenderer.invoke("composer-draft:pasted-publish",{key,ids}) as Promise<void>,
  removePasted: (key: string, ids: string[]) => ipcRenderer.invoke("composer-draft:pasted-remove", { key, ids }) as Promise<void>,
  recoverPasted: (key: string, original: string, pasted: string, start: number, end: number) =>
    ipcRenderer.invoke("composer-draft:pasted-recover", { key, original, pasted, start, end }) as Promise<void>,
};

// The primary workspace retains existing disk drafts. Secondary windows keep MiBo's
// unsent text across reloads in their own sessionStorage, never clearing another draft.
const localDraft = (key:string) => process.argv.includes("--em-secondary-workspace") && /^(?:mibo(?::[0-9a-f-]{36})?|mibo-topic:[0-9a-f-]{36})$/u.test(key);
const draftSlot=(key:string)=>"em.window-draft:"+key;
const workspaceDrafts = {...composerDrafts,
  read:async (key:string)=>localDraft(key)?sessionStorage.getItem(draftSlot(key))??"":composerDrafts.read(key),
  save:async (key:string,text:string)=>{
    if(!localDraft(key))return composerDrafts.save(key,text);
    if(text)sessionStorage.setItem(draftSlot(key),text);else sessionStorage.removeItem(draftSlot(key));
  },
  move:async (from:string,to:string)=>{
    if(!localDraft(from)||!localDraft(to))return composerDrafts.move(from,to);
    const text=sessionStorage.getItem(draftSlot(to))??sessionStorage.getItem(draftSlot(from))??"";
    if(text)sessionStorage.setItem(draftSlot(to),text);
    if(from!==to)sessionStorage.removeItem(draftSlot(from));
    return text;
  },
  recoverPasted:async(key:string,original:string,pasted:string,start:number,end:number)=>{
    if(!localDraft(key))return composerDrafts.recoverPasted(key,original,pasted,start,end);
    const slot=draftSlot(key);sessionStorage.setItem(slot,restorePastedText(sessionStorage.getItem(slot)??"",original,pasted,start,end));
  },
};
const linkBrowser: import("../shared/link-browser").LinkBrowserApi = {
  send: command => ipcRenderer.send("link-browser:command", command),
  subscribe(listener, onFailure) {
    const failed = () => onFailure();
    ipcRenderer.on('link-browser:external-failed', failed);
    const receive = (_event: Electron.IpcRendererEvent, state: import("../shared/link-browser").BrowserState) => listener(state);
    ipcRenderer.on("link-browser:state", receive);
    ipcRenderer.send("link-browser:command", { action: "sync" });
    return () => { ipcRenderer.off("link-browser:state", receive); ipcRenderer.off("link-browser:external-failed", failed); };
  },
};

const desktopApi = {
  workspaceConfirmation: {
    onRequest: (callback: (request: WorkspaceConfirmationRequest) => void) => {
      const listener = (_event: unknown, request: WorkspaceConfirmationRequest) => callback(request);
      ipcRenderer.on(workspaceConfirmationChannels.request, listener);
      return () => ipcRenderer.removeListener(workspaceConfirmationChannels.request, listener);
    },
    onExpired: (callback: (id: string) => void) => {
      const listener = (_event: unknown, id: string) => callback(id);
      ipcRenderer.on(workspaceConfirmationChannels.expired, listener);
      return () => ipcRenderer.removeListener(workspaceConfirmationChannels.expired, listener);
    },
    answer: (id: string, accepted: boolean) => ipcRenderer.invoke(workspaceConfirmationChannels.answer, { id, accepted }) as Promise<boolean>,
  },
  linkBrowser,
  composerDrafts:workspaceDrafts,
  turnFileChanges: {
    list: (project, sessionId) => ipcRenderer.invoke("turn-file-changes:list", { project, sessionId }),
    details: (project, sessionId, id) => ipcRenderer.invoke("turn-file-changes:details", { project, sessionId, id }),
    apply: (project, sessionId, id, action) => ipcRenderer.invoke("turn-file-changes:apply", { project, sessionId, id, action }),
    onChange: listener => {
      const handler = (_event: Electron.IpcRendererEvent, value: { projectPath: string; sessionId: string; filePaths?: string[] }) => listener(value.projectPath, value.sessionId, value.filePaths);
      ipcRenderer.on("turn-file-changes:changed", handler);
      return () => ipcRenderer.removeListener("turn-file-changes:changed", handler);
    },
    onError: listener => {
      const handler = (_event: Electron.IpcRendererEvent, value: { projectPath: string; sessionId: string }) => listener(value.projectPath, value.sessionId);
      ipcRenderer.on("turn-file-changes:error", handler);
      return () => ipcRenderer.removeListener("turn-file-changes:error", handler);
    },
  } satisfies import("../shared/turn-file-changes").TurnFileChangesApi,
  assets: {
    preview: (project, target, interactive, at, projectPage) => ipcRenderer.invoke("assets:preview", project, target, interactive, at, projectPage),
    savePageState: (project,url,raw) => ipcRenderer.invoke("assets:save-page-state",project,url,raw),
    pageContext: (project,target,at) => ipcRenderer.invoke("assets:page-context",project,target,at),
    copyInlineImage: (project,url) => ipcRenderer.invoke("assets:copy-inline-image",project,url),
    diagram: source => ipcRenderer.invoke("assets:diagram",source),
    release: url => ipcRenderer.invoke("assets:release", url),
    openers: (project,target) => ipcRenderer.invoke("assets:openers",project,target),
    act: (project, target, action, application) => ipcRenderer.invoke("assets:act", project, target, action, application),
    list: (project, session) => ipcRenderer.invoke("assets:list", project, session),
    timeline: (project,sid) => ipcRenderer.invoke("assets:timeline", project, sid),
    versions: (project, id) => ipcRenderer.invoke("assets:versions", project, id),
    referencePath: (project, target) => ipcRenderer.invoke("assets:reference-path", project, target),
    archive: (project, target) => ipcRenderer.invoke("assets:archive", project, target),
    onChange: callback => {
      const handler = (_event: Electron.IpcRendererEvent, project: string) => callback(project);
      ipcRenderer.on("assets:changed", handler);
      return () => ipcRenderer.removeListener("assets:changed", handler);
    },
  } satisfies import("../shared/chat-assets").ChatAssetAPI,
  platform: process.platform,
  window: {
    openProject: (projectId: string, sessionId?: string, init?: boolean) => ipcRenderer.invoke("window:open-project", { projectId, sessionId, init }),
    newWindow: () => ipcRenderer.invoke("window:new"),
  },
  dialog: {
    openDirectory: () => ipcRenderer.invoke("dialog:openDirectory"),
  },
  project: {
    list: () => ipcRenderer.invoke("project:list"),
    create: (opts: { name: string; path: string; directoryName?: string; kind?: "blank" }) => ipcRenderer.invoke("project:create", opts),
    checkDir: (dir: string, name: string, projectName?: string) => ipcRenderer.invoke("project:check-dir", { dir, name, projectName }) as Promise<{
      conflict: boolean; resumeProject?: { id: string; path: string; directoryName: string };
    }>,
    openedInWindows: () => ipcRenderer.invoke("project:opened-in-windows") as Promise<string[]>,
    delete: (id: string) => ipcRenderer.invoke("project:delete", { id }),
    get: (id: string) => ipcRenderer.invoke("project:get", { id }),
    update: (id: string, patch: { name?: string; path?: string }) => ipcRenderer.invoke("project:update", { id, patch }),
    relocate: (id: string) => ipcRenderer.invoke("project:relocate", { id }),
    import: (dirPath: string) => ipcRenderer.invoke("project:import", { dirPath }),
    renameExec: (oldPath: string, newName: string) => ipcRenderer.invoke("project:rename-exec", { oldPath, newName }) as Promise<{ ok: boolean; error?: string }>,
    saveProfile: (projectPath: string, platformSpec: string, visualSelection?: import("../shared/visual-design/spec").VisualSelection) => ipcRenderer.invoke("project:saveProfile", { projectPath, platformSpec, visualSelection }),
  },
  file: {
    readTree: (dirPath: string, request?: import("../shared/project-files").ProjectDirectoryRequest) =>
      ipcRenderer.invoke("file:readTree", { dirPath, request }),
    releaseTreeCursor: (cursor: string) => ipcRenderer.invoke("file:releaseTreeCursor", { cursor }),
    inspectProjectFile: (filePath: string) => ipcRenderer.invoke("file:inspectProjectFile", { filePath }),
    openProjectMedia: (filePath: string) => ipcRenderer.invoke("file:openProjectMedia", { filePath }),
    openProjectPage: (filePath: string) => ipcRenderer.invoke("file:openProjectPage", { filePath }),
    readContent: (filePath: string, textOnly?: boolean) => ipcRenderer.invoke("file:readContent", { filePath, textOnly }),
    writeContent: (filePath: string, content: string, expectedHash: string) =>
      ipcRenderer.invoke("file:writeContent", { filePath, content, expectedHash }),
    createFile: (filePath: string, content?: string) =>
      ipcRenderer.invoke("file:createFile", { filePath, content: content ?? "" }),
    createFolder: (dirPath: string) =>
      ipcRenderer.invoke("file:createFolder", { dirPath }),
    saveUpload: (name: string, data: Uint8Array) => ipcRenderer.invoke("file:saveUpload", { name, data: Array.from(data) }) as Promise<{ path: string; dataUrl: string }>,
    savePastedText: (text: string, key?: string) => ipcRenderer.invoke("file:savePastedText", key ? { text, key } : text) as Promise<import("../shared/pasted-text").PastedTextFile>,
    readPastedText: (path: string) => ipcRenderer.invoke("file:pastedText", path, "read") as Promise<string>,
    savePastedTextAs: (path: string) => ipcRenderer.invoke("file:pastedText", path, "save") as Promise<boolean>,
    readUpload: (filePath: string) => ipcRenderer.invoke("file:readUpload", { filePath }) as Promise<string | null>,
    readImage: (filePath: string) => ipcRenderer.invoke("file:readImage", { filePath }) as Promise<string | null>,
  },
  todos: {
    list: (projectPath: string) => ipcRenderer.invoke("todos:list", { projectPath }),
    add: (projectPath: string, title: string, note?: string) => ipcRenderer.invoke("todos:add", { projectPath, title, note }),
    update: (projectPath: string, id: number, title?: string, note?: string) =>
      ipcRenderer.invoke("todos:update", { projectPath, id, title, note }),
    toggle: (projectPath: string, id: number) => ipcRenderer.invoke("todos:toggle", { projectPath, id }),
    remove: (projectPath: string, id: number) => ipcRenderer.invoke("todos:remove", { projectPath, id }),
    onChanged: (callback: (data: { projectPath: string }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: { projectPath: string }) => callback(data);
      ipcRenderer.on("todos:changed", handler);
      return () => ipcRenderer.removeListener("todos:changed", handler);
    },
  },
  git: {
    detect: () => ipcRenderer.invoke("git:detect"),
  },
  nodeRuntime: {
    detect: () => ipcRenderer.invoke("node:detect"),
  },
  env: {
    state: () => ipcRenderer.invoke("env:state"),
    probe: () => ipcRenderer.invoke("env:probe"),
    retest: () => ipcRenderer.invoke("env:retest"),
    install: (ids: string[]) => ipcRenderer.invoke("env:install", { ids }),
    fixUserns: () => ipcRenderer.invoke("env:fixUserns"),
    cancel: () => ipcRenderer.invoke("env:cancel"),
    onChanged: (callback: (state: import("../shared/environment").EnvironmentState) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, state: import("../shared/environment").EnvironmentState) => callback(state);
      ipcRenderer.on("env:changed", handler);
      return () => { ipcRenderer.removeListener("env:changed", handler); };
    },
  },
  memory: {
    readDocument: (scope?: import("../shared/memory").MemoryDocumentScope) => ipcRenderer.invoke("memory:read-document", scope),
    saveDocument: (content: string, hash: string, scope?: import("../shared/memory").MemoryDocumentScope) =>
      ipcRenderer.invoke("memory:save-document", { content, hash, ...(scope ? { scope } : {}) }),
    onChanged: (callback: (settings?: import("../shared/memory").MemorySettings, session?: { sessionId: string; mode: import("../shared/memory").MemoryMode }) => void) => { const handler = (_event: Electron.IpcRendererEvent, payload: { settings?: import("../shared/memory").MemorySettings; session?: { sessionId: string; mode: import("../shared/memory").MemoryMode } }) => callback(payload?.settings,payload?.session); ipcRenderer.on("memory:changed", handler); return () => ipcRenderer.removeListener("memory:changed", handler); },
    state: () => ipcRenderer.invoke("memory:state"),
    configure: (patch: Parameters<import("../shared/memory").MemoryApi["configure"]>[0]) => ipcRenderer.invoke("memory:configure", patch),
    sessionMode: (sessionId: string, mode?: import("../shared/memory").MemoryMode) => ipcRenderer.invoke("memory:session-mode", { sessionId, mode }),
  } satisfies import("../shared/memory").MemoryApi,
  scheduledTasks: {
    list: () => ipcRenderer.invoke("schedule:list"),
    options: () => ipcRenderer.invoke("schedule:options"),
    update: change => ipcRenderer.invoke("schedule:update", change),
    reviews: sessionId => ipcRenderer.invoke("schedule:reviews", sessionId),
    decideReview: (sessionId, id, approved) => ipcRenderer.invoke("schedule:decide-review", { sessionId, id, approved }),
    onReviewsChanged: listener => {
      const handler = (_event: Electron.IpcRendererEvent, data: { sessionId: string }) => listener(data.sessionId);
      ipcRenderer.on("schedule:reviews-changed", handler);
      return () => ipcRenderer.removeListener("schedule:reviews-changed", handler);
    },
    onChanged: listener => {
      const handler = () => listener();
      ipcRenderer.on("schedule:changed", handler);
      return () => ipcRenderer.removeListener("schedule:changed", handler);
    },
    onNotice: listener => {
      const handler = (_event: Electron.IpcRendererEvent, notice: { title: string; body: string }) => listener(notice);
      ipcRenderer.on("schedule:notice", handler);
      return () => ipcRenderer.removeListener("schedule:notice", handler);
    },
  } satisfies import("../shared/scheduled-tasks").ScheduledTaskApi,
  conv: {
    onCreated: (callback: (data: {projectPath:string;sessionId:string}) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: {projectPath:string;sessionId:string}) => callback(data);
      ipcRenderer.on("conv:session-created",handler);
      return () => ipcRenderer.removeListener("conv:session-created",handler);
    },
    list: (projectPath: string) => ipcRenderer.invoke("conv:list", { projectPath }),
    listDesign: (projectPath: string) => ipcRenderer.invoke("conv:listDesign", { projectPath }) as Promise<Array<{ sessionId: string; title: string; createdAt: number; updatedAt: number; pinnedAt?: number; archivedAt?: number }>>,
    get: (id: string, projectPath: string) => ipcRenderer.invoke("conv:get", { id, projectPath }),
    messages: (id: string, projectPath: string) => ipcRenderer.invoke("conv:messages", { id, projectPath }),
    rename: (id: string, title: string, projectPath: string) => ipcRenderer.invoke("conv:rename", { id, title, projectPath }),
    designSessions: () => ipcRenderer.invoke("conv:design-sessions") as Promise<string[]>,
    delete: (id: string, projectPath: string) => ipcRenderer.invoke("conv:delete", { id, projectPath }),
    togglePin: (id: string) => ipcRenderer.invoke("conv:togglePin", { id }),
    archiveSession: (sessionId: string) => ipcRenderer.invoke("conv:archiveSession", { sessionId }),
    unarchiveSession: (sessionId: string) => ipcRenderer.invoke("conv:unarchiveSession", { sessionId }),
  },
  pin: {
    reply:(sessionId:string,projectPath:string,entryId:string,visibleText:string,excerpt?:string)=>ipcRenderer.invoke("pin:reply",{sessionId,projectPath,entryId,visibleText,excerpt}) as Promise<{id:string;alreadyPinned:boolean}>,
    remove:(sessionId:string,pinId:string)=>ipcRenderer.invoke("pin:remove",{sessionId,pinId}) as Promise<void>,
    check: (sessionId:string,pinId:string,itemId:string,checked:boolean)=>ipcRenderer.invoke("pin:check",{sessionId,pinId,itemId,checked}) as Promise<{changed:boolean;checklist:import("../shared/pin-checklist").PinChecklist}|void>,
    onChanged: (fn:(sessionId:string)=>void)=>{const cb=(_e:unknown,sid:string)=>fn(sid);ipcRenderer.on("pin:changed",cb);return ()=>{ipcRenderer.removeListener("pin:changed",cb);};},
    get: (sessionId: string) => ipcRenderer.invoke("pin:get", { sessionId }) as Promise<Array<{ id: string; content: string; title: string; x: number; y: number; width?: number; height?: number; colorIdx?: number; minimized?: boolean; edge?: "left" | "right"; createdAt: number }>>,
    set: (sessionId: string, pins: Array<{ id: string; content: string; title: string; x: number; y: number; width?: number; height?: number; colorIdx?: number; minimized?: boolean; edge?: "left" | "right"; createdAt: number }>) => ipcRenderer.invoke("pin:set", { sessionId, pins }),
  },
  win: {
    onInputEditMenu: (fn:(menu:import("../shared/input-edit-menu").InputEditMenuRequest)=>void)=>{
      const listener=(_event:unknown,request:import("../shared/input-edit-menu").InputEditMenuRequest)=>fn(request);
      ipcRenderer.on("win:input-edit-menu",listener);
      return ()=>ipcRenderer.removeListener("win:input-edit-menu",listener);
    },
    inputEditAction:(id:string,action?:import("../shared/input-edit-menu").InputEditAction)=>ipcRenderer.invoke("win:input-edit-action",id,action) as Promise<boolean>,
    trayReady:(ready:boolean)=>ipcRenderer.invoke("win:tray-ready",ready) as Promise<void>,
    respondToTray:(response:import("../shared/window-tray").TrayCloseResponse)=>ipcRenderer.invoke("win:tray-respond",response) as Promise<void>,
    onTrayPrompt:(callback:(request:import("../shared/window-tray").TrayCloseRequest)=>void)=>{
      const listener=(_event:unknown,request:import("../shared/window-tray").TrayCloseRequest)=>callback(request);
      ipcRenderer.on("win:tray-prompt",listener);
      return ()=>ipcRenderer.removeListener("win:tray-prompt",listener);
    },
    minimize: () => ipcRenderer.invoke("win:minimize"),
    maximize: () => ipcRenderer.invoke("win:maximize"),
    close: () => ipcRenderer.invoke("win:close"),
    isMaximized: () => ipcRenderer.invoke("win:isMaximized") as Promise<boolean>,
    onMaximizedChanged: (callback: (maximized: boolean) => void) => {
      const listener = (_e: unknown, maximized: boolean) => callback(maximized);
      ipcRenderer.on("win:maximized-changed", listener);
      return () => ipcRenderer.removeListener("win:maximized-changed", listener);
    },
  },
  sessionCache: {
    read: (sessionId: string) => ipcRenderer.invoke("session-cache:read", { sessionId }),
    write: (sessionId: string, data: Record<string, unknown>) => ipcRenderer.invoke("session-cache:write", { sessionId, data }),
    delete: (sessionId: string) => ipcRenderer.invoke("session-cache:delete", { sessionId }),
  },
  settings: {
    onCloseToTrayNoticeChanged: (callback: (dismissed: boolean) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, dismissed: boolean) => callback(dismissed);
      ipcRenderer.on("settings:closeToTrayNoticeChanged", handler);
      return () => ipcRenderer.removeListener("settings:closeToTrayNoticeChanged", handler);
    },
    getUiLanguage: () => ipcRenderer.invoke("settings:getUiLanguage") as Promise<UiLanguageState>,
    onUiLanguageChanged: (callback: (state: UiLanguageState) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, state: UiLanguageState) => callback(state);
      ipcRenderer.on("settings:uiLanguageChanged", handler);
      return () => ipcRenderer.removeListener("settings:uiLanguageChanged", handler);
    },
    piImport: (input: { sourceDir?: string; apply?: boolean; probe?: boolean } = {}) => ipcRenderer.invoke("settings:piImport", input),
    get: () => ipcRenderer.invoke("settings:get"),
    webAccess: {
      get: () => ipcRenderer.invoke("settings:web-access"),
      update: (change) => ipcRenderer.invoke("settings:web-access-update", change),
      canReuseDeepSeekKey: () => ipcRenderer.invoke("settings:web-access-can-reuse-deepseek-key"),
      useDeepSeekKey: () => ipcRenderer.invoke("settings:web-access-use-deepseek-key"),
    } satisfies import("../shared/web-access").WebAccessApi,
    /** 原生设置（供应商/模型/思考等级）首次投影完整后触发一次：首屏那次 settings:get 是降级视图。 */
    onNativeReady: (callback: () => void) => {
      const handler = () => callback();
      ipcRenderer.on("settings:nativeReady", handler);
      return () => ipcRenderer.removeListener("settings:nativeReady", handler);
    },
    set: (key: string, value: unknown) => ipcRenderer.invoke("settings:set", { key, value }),
    setLastProject: (projectId: string) => ipcRenderer.invoke("settings:set-last-project", { projectId }),
    testProvider: (input: { baseUrl: string; apiKey: string; model?: string; apiType?: string; verifyKey?: boolean }) => ipcRenderer.invoke("settings:testProvider", input),
    fetchBalance: () => ipcRenderer.invoke("settings:fetchBalance") as Promise<{ balance_infos?: { currency: string; total_balance: string; granted_balance: string }[] } | null>,
  },
  voiceInput: {
    revealKey: () => ipcRenderer.invoke("settings:voice-input-reveal-key"),
    configured: () => ipcRenderer.invoke("settings:voice-input-configured"),
    canReuseDeepSeekKey: () => ipcRenderer.invoke("settings:voice-input-can-reuse-deepseek-key"),
    useDeepSeekKey: () => ipcRenderer.invoke("settings:voice-input-use-deepseek-key"),
    saveKey: (key: string) => ipcRenderer.invoke("settings:voice-input-save-key", key),
    onConfigured: (callback: (configured: boolean) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, configured: boolean) => callback(configured);
      ipcRenderer.on("settings:voice-input-changed", handler);
      return () => ipcRenderer.removeListener("settings:voice-input-changed", handler);
    },
    setHoldShortcutActive: (enabled: boolean) => ipcRenderer.invoke("voice-input:hold-shortcut-active", enabled) as Promise<void>,
    onHoldShortcut: (callback: (event: import("../shared/voice-input").VoiceHoldShortcut) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, action: import("../shared/voice-input").VoiceHoldShortcut) => callback(action);
      ipcRenderer.on("voice-input:hold-shortcut", handler);
      return () => ipcRenderer.removeListener("voice-input:hold-shortcut", handler);
    },
    transcribe: (requestId: string, audio: ArrayBuffer) => ipcRenderer.invoke("voice-input:transcribe", requestId, audio),
    cancel: (requestId: string) => ipcRenderer.invoke("voice-input:cancel", requestId),
  } satisfies import("../shared/voice-input").VoiceInputApi,
  // 供应商账号登录（OAuth）：凭据落盘与刷新在 SDK，这里只驱动流程与查状态
  provider: {
    authStatus: (providerIds?: string[]) =>
      ipcRenderer.invoke("provider:authStatus", { providerIds }) as Promise<Array<{
        providerId: string; name: string; supportsOAuth: boolean;
        type: "api_key" | "oauth" | null; hasCredential: boolean; source?: string;
      }>>,
    authLogin: (providerId: string, requestId: string) =>
      ipcRenderer.invoke("provider:authLogin", { providerId, requestId }) as Promise<{ ok: boolean; canceled?: boolean; error?: string }>,
    authLogout: (providerId: string) =>
      ipcRenderer.invoke("provider:authLogout", { providerId }) as Promise<{ ok: boolean; error?: string }>,
    authInput: (requestId: string, value: string) =>
      ipcRenderer.invoke("provider:authInput", { requestId, value }) as Promise<boolean>,
    authCancel: (requestId: string) =>
      ipcRenderer.invoke("provider:authCancel", { requestId }) as Promise<boolean>,
    openAuthUrl: (url: string) => ipcRenderer.invoke("provider:authOpenUrl", { url }) as Promise<boolean>,
    readClipboard: () => ipcRenderer.invoke("provider:authClipboard") as Promise<string>,
    watchUsage: () => ipcRenderer.send("provider:watchUsage"),
    onUsageChanged: (callback: (id: string, result: import("../shared/provider-usage").AccountUsageResult) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, ...args: Parameters<typeof callback>) => callback(...args);
      ipcRenderer.on("provider:usageChanged", listener);
      return () => ipcRenderer.removeListener("provider:usageChanged", listener);
    },
    usage: (providerId: string, force = false, cachedOnly = false) => ipcRenderer.invoke("provider:usage", {providerId,force,cachedOnly}) as Promise<import("../shared/provider-usage").AccountUsageResult>,
    codexQuota: (force = false) =>
      ipcRenderer.invoke("provider:codexQuota", { force }) as Promise<
        | { ok: true; quota: unknown }
        | { ok: false; reason: "no-credential" | "reauth" | "network" | "unsupported" }
      >,
    codexConsumeReset: (creditId?: string) =>
      ipcRenderer.invoke("provider:codexConsumeReset", { creditId }) as Promise<
        { code: "reset" | "nothing_to_reset" | "no_credit" | "already_redeemed" | "error"; windowsReset?: number; error?: string }
      >,
    onAuthEvent: (callback: (data: { requestId: string; providerId: string; event: unknown }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: { requestId: string; providerId: string; event: unknown }) => callback(data);
      ipcRenderer.on("provider:authEvent", handler);
      return () => ipcRenderer.removeListener("provider:authEvent", handler);
    },
  },
  mintRules: {
    read: () => ipcRenderer.invoke("mint-rules:read"),
    preview: source => ipcRenderer.invoke("mint-rules:preview", source),
    save: (content, revision) => ipcRenderer.invoke("mint-rules:save", content, revision),
    session: sessionId => ipcRenderer.invoke("mint-rules:session", sessionId),
  } satisfies import("../shared/mint-rules").MintRulesApi,
  conversation: {
    get: (): Promise<ConversationConfig> => ipcRenderer.invoke("conversation:config"),
    getModes: (sessionId: string, legacyDesigner?: boolean, created?:boolean): Promise<string[]> => ipcRenderer.invoke("conversation:modes", { sessionId, legacyDesigner, created }),
    saveMain: (input: MainChatProfile, revision?: string): Promise<ConversationConfig> => ipcRenderer.invoke("conversation:save-main", { input, revision }),
    restoreMain: (revision?: string): Promise<ConversationConfig> => ipcRenderer.invoke("conversation:restore-main", { revision }),
    saveMode: (input: Omit<CollaborationMode, "id" | "builtin"> & { id?: string }): Promise<ConversationConfig> => ipcRenderer.invoke("conversation:save-mode", { input }),
    deleteMode: (id: string, revision?: string): Promise<ConversationConfig> => ipcRenderer.invoke("conversation:delete-mode", { id, revision }),
    restoreMode: (id: string, revision?: string): Promise<ConversationConfig> => ipcRenderer.invoke("conversation:restore-mode", { id, revision }),
    onChanged: (callback: (config: ConversationConfig) => void) => {
      const listener = (_event: unknown, config: ConversationConfig) => callback(config);
      ipcRenderer.on("conversation:changed", listener);
      return () => ipcRenderer.removeListener("conversation:changed", listener);
    },
  },
  task: {
    read: (projectPath: string) => ipcRenderer.invoke("task:read", { projectPath }),
    listSubagents: (sessionId: string) => ipcRenderer.invoke("task:list-subagents", { sessionId }),
    getSubagentHistory: (sessionId: string, id: string) => ipcRenderer.invoke("task:get-subagent-history", { sessionId, id }),
    followUpSubagent: (sessionId: string, id: string, text: string, files?: import("../shared/subagent-history").SubagentUpload[], delivery?: "steer" | "followUp") => ipcRenderer.invoke("task:follow-up-subagent", { sessionId, id, text, files, delivery }),
    stopSubagentFollowUp: (sessionId: string, id: string) => ipcRenderer.invoke("task:stop-subagent-follow-up", { sessionId, id }),
    getSubagentMessages: (sessionFile: string) =>
      ipcRenderer.invoke("task:get-subagent-messages", { sessionFile }),
  },
  shell: {
    exec: (projectPath: string, command: string) => ipcRenderer.invoke("shell:exec", { projectPath, command }),
    onStdout: (callback: (data: { line: string }) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, data: { line: string }) => callback(data);
      ipcRenderer.on("shell:stdout", handler);
      return () => ipcRenderer.removeListener("shell:stdout", handler);
    },
    onStderr: (callback: (data: { line: string }) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, data: { line: string }) => callback(data);
      ipcRenderer.on("shell:stderr", handler);
      return () => ipcRenderer.removeListener("shell:stderr", handler);
    },
    readLog: (logPath: string) => ipcRenderer.invoke("shell:read-log", { logPath }),
    revealInFolder: (filePath: string) => ipcRenderer.invoke("shell:reveal-in-folder", { logPath: filePath }),
  },
  skill: {
    list: (projectPath?: string) => ipcRenderer.invoke("skill:list", { projectPath }),
    import: (source: string, name?: string, overwrite?: boolean) => ipcRenderer.invoke("skill:import", { source, name, overwrite }) as Promise<{ ok: boolean; error?: string; name?: string; path?: string }>,

    get: (skillPath: string) => ipcRenderer.invoke("skill:get", { skillPath }),
    toggle: (name: string, enabled: boolean) => ipcRenderer.invoke("skill:toggle", { name, enabled }),
    createManaged: (name: string, description: string, body: string, projectPath?: string) =>
      ipcRenderer.invoke("skill:createManaged", { name, description, body, projectPath }),
    updateManaged: (name: string, description?: string, body?: string) =>
      ipcRenderer.invoke("skill:updateManaged", { name, description, body }),
    deleteManaged: (name: string) => ipcRenderer.invoke("skill:deleteManaged", { name }),
    delete: (skillPath: string, projectPath?: string) => ipcRenderer.invoke("skill:delete", { skillPath, projectPath }),
    getStats: () => ipcRenderer.invoke("skill:getStats"),
  },
  piExtension: {
    list: (projectPath?: string) => ipcRenderer.invoke("pi-extension:list", { projectPath }),
    approve: (id: string, fingerprint: string, enabled: boolean, projectPath?: string) =>
      ipcRenderer.invoke("pi-extension:approve", { id, fingerprint, enabled, projectPath }),
    reveal: (id: string, projectPath?: string) => ipcRenderer.invoke("pi-extension:reveal", { id, projectPath }),
    onError: (callback: (error: { extensionPath: string; event: string; error: string }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, error: { extensionPath: string; event: string; error: string }) => callback(error);
      ipcRenderer.on("pi-extension:error", handler);
      return () => ipcRenderer.removeListener("pi-extension:error", handler);
    },
    onPrompt: (callback: (request: { id: string; kind: "select" | "confirm" | "input"; title: string; message?: string; options?: string[] }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, request: { id: string; kind: "select" | "confirm" | "input"; title: string; message?: string; options?: string[] }) => callback(request);
      ipcRenderer.on("pi-extension:prompt", handler);
      return () => ipcRenderer.removeListener("pi-extension:prompt", handler);
    },
    onPromptExpired: (callback: (id: string) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: { id: string }) => callback(data.id);
      ipcRenderer.on("pi-extension:prompt-expired", handler);
      return () => ipcRenderer.removeListener("pi-extension:prompt-expired", handler);
    },
    answerPrompt: (id: string, value?: string | boolean) => ipcRenderer.invoke("pi-extension:prompt-answer", { id, value }),
    onNotice: (callback: (notice: { message: string; type: "info" | "warning" | "error" }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, notice: { message: string; type: "info" | "warning" | "error" }) => callback(notice);
      ipcRenderer.on("pi-extension:notice", handler);
      return () => ipcRenderer.removeListener("pi-extension:notice", handler);
    },
  },
  mcp: {
    list: (projectPath?: string) => ipcRenderer.invoke("mcp:list", { projectPath }),
    toggle: (name: string, enabled: boolean) => ipcRenderer.invoke("mcp:toggle", { name, enabled }),
    requiredKeys: () => ipcRenderer.invoke("mcp:requiredKeys") as Promise<Record<string, Record<string, string>>>,
    // 配置管理：增删改 + 测试 + 状态 + 重试 + 项目级审批
    save: (name: string, cfg: McpServerConfig, scope?: "user" | "project" | "project-compat", projectPath?: string) =>
      ipcRenderer.invoke("mcp:save", { name, cfg, scope, projectPath }) as Promise<{ ok: boolean; error?: string; overwritten?: boolean }>,
    delete: (name: string, scope?: "user" | "project" | "project-compat", projectPath?: string) =>
      ipcRenderer.invoke("mcp:delete", { name, scope, projectPath }) as Promise<{ ok: boolean; error?: string }>,
    get: (name: string, scope?: "user" | "project" | "project-compat", projectPath?: string) =>
      ipcRenderer.invoke("mcp:get", { name, scope, projectPath }) as Promise<McpServerConfig | null>,
    configPath: () => ipcRenderer.invoke("mcp:configPath") as Promise<string>,
    status: (projectPath?: string) => ipcRenderer.invoke("mcp:status", { projectPath }) as Promise<Array<{ name: string; state: "connected" | "connecting" | "failed" | "disabled" | "pending" | "idle" | "disconnected" | "needs-auth" | "closed"; toolCount?: number; error?: string }>>,
    test: (cfg: McpServerConfig, projectPath?: string) => ipcRenderer.invoke("mcp:test", { cfg, projectPath }) as Promise<{ ok: boolean; error?: string; toolCount?: number }>,
    login: (name: string, projectPath?: string) => ipcRenderer.invoke("mcp:login", { name, projectPath }) as Promise<{ ok: boolean; error?: string }>,
    logout: (name: string, projectPath?: string) => ipcRenderer.invoke("mcp:logout", { name, projectPath }) as Promise<{ ok: boolean; error?: string }>,
    retry: (name: string, projectPath?: string) => ipcRenderer.invoke("mcp:retry", { name, projectPath }) as Promise<{ ok: boolean; error?: string }>,
    approve: (name: string, projectPath: string) => ipcRenderer.invoke("mcp:approve", { name, projectPath }) as Promise<void>,
    importText: (text: string) => ipcRenderer.invoke("mcp:importText", { text }) as Promise<{ ok: boolean; error?: string; message?: string; notes?: string[] }>,
  },
  upload: {
    stats: (sortBy?: "time" | "size") => ipcRenderer.invoke("upload:stats", { sortBy }),
    clean: (filenames: string[]) => ipcRenderer.invoke("upload:clean", { filenames }),
    cleanAll: () => ipcRenderer.invoke("upload:cleanAll"),
    openDir: () => ipcRenderer.invoke("upload:openDir"),
  },
  issue: {
    list: (projectPath: string) => ipcRenderer.invoke("issue:list", { projectPath }),
    add: (projectPath: string, title: string, module: string) => ipcRenderer.invoke("issue:add", { projectPath, title, module }),
    setStatus: (projectPath: string, id: string, status: string) => ipcRenderer.invoke("issue:set-status", { projectPath, id, status }),
    update: (projectPath: string, id: string, patch: { title?: string; module?: string }) => ipcRenderer.invoke("issue:update", { projectPath, id, patch }),
    delete: (projectPath: string, id: string) => ipcRenderer.invoke("issue:delete", { projectPath, id }),
  },
  process: {
    detect: (projectPath: string) => ipcRenderer.invoke("process:detect", { projectPath }),
    saveRunJson: (projectPath: string, runnables: unknown[]) => ipcRenderer.invoke("process:save-run-json", { projectPath, runnables }),
    askRepair: (projectPath: string, summary: string) => ipcRenderer.invoke("process:ask-repair", { projectPath, summary }) as Promise<boolean>,
    start: (projectPath: string, commandId: string, port?: number) => ipcRenderer.invoke("process:start", { projectPath, commandId, port }),
    stop: (commandId: string, projectPath?: string) => ipcRenderer.invoke("process:stop", { commandId, projectPath }),
    restart: (projectPath: string, commandId: string) => ipcRenderer.invoke("process:restart", { projectPath, commandId }),
    status: (commandId: string, projectPath?: string) => ipcRenderer.invoke("process:status", { commandId, projectPath }),
    runningIds: (projectPath?: string) => ipcRenderer.invoke("process:running-ids", { projectPath }),
    checkPort: (port: number) => ipcRenderer.invoke("process:checkPort", { port }),
    killPort: (port: number) => ipcRenderer.invoke("process:killPort", { port }),
    onOutput: (callback: (data: { commandId: string; line: string; stream: string; projectPath?: string }) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, data: { commandId: string; line: string; stream: string; projectPath?: string }) => callback(data);
      ipcRenderer.on("process:output", handler);
      return () => ipcRenderer.removeListener("process:output", handler);
    },
    onStatusChanged: (callback: (data: { commandId: string; running: boolean; ready?: boolean; projectPath?: string; starting?: boolean; previewUrl?: string }) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, data: { commandId: string; running: boolean; ready?: boolean; projectPath?: string; starting?: boolean; previewUrl?: string }) => callback(data);
      ipcRenderer.on("process:status-changed", handler);
      return () => ipcRenderer.removeListener("process:status-changed", handler);
    },
    onRunJsonChanged: (callback: () => void) => {
      const handler = () => callback();
      ipcRenderer.on("process:run-json-changed", handler);
      return () => ipcRenderer.removeListener("process:run-json-changed", handler);
    },
  },
  app: {
    icon: {
      get: () => ipcRenderer.invoke("app:icon-get") as Promise<import("../shared/desktop-app-icon").DesktopAppIconState>,
      set: (change: boolean | import("../shared/desktop-app-icon").DesktopAppIconChange) => ipcRenderer.invoke("app:icon-set", change) as Promise<import("../shared/desktop-app-icon").DesktopAppIconState>,
      onChange: (listener: (state: import("../shared/desktop-app-icon").DesktopAppIconState) => void) => {
        const notify = (_: Electron.IpcRendererEvent, state: import("../shared/desktop-app-icon").DesktopAppIconState) => listener(state);
        ipcRenderer.on("app:icon-changed", notify);
        return () => ipcRenderer.off("app:icon-changed", notify);
      },
    },
    browserCacheSummary: () => ipcRenderer.invoke("app:browser-cache-summary") as Promise<import("../shared/cache-maintenance").BrowserCacheSummary | null>,
    clearBrowserCache: () => ipcRenderer.invoke("app:clear-browser-cache") as Promise<import("../shared/cache-maintenance").BrowserCacheSummary>,
    getVersion: () => ipcRenderer.invoke("app:get-version") as Promise<string>,
    checkUpdate: () => ipcRenderer.invoke("app:check-update") as Promise<boolean>,
    installUpdate: () => ipcRenderer.invoke("app:install-update") as Promise<boolean>,
    hasUpdate: () => ipcRenderer.invoke("app:has-update") as Promise<{ hasUpdate: boolean; version: string | null }>,
    clearUpdateCache: () => ipcRenderer.invoke("app:clear-update-cache") as Promise<{ cleaned: string[]; errors: string[] }>,
    onUpdateCacheChanged: (callback:()=>void) => {
      const listener=()=>callback();
      ipcRenderer.on("app:update-cache-changed",listener);
      return ()=>ipcRenderer.off("app:update-cache-changed",listener);
    },
    updateCacheSummary: () => ipcRenderer.invoke("app:update-cache-summary") as Promise<import("../shared/update-cache").UpdateCacheSummary>,
    updateCacheSize: () => ipcRenderer.invoke("app:update-cache-size") as Promise<number>,
    openUpdateCache: () => ipcRenderer.invoke("app:open-update-cache"),
    // 更新状态广播。errorMessage / errorPhase 仅在 status === "error" 时有值，
    // errorPhase 区分失败发生在检测阶段还是下载阶段（主进程按是否已进过下载阶段判定）
    onUpdateStatus: (callback: (data: { status: string; version?: string; percent?: number; transferred?: number; totalSize?: number; errorMessage?: string; errorPhase?: "check" | "download" }) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, data: { status: string; version?: string; percent?: number; transferred?: number; totalSize?: number; errorMessage?: string; errorPhase?: "check" | "download" }) =>
        callback(data);
      ipcRenderer.on("app:update-status", handler);
      return () => ipcRenderer.removeListener("app:update-status", handler);
    },
  },
  tab: {
    save: (data: unknown) => ipcRenderer.invoke("tab:save", data),
    restore: () => ipcRenderer.invoke("tab:restore") as Promise<{ tabs: Array<{ id: string; type: string; title: string; titleKey?: string; filePath?: string; sessionId?: string; isDesigner?: boolean; mdView?: "preview" | "source" }>; activeTabId: string | null } | null>,
  },
  agent: {
    prepareSandboxDraft: (input: { projectPath: string; tabId: string; token: string; sessionId?: string; mode: "standard" | "readonly" | "full" }) =>
      ipcRenderer.invoke("sandbox:prepare-draft", input) as Promise<{ state: "ready" | "skipped" | "cancelled" | "failed"; error?: string }>,
    cancelSandboxDraft: (tabId: string, token: string) => ipcRenderer.invoke("sandbox:cancel-draft", { tabId, token }) as Promise<void>,
    getSandboxPreparation: (sessionId: string) => ipcRenderer.invoke("sandbox:session-status", { sessionId }) as Promise<{ preparationId: string; state: "preparing" | "ready" | "failed" | "stopping" | "stopped"; error?: string } | undefined>,
    onSandboxDraftProgress: (callback: (data: { tabId: string; token: string; state: "stopping" }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: { tabId: string; token: string; state: "stopping" }) => callback(data);
      ipcRenderer.on("sandbox:draft-progress", handler);
      return () => ipcRenderer.removeListener("sandbox:draft-progress", handler);
    },
    formAssist: (request: import("../shared/form-assist").FormAssistRequest) => ipcRenderer.invoke("agent:form-assist", request) as Promise<string>,
    optimizePrompt: (request: import("../shared/prompt-optimization").PromptOptimizationRequest) =>
      ipcRenderer.invoke("agent:optimize-prompt", request) as Promise<string>,
    cancelPromptOptimization: (requestId: string) => ipcRenderer.invoke("agent:cancel-prompt-optimization", requestId) as Promise<void>,
    cancelFormAssist: (requestId: string) => ipcRenderer.invoke("agent:cancel-form-assist", { requestId }) as Promise<void>,
    nativeAiModels: () => ipcRenderer.invoke("agent:nativeAiModels"),
    runWorker: (projectPath: string, prompt: string) =>
      ipcRenderer.invoke("agent:runWorker", { projectPath, prompt }),
    sendMessage: (projectPath: string, message: string, opts?: { sessionId?: string | null; permissionMode?: string; model?: string; isDesigner?: boolean; draftOutputMode?: import("../shared/collaboration").OutputMode; collaborationModeIds?: string[]; memoryMode?: import("../shared/memory").MemoryMode; images?: Array<{ type: "image"; data: string; mimeType: string }>; thinkingLevel?: string; systemPayload?: { customType: string; content: string; display: boolean; details: Record<string, unknown> }; tabId?: string }) =>
      ipcRenderer.invoke("agent:sendMessage", { projectPath, message, ...opts }),
    steer: (sessionId: string, text: string, images?: Array<{ type: "image"; data: string; mimeType: string }>, tabId?: string) =>
      ipcRenderer.invoke("agent:steer", { sessionId, text, images, tabId }),
      stopDelegation: (delegationId: string, taskIndex: number) =>
        ipcRenderer.invoke("agent:stop-delegation", { delegationId, taskIndex }),
    getDelegations: (sessionId: string) =>
      ipcRenderer.invoke("agent:delegations", { sessionId }),
    getRunningState: () =>
      ipcRenderer.invoke("agent:running-state"),
    stopShell: (shellId: string) =>
      ipcRenderer.invoke("agent:stop-shell", { shellId }),
    followUp: (sessionId: string, text: string) =>
      ipcRenderer.invoke("agent:followUp", { sessionId, text }),
    queueMessage: (sessionId: string, draft: import("../shared/chat-message-queue").ChatQueueSubmission, nativeFollowUp = false) =>
      ipcRenderer.invoke("agent:queue-message", { sessionId, draft, nativeFollowUp }) as Promise<boolean>,
    readChatQueue: (sessionId: string) =>
      ipcRenderer.invoke("agent:read-chat-queue", sessionId) as Promise<import("../shared/chat-message-queue").ChatQueueItem[]>,
    actOnChatQueue: (sessionId: string, id: string, action: import("../shared/chat-message-queue").ChatQueueAction) =>
      ipcRenderer.invoke("agent:chat-queue-action", { sessionId, id, action }) as Promise<import("../shared/chat-message-queue").ChatQueueDraft | boolean>,
    onChatQueue: (callback: (event: { sessionId: string; items: import("../shared/chat-message-queue").ChatQueueItem[] }) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: Parameters<typeof callback>[0]) => callback(payload);
      ipcRenderer.on("agent:chat-queue", listener);
      return () => ipcRenderer.removeListener("agent:chat-queue", listener);
    },
    compact: (sessionId: string, instructions?: string) =>
      ipcRenderer.invoke("agent:compact", { sessionId, instructions }),
    activate: (sessionId: string, projectPath: string) =>
      ipcRenderer.invoke("agent:activate", { sessionId, projectPath }),
    setThinkingLevel: (sessionId: string, level: string) =>
      ipcRenderer.invoke("agent:setThinkingLevel", { sessionId, level }),
    cycleModel: (sessionId: string, direction?: "forward" | "backward") =>
      ipcRenderer.invoke("agent:cycleModel", { sessionId, direction }),
    setActiveTools: (sessionId: string, toolNames: string[]) =>
      ipcRenderer.invoke("agent:setActiveTools", { sessionId, toolNames }),
    respondAsk: (requestId: string, answers: Array<{ questionId: string; values: string[] }> | null) =>
      ipcRenderer.invoke("agent:ask-response", { requestId, answers }),
    onAskRequest: (callback: (data: unknown) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: unknown) => callback(data);
      ipcRenderer.on("agent:ask-request", handler);
      return () => ipcRenderer.removeListener("agent:ask-request", handler);
    },
    onAskClosed: (callback: (data: { requestId: string }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: { requestId: string }) => callback(data);
      ipcRenderer.on("agent:ask-closed", handler);
      return () => ipcRenderer.removeListener("agent:ask-closed", handler);
    },
    onTodos: (callback: (data: { sessionId: string; todos: Array<{ content: string; status: "pending" | "in_progress" | "completed"; startedAt?: number; waiting?: boolean }> }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: { sessionId: string; todos: Array<{ content: string; status: "pending" | "in_progress" | "completed"; startedAt?: number; waiting?: boolean }> }) => callback(data);
      ipcRenderer.on("agent:todos", handler);
      return () => ipcRenderer.removeListener("agent:todos", handler);
    },
    abort: (runId: string, opts?: { clearQueue?: boolean; rewind?: boolean }) => ipcRenderer.invoke("agent:abort", { runId, ...opts }) as Promise<{ rewound: boolean; stopTimedOut?: boolean }>,
    rewindToNode: (sessionId: string, entryId: string, target?: "entry" | "prompt", projectPath?: string) => ipcRenderer.invoke("agent:rewindToNode", { sessionId, entryId, target, projectPath }) as Promise<{ ok: boolean; error?: string; promptEntryId?: string }>,
    setEntryInContext: (sessionId: string, entryId: string, inContext: boolean, projectPath?: string) => ipcRenderer.invoke("agent:setEntryInContext", { sessionId, entryId, inContext, projectPath }) as Promise<{ ok: boolean; error?: string }>,
    imageRetryCandidates: (sessionId: string, failedEntryId: string, projectPath?: string) => ipcRenderer.invoke("agent:imageRetryCandidates", { sessionId, failedEntryId, projectPath }) as Promise<{ ok: boolean; error?: string; candidates?: Array<{ entryId: string; imageCount: number; encodedBytes: number; preview: string; timestamp: number }> }>,
    contextImageStats: (sessionId: string, projectPath?: string) => ipcRenderer.invoke("agent:contextImageStats", { sessionId, projectPath }) as Promise<{ ok: boolean; error?: string; candidates?: Array<{ entryId: string; imageCount: number; encodedBytes: number; preview: string; timestamp: number }>; encodedBytes?: number; maxRequestBytes?: number }>,
    removeContextImages: (sessionId: string, selectedEntryIds: string[], projectPath?: string) => ipcRenderer.invoke("agent:removeContextImages", { sessionId, selectedEntryIds, projectPath }) as Promise<{ ok: boolean; error?: string; reloadRequired?: boolean; removedBytes?: number; removedImages?: number }>,
    prepareImageRetry: (sessionId: string, failedEntryId: string, selectedEntryIds: string[], omitCurrentImages: boolean, projectPath?: string) => ipcRenderer.invoke("agent:prepareImageRetry", { sessionId, failedEntryId, selectedEntryIds, omitCurrentImages, projectPath }) as Promise<{ ok: boolean; error?: string; reloadRequired?: boolean; removedBytes?: number; removedImages?: number }>,
    setModel: (sessionId: string, model: string, thinkingLevel?: string) => ipcRenderer.invoke("agent:setModel", { sessionId, model, thinkingLevel }) as Promise<void>,
    chatStatus: (sessionId: string) => ipcRenderer.invoke("agent:chatStatus", { sessionId }),
    /** 忙碌态兜底：busy=主进程登记的占用态（唯一判据），sdkIdle 仅供日志排查 */
    busyState: (sessionId: string) => ipcRenderer.invoke("agent:busyState", { sessionId }) as Promise<import("../shared/agent-status").AgentBusyState>,
    getBufferedStream: (sessionId: string) => ipcRenderer.invoke("agent:getBufferedStream", { sessionId }) as Promise<unknown[]>,
    killChat: (chatId: string) => ipcRenderer.invoke("agent:killChat", { chatId }) as Promise<void>,
    killSession: (sessionId: string) => ipcRenderer.invoke("agent:kill-session", { sessionId }) as Promise<void>,
    reclaimChat: (sessionId: string) => ipcRenderer.invoke("agent:reclaim-chat", { sessionId }) as Promise<void>,
    cancelReclaim: (sessionId: string) => ipcRenderer.invoke("agent:cancel-reclaim", { sessionId }) as Promise<void>,
    onChatClosed: (callback: (data: { sessionId: string }) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, data: { sessionId: string }) => callback(data);
      ipcRenderer.on("agent:chat-closed", handler);
      return () => ipcRenderer.removeListener("agent:chat-closed", handler);
    },
    getPiProviders: () => ipcRenderer.invoke("agent:getPiProviders") as Promise<Array<{ id: string; name: string; baseUrl?: string }>>,
    getPiModels: (providerName: string) => ipcRenderer.invoke("agent:getPiModels", { providerName }) as Promise<Array<{ id: string; name: string; contextWindow: number }>>,
    getPiProviderInfo: (providerName: string) => ipcRenderer.invoke("agent:getPiProviderInfo", { providerName }) as Promise<{ name: string; baseUrl?: string; apis: string[] } | null>,
    getThinkingLevels: (sessionId: string) => ipcRenderer.invoke("agent:getThinkingLevels", { sessionId }) as Promise<{ level?: string; available?: string[] } | null>,
    getModelThinkingSupport: (modelId: string) => ipcRenderer.invoke("agent:getModelThinkingSupport", { modelId }) as Promise<string[] | null>,
    getModelInfo: (modelId: string) => ipcRenderer.invoke("agent:getModelInfo", { modelId }) as Promise<{ name: string; contextWindow: number; maxTokens: number } | null>,
    sessionStats: (sessionId: string, projectPath?: string) => ipcRenderer.invoke("agent:sessionStats", { sessionId, projectPath }) as Promise<Record<string, unknown> | null>,
    onStream: (callback: (event: unknown) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: unknown) => callback(data);
      ipcRenderer.on("agent:stream", handler);
      return () => ipcRenderer.removeListener("agent:stream", handler);
    },
    onStderr: (callback: (data: unknown) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: unknown) => callback(data);
      ipcRenderer.on("agent:stderr", handler);
      return () => ipcRenderer.removeListener("agent:stderr", handler);
    },
    onExit: (callback: (data: { runId: string; code: number }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: { runId: string; code: number }) =>
        callback(data);
      ipcRenderer.on("agent:exit", handler);
      return () => ipcRenderer.removeListener("agent:exit", handler);
    },
    onDelegationProgress: (callback: (data: unknown) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: unknown) => callback(data);
      ipcRenderer.on("agent:delegation-progress", handler);
      return () => ipcRenderer.removeListener("agent:delegation-progress", handler);
    },
    onDelegationInit: (callback: (data: unknown) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: unknown) => callback(data);
      ipcRenderer.on("agent:delegation-init", handler);
      return () => ipcRenderer.removeListener("agent:delegation-init", handler);
    },
    onSubagentStream: (callback: (data: unknown) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: unknown) => callback(data);
      ipcRenderer.on("agent:subagent-stream", handler);
      return () => ipcRenderer.removeListener("agent:subagent-stream", handler);
    },
    onDelegationCount: (callback: (data: unknown) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: unknown) => callback(data);
      ipcRenderer.on("agent:delegation-count", handler);
      return () => ipcRenderer.removeListener("agent:delegation-count", handler);
    },
    onShellCount: (callback: (data: unknown) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: unknown) => callback(data);
      ipcRenderer.on("agent:shell-count", handler);
      return () => ipcRenderer.removeListener("agent:shell-count", handler);
    },
    onShellOutput: (callback: (data: unknown) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: unknown) => callback(data);
      ipcRenderer.on("agent:shell-output", handler);
      return () => ipcRenderer.removeListener("agent:shell-output", handler);
    },
    onChatSession: (callback: (data: { chatId: string; sessionId: string; tabId?: string; projectPath?: string }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: { chatId: string; sessionId: string }) =>
        callback(data);
      ipcRenderer.on("agent:chat-session", handler);
      return () => ipcRenderer.removeListener("agent:chat-session", handler);
    },
    onSandboxPreparation: (callback: (data: { sessionId: string; tabId?: string; preparationId: string; state: "preparing" | "ready" | "failed" | "stopping" | "stopped"; error?: string }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: { sessionId: string; tabId?: string; preparationId: string; state: "preparing" | "ready" | "failed" | "stopping" | "stopped"; error?: string }) => callback(data);
      ipcRenderer.on("agent:sandbox-preparation", handler);
      return () => ipcRenderer.removeListener("agent:sandbox-preparation", handler);
    },
    onContextSummarizing: (callback: (data: { chatId: string; sessionId?: string; type?: string }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: { chatId: string; sessionId?: string; type?: string }) => callback(data);
      ipcRenderer.on("agent:context-summarizing", handler);
      return () => ipcRenderer.removeListener("agent:context-summarizing", handler);
    },
    onContextUsage: (callback: (data: { chatId: string; percentage: number | null; totalTokens: number; maxTokens: number }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: { chatId: string; percentage: number; totalTokens: number; maxTokens: number }) => callback(data);
      ipcRenderer.on("agent:context-usage", handler);
      return () => ipcRenderer.removeListener("agent:context-usage", handler);
    },
    onTaskStatus: (callback: (data: { taskId: string; status: string; projectPath: string }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: { taskId: string; status: string; projectPath: string }) => callback(data);
      ipcRenderer.on("agent:task-status", handler);
      return () => ipcRenderer.removeListener("agent:task-status", handler);
    },
    onCommandsChanged: (callback: (data: { commands: Array<{ name: string; description: string; argumentHint: string; aliases?: string[] }> }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: { commands: Array<{ name: string; description: string; argumentHint: string; aliases?: string[] }> }) => callback(data);
      ipcRenderer.on("agent:commands-changed", handler);
      return () => ipcRenderer.removeListener("agent:commands-changed", handler);
    },
    onRenameProgress: (callback: (data: { phase: string }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: { phase: string }) => callback(data);
      ipcRenderer.on("agent:rename-progress", handler);
      return () => ipcRenderer.removeListener("agent:rename-progress", handler);
    },
    onSessionRenamed: (callback: (data: { sessionId: string; title: string }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: { sessionId: string; title: string }) => callback(data);
      ipcRenderer.on("agent:session-renamed", handler);
      return () => ipcRenderer.removeListener("agent:session-renamed", handler);
    },
    onModelChanged: (callback: (data: { sessionId: string; model: string; provider?: string }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: { sessionId: string; model: string; provider?: string }) => callback(data);
      ipcRenderer.on("agent:model-changed", handler);
      return () => ipcRenderer.removeListener("agent:model-changed", handler);
    },
    // 模型切换/思考等级被模型能力 clamp 后，主进程回传实际生效等级（界面按真实值显示）
    onThinkingLevelChanged: (callback: (data: { sessionId: string; level: string; available?: string[] }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: { sessionId: string; level: string; available?: string[] }) => callback(data);
      ipcRenderer.on("agent:thinking-level-changed", handler);
      return () => ipcRenderer.removeListener("agent:thinking-level-changed", handler);
    },
    onPermissionModeChanged: (callback: (data: { sessionId: string; mode: "readonly" | "standard" | "full" }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: { sessionId: string; mode: "readonly" | "standard" | "full" }) => callback(data);
      ipcRenderer.on("agent:permission-mode-changed", handler);
      return () => ipcRenderer.removeListener("agent:permission-mode-changed", handler);
    },
  },
  // ── 设备互联（mDNS 发现 + WS 配对连接） ──
  device: {
    getSelf: () => ipcRenderer.invoke("device:getSelf") as Promise<{ id: string; name: string; discoverable: boolean }>,
    listPaired: () => ipcRenderer.invoke("device:listPaired") as Promise<Array<{ id: string; name: string; key: string; pairedAt: number; lastSeen: number; online: boolean }>>,
    listDiscovered: () => ipcRenderer.invoke("device:listDiscovered") as Promise<Array<{ id: string; name: string; address: string; port: number }>>,
    setName: (name: string) => ipcRenderer.invoke("device:setName", { name }),
    startPair: () => ipcRenderer.invoke("device:startPair"),
    stopPair: () => ipcRenderer.invoke("device:stopPair"),
    manualScan: () => ipcRenderer.invoke("device:manualScan"),
    requestPair: (peer: { id: string; name: string; address: string; port: number }) => ipcRenderer.invoke("device:requestPair", { peer }) as Promise<{ ok: boolean; error?: string }>,
    acceptPair: (peer: { id: string; name: string; address: string; port: number }) => ipcRenderer.invoke("device:acceptPair", { peer }) as Promise<{ ok: boolean; error?: string }>,
    unpair: (id: string) => ipcRenderer.invoke("device:unpair", { id }),
    connect: (id: string) => ipcRenderer.invoke("device:connect", { id }) as Promise<{ ok: boolean; error?: string }>,
    sendMessage: (id: string, message: Record<string, unknown>) => ipcRenderer.invoke("device:sendMessage", { id, message }) as Promise<{ ok: boolean }>,
    // 事件订阅
    onPairRequest: (cb: (req: { id: string; name: string; address: string; port: number }) => void) => {
      const h = (_e: Electron.IpcRendererEvent, d: { id: string; name: string; address: string; port: number }) => cb(d);
      ipcRenderer.on("device:pair-request", h);
      return () => ipcRenderer.removeListener("device:pair-request", h);
    },
    onChanged: (cb: () => void) => {
      const h = () => cb();
      ipcRenderer.on("device:changed", h);
      return () => ipcRenderer.removeListener("device:changed", h);
    },
    onOnline: (cb: (d: { id: string }) => void) => {
      const h = (_e: Electron.IpcRendererEvent, d: { id: string }) => cb(d);
      ipcRenderer.on("device:online", h);
      return () => ipcRenderer.removeListener("device:online", h);
    },
    onOffline: (cb: (d: { id: string }) => void) => {
      const h = (_e: Electron.IpcRendererEvent, d: { id: string }) => cb(d);
      ipcRenderer.on("device:offline", h);
      return () => ipcRenderer.removeListener("device:offline", h);
    },
  },
  mobileTerminal: {
    getStatus: () => ipcRenderer.invoke("mobile-terminal:get-status"),
    setEnabled: (enabled: boolean) => ipcRenderer.invoke("mobile-terminal:set-enabled", { enabled }),
    setPort: (port: number) => ipcRenderer.invoke("mobile-terminal:set-port", { port }),
    createOffer: (host?: string) => ipcRenderer.invoke("mobile-terminal:create-offer", { host }),
    listDevices: () => ipcRenderer.invoke("mobile-terminal:list-devices"),
    listPending: () => ipcRenderer.invoke("mobile-terminal:list-pending"),
    acceptPair: (requestId: string) => ipcRenderer.invoke("mobile-terminal:accept-pair", { requestId }) as Promise<{ ok: boolean }>,
    rejectPair: (requestId: string) => ipcRenderer.invoke("mobile-terminal:reject-pair", { requestId }) as Promise<{ ok: boolean }>,
    revoke: (deviceId: string) => ipcRenderer.invoke("mobile-terminal:revoke", { deviceId }) as Promise<{ ok: boolean }>,
    rename: (deviceId: string, name: string) =>
      ipcRenderer.invoke("mobile-terminal:rename-device", { deviceId, name }) as Promise<{ ok: boolean }>,
    onPairRequest: (callback: (data: unknown) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: unknown) => callback(data);
      ipcRenderer.on("mobile-terminal:pair-request", handler);
      return () => ipcRenderer.removeListener("mobile-terminal:pair-request", handler);
    },
    onChanged: (callback: () => void) => {
      const handler = () => callback();
      ipcRenderer.on("mobile-terminal:devices-changed", handler);
      ipcRenderer.on("mobile-terminal:pair-requests-changed", handler);
      ipcRenderer.on("mobile-terminal:status-changed", handler);
      return () => {
        ipcRenderer.removeListener("mobile-terminal:devices-changed", handler);
        ipcRenderer.removeListener("mobile-terminal:pair-requests-changed", handler);
        ipcRenderer.removeListener("mobile-terminal:status-changed", handler);
      };
    },
    onError: (callback: (data: { message: string }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: { message: string }) => callback(data);
      ipcRenderer.on("mobile-terminal:error", handler);
      return () => ipcRenderer.removeListener("mobile-terminal:error", handler);
    },
  },
  // ── 手机浏览器访问（静态 HTTP 服务）──
  mobileWeb: {
    getStatus: () => ipcRenderer.invoke("mobile-web:get-status") as Promise<MobileWebStatusShape>,
    createPairLink: () => ipcRenderer.invoke("mobile-web:create-pair-link") as Promise<{ code: string; expiresAt: number }>,
    setEnabled: (enabled: boolean) => ipcRenderer.invoke("mobile-web:set-enabled", { enabled }) as Promise<MobileWebStatusShape>,
    setPort: (port: number) => ipcRenderer.invoke("mobile-web:set-port", { port }) as Promise<MobileWebStatusShape>,
    onStatusChanged: (callback: (status: MobileWebStatusShape) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: MobileWebStatusShape) => callback(data);
      ipcRenderer.on("mobile-web:status-changed", handler);
      return () => ipcRenderer.removeListener("mobile-web:status-changed", handler);
    },
  },
  // ── 项目/会话迁移（发送端打包传输 + 接收端恢复） ──
  migration: {
    accept: (transferId: string, targetPath: string) => ipcRenderer.invoke("migration:accept", { transferId, targetPath }) as Promise<{ ok: boolean; error?: string }>,
    reject: (transferId: string) => ipcRenderer.invoke("migration:reject", { transferId }) as Promise<{ ok: boolean }>,
    start: (projectPath: string, deviceId: string, selection?: { files: string[]; sessions: string[] }) =>
      ipcRenderer.invoke("migration:start", { projectPath, deviceId, selection }) as Promise<{ ok: boolean; transferId?: string; error?: string }>,
    scan: (projectPath: string) => ipcRenderer.invoke("migration:scan", { projectPath }) as Promise<{
      files: Array<{ relPath: string; absPath: string; size: number; excluded: boolean }>;
      sessions: Array<{ file: string; name: string; mtime: number }>;
      totalSize: number;
      excludedCount: number;
    }>,
    getIgnore: () => ipcRenderer.invoke("migration:getIgnore") as Promise<string>,
    saveIgnore: (content: string) => ipcRenderer.invoke("migration:saveIgnore", { content }) as Promise<{ ok: boolean }>,
    resetIgnore: () => ipcRenderer.invoke("migration:resetIgnore") as Promise<string>,
    // 接收端事件(弹窗确认/完成)
    onIncoming: (cb: (d: { transferId: string; fromName: string; projectName: string; fileCount: number; totalSize: number; sessionCount: number }) => void) => {
      const h = (_e: Electron.IpcRendererEvent, d: { transferId: string; fromName: string; projectName: string; fileCount: number; totalSize: number; sessionCount: number }) => cb(d);
      ipcRenderer.on("migration:incoming", h);
      return () => ipcRenderer.removeListener("migration:incoming", h);
    },
    onCompleted: (cb: (d: { projectName: string; projectPath: string; originPath: string; fromName: string; sessionRestoredCount: number }) => void) => {
      const h = (_e: Electron.IpcRendererEvent, d: { projectName: string; projectPath: string; originPath: string; fromName: string; sessionRestoredCount: number }) => cb(d);
      ipcRenderer.on("migration:completed", h);
      return () => ipcRenderer.removeListener("migration:completed", h);
    },
    // 发送端回执(接收端恢复完成/失败)
    onReceipt: (cb: (d: { ok: boolean; projectName?: string; projectPath?: string; failures?: string[] }) => void) => {
      const h = (_e: Electron.IpcRendererEvent, d: { ok: boolean; projectName?: string; projectPath?: string; failures?: string[] }) => cb(d);
      ipcRenderer.on("migration:receipt", h);
      return () => ipcRenderer.removeListener("migration:receipt", h);
    },
    // 接收端传输进度(每块到达更新)
    onProgress: (cb: (d: { transferId: string; received: number }) => void) => {
      const h = (_e: Electron.IpcRendererEvent, d: { transferId: string; received: number }) => cb(d);
      ipcRenderer.on("migration:progress", h);
      return () => ipcRenderer.removeListener("migration:progress", h);
    },
    // 发送端传输进度(本地发送统计;phase: scanning 扫描 / packing 打包 / waiting 等待确认 / transferring 传输中 / sent 已发送 / rejected 被拒 / timeout 超时)
    onSendProgress: (cb: (d: { transferId: string; sent: number; total: number; phase?: "scanning" | "packing" | "waiting" | "transferring" | "sent" | "rejected" | "timeout" }) => void) => {
      const h = (_e: Electron.IpcRendererEvent, d: { transferId: string; sent: number; total: number; phase?: "scanning" | "packing" | "waiting" | "transferring" | "sent" | "rejected" | "timeout" }) => cb(d);
      ipcRenderer.on("migration:send-progress", h);
      return () => ipcRenderer.removeListener("migration:send-progress", h);
    },
    // 接收端阶段(verify 校验 / extract 解压 / session 会话恢复 / done 完成)
    onStage: (cb: (d: { transferId: string; stage: "verify" | "extract" | "session" | "done" }) => void) => {
      const h = (_e: Electron.IpcRendererEvent, d: { transferId: string; stage: "verify" | "extract" | "session" | "done" }) => cb(d);
      ipcRenderer.on("migration:stage", h);
      return () => ipcRenderer.removeListener("migration:stage", h);
    },
  },
  // Windows 防火墙放行提示(设备互联,一次)
  onFirewallHint: (cb: (d: { port: number }) => void) => {
    const h = (_e: Electron.IpcRendererEvent, d: { port: number }) => cb(d);
    ipcRenderer.on("device:firewall-hint", h);
    return () => ipcRenderer.removeListener("device:firewall-hint", h);
  },
};
const launcher = { chatAvatar:mintBot.chatAvatar, petPreviewAsset:mintBot.petPreviewAsset,onHostUpdate:mintBot.onHostUpdate,availability:mintBot.availability,configure:mintBot.configure,profile: mintBot.profile, unread:mintBot.unread, open: mintBot.open, saveProfile: mintBot.saveProfile,
  onSetupPrompt: mintBot.onSetupPrompt,
  companionState:mintBot.companionState,onCompanionChanged:mintBot.onCompanionChanged,
  onProviderSettingsChanged:mintBot.onProviderSettingsChanged,
  personaSettings:mintBot.personaSettings,savePersonaSettings:mintBot.savePersonaSettings,previewPersona:mintBot.previewPersona,
  resetPersonalization:mintBot.resetPersonalization,
  roleSettings: mintBot.roleSettings, saveRoleSettings: mintBot.saveRoleSettings,
  petPacks:mintBot.petPacks,
  clearHistory: mintBot.clearHistory, models: mintBot.models, readMemory: mintBot.readMemory,
  backgroundPersonalization:mintBot.backgroundPersonalization,
  saveMemory: mintBot.saveMemory, onMemoryChanged: mintBot.onMemoryChanged, onChange: mintBot.onChange,
  // 确认框现在挂在 MiBo 窗口，主窗口的 launcher 子集仍给出这几个转发（接口面一致，避免主窗口误用时报 undefined）
  mobilePairingTarget: mintBot.mobilePairingTarget,
  pendingMobilePairs: mintBot.pendingMobilePairs, acceptMobilePair: mintBot.acceptMobilePair,
  rejectMobilePair: mintBot.rejectMobilePair, onMobilePairRequest: mintBot.onMobilePairRequest };
const inBotWindow = process.argv.includes("--em-mintbot-window");
const botDraftKey = (key: string) => /^mibo(?::[0-9a-f-]{36})?$/u.test(key) ? key : "mibo";
contextBridge.exposeInMainWorld("electronAPI", inBotWindow ? {
  mintBot: {...mintBot,configure:undefined}, platform: process.platform,
  composerDrafts: {
    read: (key: string) => composerDrafts.read(botDraftKey(key)),
    save: (key: string, text: string) => composerDrafts.save(botDraftKey(key), text),
    move: (from: string, to: string) => composerDrafts.move(botDraftKey(from), botDraftKey(to)),
    recoverPasted: (key: string, original: string, pasted: string, start: number, end: number) =>
      composerDrafts.recoverPasted(botDraftKey(key), original, pasted, start, end),
  },
  voiceInput: desktopApi.voiceInput,
  win: { minimize: desktopApi.win.minimize, maximize: desktopApi.win.maximize, close: desktopApi.win.close,
    isMaximized: desktopApi.win.isMaximized, onMaximizedChanged: desktopApi.win.onMaximizedChanged },
  settings: { getUiLanguage: desktopApi.settings.getUiLanguage, onUiLanguageChanged: desktopApi.settings.onUiLanguageChanged },
} : { ...desktopApi, mintBot: process.argv.includes("--em-workspace-window") ? mintBot : launcher });
