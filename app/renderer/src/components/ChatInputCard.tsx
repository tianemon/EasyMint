import type { ComponentProps, ReactNode } from "react";

export function ChatInputCard({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`input-card ${className}`.trim()}>{children}</div>;
}

export function ChatTextarea(props: ComponentProps<"textarea">) {
  return <textarea {...props} className="chat-input" />;
}
