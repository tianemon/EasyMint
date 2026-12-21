import { ChevronLeft } from "lucide-react";
import {MIBO_COMPANION_ACTIVATE_EVENT} from "@shared/mibo-desktop-companion";
import { WindowControls } from "./WindowControls";
import { MiBoSettingsPageContent } from "./settings/MintBotSettings";
import { onOpenEasyMintSshSettings,onOpenMiBoSettings, type ConnectionTarget, type MiBoSettingsSection } from "../lib/settings-navigation";
import "./settings/settings-workspace.css";
import { MemoryTab } from "./settings/MemoryTab";
import { ScheduledTasksTab } from "./settings/ScheduledTasksTab";
import { useTranslation } from "react-i18next";
import "../lib/i18n";
import { useEffect, useLayoutEffect, useState, useRef } from "react";
import { useSettingsStore } from "../stores/settings-store";
import { readVersion, markRead } from "../lib/update-notice";
import { GeneralTab } from "./settings/GeneralTab";
import { AppearanceTab } from "./settings/AppearanceTab";
import { ChatTab } from "./settings/ChatTab";
import { PluginsTab } from "./settings/PluginsTab";
import { AgentTab } from "./settings/AgentTab";
import { ProvidersTab } from "./settings/ProvidersTab";
import { AboutTab } from "./settings/AboutTab";
import {EasyMintSshSettings} from "./settings/EasyMintSshSettings";

export type SettingsTab = "general" | "appearance" | "chat" | "plugins" | "providers" | "agent" | "memory" | "scheduled" | "ssh" | "about";

interface SettingsDialogProps {
  open: boolean;
  onClose: () => void;
  onRequestOpen?: () => void;
  initialTab?: SettingsTab;
  environmentTarget?: string;
  /** 窗口内当前打开的项目路径，用于查询当前项目的插件与归档聊天。 */
  projectPath?: string;
  sessionRefreshKey?: number;
  onOpenArchivedChat?: (sessionId: string) => void;
  onArchivedChatRestored?: () => void;
}

const TABS: Array<{ id: SettingsTab; label: string }> = [
  { id: "general", label: "settings.general" },
  { id: "appearance", label: "settings.appearance" },
  { id: "chat", label: "settings.chat" },
  { id: "providers", label: "settings.providers" },
  { id: "plugins", label: "settings.plugins" },
  { id: "agent", label: "settings.agent" },
  { id: "memory", label: "memory.title" },
  { id: "scheduled", label: "scheduledTasks.title" },
  { id: "ssh", label: "settings.ssh.title" },
  { id: "about", label: "settings.about" },
];

const MIBO_SECTIONS: MiBoSettingsSection[] = ["general","personalization","desktop","glow","host","models","voice","connections","devices"];

export function SettingsDialog({
  open, onClose, onRequestOpen, initialTab, projectPath, environmentTarget,
  sessionRefreshKey, onOpenArchivedChat, onArchivedChatRestored,
}: SettingsDialogProps): JSX.Element | null {
  const { t } = useTranslation();
  const loadFromElectron = useSettingsStore(state => state.loadFromElectron);
  const [scope,setScope] = useState<"EasyMint"|"MiBo">("EasyMint");
  const [miboSection,setMiBoSection] = useState<MiBoSettingsSection>("general");
  const [connection,setConnection] = useState<ConnectionTarget>();
  const [chooseStyle,setChooseStyle] = useState(false);
  const [hostAddRoute,setHostAddRoute] = useState<"ssh-settings" | "host-add">();
  const back = useRef<HTMLButtonElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const origin = useRef<HTMLElement | null>(null);
  const returnToMiBo = useRef(false);
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab || "general");
  const [roleSaving,setRoleSaving]=useState(false);
  const [roleRestore, setRoleRestore] = useState<HTMLDivElement | null>(null);
  const [roleSave, setRoleSave] = useState<HTMLDivElement | null>(null);
  // 可更新版本(订阅广播):「关于」标题红点,进入关于页即已读
  const [updateVersion, setUpdateVersion] = useState<string | null>(null);

  // 外部指定 initialTab 时同步（如点「有新版本」→ 跳到关于页）
  useEffect(() => { if (open && initialTab) setActiveTab(initialTab); }, [open, initialTab]);
  useEffect(() => onOpenMiBoSettings(({section,chooseStyle,connection}) => {
    if (roleSaving) return;
    if (!open) returnToMiBo.current = true;
    setScope("MiBo");
    setHostAddRoute(undefined);
    if (section) setMiBoSection(section);
    setConnection(connection);
    setChooseStyle(!!chooseStyle);
    onRequestOpen?.();
  }),[open,onRequestOpen,roleSaving]);
  useEffect(()=>onOpenEasyMintSshSettings(returnToHostAdd=>{
    if(roleSaving)return;
    setHostAddRoute(returnToHostAdd ? "ssh-settings" : undefined);
    setScope("EasyMint");setActiveTab("ssh");onRequestOpen?.();
  }),[onRequestOpen,roleSaving]);

  useLayoutEffect(() => {
    if (!open) {
      // Keep the last real focus target before the application shell becomes inert.
      const track=()=>{const el=document.activeElement;if(el instanceof HTMLElement && el!==document.body)origin.current=el;};
      const pointer=(event:PointerEvent)=>{
        // A mouse click does not necessarily focus its button on macOS.
        const trigger=event.target instanceof Element ? event.target.closest<HTMLElement>("button,a,input,textarea") : null;
        if(trigger) origin.current=trigger;
      };
      track(); document.addEventListener("focusin",track);document.addEventListener("pointerdown",pointer,true);
      return ()=>{document.removeEventListener("focusin",track);document.removeEventListener("pointerdown",pointer,true);};
    }
    back.current?.focus({preventScroll:true});
    return ()=>{
      // Run after React restores the originating page and removes inert/hidden.
      queueMicrotask(()=>{if(!document.querySelector("[data-settings-workspace]")) {
        const target=origin.current;
        if(target?.isConnected && !target.closest("[inert],[hidden]")) target.focus({preventScroll:true});
        else {
          // Context-menu actions disappear on activation. Return to the initiating workspace, not the body.
          const shell=document.querySelector(".shell-v3");
          const selector=returnToMiBo.current || shell?.hasAttribute("data-mibo-open")
            ? ".sidebar .mintbot-launcher" : '[data-settings-launcher="easymint"]';
          shell?.querySelector<HTMLButtonElement>(selector)?.focus({preventScroll:true});
        }
        returnToMiBo.current=false;
      }});
    };
  },[open]);
  useLayoutEffect(()=>{if(scroll.current)scroll.current.scrollTop=0;},[scope,activeTab,miboSection]);
  useEffect(()=>{
    if(!open)return;
    const activate=()=>{
      if(!roleSaving&&!document.querySelector('[aria-modal="true"],[role="listbox"],[role="menu"],[data-overlay-escape="true"]'))onClose();
    };
    window.addEventListener(MIBO_COMPANION_ACTIVATE_EVENT,activate);
    return ()=>window.removeEventListener(MIBO_COMPANION_ACTIVATE_EVENT,activate);
  },[open,roleSaving,onClose]);

  // 订阅更新状态:available/downloading/downloaded 记录版本(红点);no-update/error 清除
  useEffect(() => {
    const off = window.electronAPI?.app?.onUpdateStatus?.((data: { status: string; version?: string }) => {
      if (data.status === "available" || data.status === "downloading" || data.status === "downloaded") {
        setUpdateVersion(data.version ?? null);
      } else if (data.status === "idle" || data.status === "no-update" || data.status === "error") {
        setUpdateVersion(null);
      }
    });
    return () => { off?.(); };
  }, []);

  // 进入「关于」页 → 标题红点已读
  useEffect(() => {
    if (open && scope === "EasyMint" && activeTab === "about" && updateVersion) markRead("tab", updateVersion);
  }, [open, scope, activeTab, updateVersion]);

  const aboutDot = activeTab !== "about" && updateVersion != null && updateVersion !== readVersion("tab");

  useEffect(() => {
    if (open) void loadFromElectron();
    else { setScope("EasyMint"); setChooseStyle(false); setConnection(undefined); setHostAddRoute(undefined); }
  }, [open,loadFromElectron]);

  if (!open) return null;
  const inMiBo=scope === "MiBo";
  const current=inMiBo?miboSection:activeTab;
  const tabs=inMiBo?MIBO_SECTIONS.map(id=>({id,label:"settings.workspace."+id})):TABS;
  return <div className="em-settings-workspace" data-settings-workspace="" onKeyDown={event=>{
    if(event.key !== "Escape" || event.defaultPrevented || roleSaving) return;
    // A picker/editor/confirmation consumes its own Escape, including portalled children.
    if(!event.currentTarget.contains(event.target as Node) || document.querySelector('[aria-modal="true"],[role="listbox"],[role="menu"],[data-overlay-escape="true"]')) return;
    event.preventDefault(); event.stopPropagation(); onClose();
  }}>
    <div className="em-settings-chrome" aria-hidden="true" />
    <WindowControls />
    <aside className="em-settings-sidebar" aria-label={t("settings.workspace.title")}>
      <button type="button" className="em-settings-back" ref={back} disabled={roleSaving} onClick={onClose}>
        <ChevronLeft size={16} aria-hidden="true" />
        {t("settings.workspace.back")}
      </button>
      <div className="em-settings-scopes" role="group" aria-label={t("settings.workspace.title")}>
        {(["EasyMint","MiBo"] as const).map(name=><button type="button" key={name} disabled={roleSaving}
          aria-pressed={scope===name} onClick={()=>{setScope(name);setChooseStyle(false); setConnection(undefined);}}>{name}</button>)}
      </div>
      <nav aria-label={scope+" · "+t("settings.workspace.title")}>
        {tabs.map(tab=><button key={scope+tab.id} type="button" aria-current={current===tab.id?"page":undefined} disabled={roleSaving}
          onClick={()=>{if(inMiBo){setMiBoSection(tab.id as MiBoSettingsSection);setChooseStyle(false); setConnection(undefined);}else setActiveTab(tab.id as SettingsTab);}}>
          {t(tab.label)}{!inMiBo && tab.id === "about" && aboutDot && <span className="tab-update-dot"/>}
        </button>)}
      </nav>
    </aside>
    <main className="em-settings-main" aria-labelledby="em-settings-page-title">
      <div className="em-settings-scroll" ref={scroll}>
        <div className="em-settings-column settings-body">
          <header className="em-settings-title">
            <h1 id="em-settings-page-title">{t(tabs.find(tab=>tab.id===current)!.label)}</h1>
          </header>
          {inMiBo ? <MiBoSettingsPageContent onGuidedChat={onClose} connection={connection} key={miboSection} section={miboSection} chooseStyle={chooseStyle}
            initialHostAdd={miboSection === "host" && hostAddRoute === "host-add" ? "ssh" : undefined}
            onHostAddOpened={()=>setHostAddRoute(undefined)}/> : <>
          {activeTab === "general" ? (
            <GeneralTab environmentTarget={environmentTarget} />
          ) : activeTab === "appearance" ? (
            <AppearanceTab />
          ) : activeTab === "chat" ? (
            <ChatTab
              projectPath={projectPath}
              refreshKey={sessionRefreshKey}
              onOpenChat={onOpenArchivedChat}
              onRestored={onArchivedChatRestored}
            />
          ) : activeTab === "plugins" ? (
            <PluginsTab projectPath={projectPath} />
          ) : activeTab === "agent" ? (
            <AgentTab onSavingChange={setRoleSaving} roleFooter={{ restore: roleRestore, save: roleSave }} />
          ) : activeTab === "memory" ? (
            <MemoryTab />
          ) : activeTab === "scheduled" ? (
            <ScheduledTasksTab projectPath={projectPath} />
          ) : activeTab === "providers" ? (
            <ProvidersTab />
          ) : activeTab === "ssh" ? (
            <>
              {hostAddRoute === "ssh-settings" && <button type="button" className="settings-action" onClick={()=>{
                setHostAddRoute("host-add");
                setConnection(undefined);
                setChooseStyle(false);
                setMiBoSection("host");
                setScope("MiBo");
              }}>{t("mintbot.host.returnAdd")}</button>}
              <EasyMintSshSettings />
            </>
          ) : activeTab === "about" ? (
            <AboutTab />
          ) : null}</>}
        </div>
      </div>

      <div className="em-settings-footer">
        <div ref={setRoleRestore} className="contents" />
        <div ref={setRoleSave} className="agent-role-actions contents" />
      </div>
    </main>
  </div>;
}
