/** A route in this renderer only. Settings navigation must never open another window
 * or broadcast a UI action to other clients of the same MiBo host. */
export type MiBoSettingsSection = "general" | "personalization" | "desktop" | "glow" | "host" | "models" | "plugins" | "voice" | "connections" | "devices";
export type ConnectionTarget = { id: string; clear: boolean };

// Never pass assistant-provided URLs to the OS or execute an operation from a link.
export function connectionTarget(text: string): ConnectionTarget | undefined {
  const match = /\[[^\]\n]{1,120}\]\(mibo:\/\/connections\/(weixin|qq|dingtalk|feishu|wecom|lark)(\/clear)?\)/.exec(text);
  return match ? { id: match[1]!, clear: !!match[2] } : undefined;
}

export type MiBoSettingsDestination = { connection?: ConnectionTarget; section?: MiBoSettingsSection; chooseStyle?: boolean };
const eventName = "em:open-mibo-settings";

export function openMiBoSettings(section?: MiBoSettingsSection, chooseStyle = false, connection?: ConnectionTarget): void {
  window.dispatchEvent(new CustomEvent<MiBoSettingsDestination>(eventName, { detail: { section, chooseStyle, ...(connection && { connection }) } }));
}

export function onOpenMiBoSettings(open: (destination: MiBoSettingsDestination) => void): () => void {
  const handle = (event: Event) => open((event as CustomEvent<MiBoSettingsDestination>).detail);
  window.addEventListener(eventName, handle);
  return () => window.removeEventListener(eventName, handle);
}

const sshEventName = "em:open-ssh-settings";
export function openEasyMintSshSettings(returnToHostAdd = false): void {
  window.dispatchEvent(new CustomEvent<boolean>(sshEventName, { detail: returnToHostAdd }));
}
export function onOpenEasyMintSshSettings(open: (returnToHostAdd: boolean) => void): () => void {
  const handle = (event: Event) => open((event as CustomEvent<boolean>).detail === true);
  window.addEventListener(sshEventName, handle);
  return () => window.removeEventListener(sshEventName, handle);
}

// The embedded chat can already be mounted behind Settings, scrolled up or showing a task.
export const guidedChatSent = "em:mibo-guided-chat-sent";
