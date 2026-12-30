import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";

export const miboSteerType = "mintbot-project-steer";

// Persist provenance on the actual user entry, so replay, rewind and removal
// cannot separate it from the text. Only the provider view needs the label.
export const projectSourceExtension: ExtensionFactory = pi => {
  pi.on("context_with_system", event => {
    let changed = false;
    const messages = event.messages.map(message => {
      if (message.role === "custom" && message.customType === miboSteerType) {
        changed = true;
        return { role: "user" as const, timestamp: message.timestamp,
          content: "[消息来源：MiBo 转发至当前 EasyMint 项目会话，当前执行中的引导]\n" +
            (typeof message.content === "string" ? message.content : message.content.filter(b => b.type === "text").map(b => b.text).join("")) };
      }
      if (message.role !== "user" || !("details" in message)) return message;
      const { details, ...input } = message;
      if ((details as {source?: unknown} | undefined)?.source !== "mintbot") return message;
      changed = true;
      const source = "[消息来源：MiBo 转发至当前 EasyMint 项目会话]\n";
      return {
        ...input,
        content: typeof message.content === "string" ? source + message.content
          : [{ type: "text" as const, text: source }, ...message.content],
      };
    });
    if (changed) return { messages };
  });
};
