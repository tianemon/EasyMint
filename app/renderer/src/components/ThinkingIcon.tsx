import { Brain } from "lucide-react";
import type { SVGProps } from "react";

/** Shared Lucide brain used by the thinking-level selector and reasoning process. */
export function ThinkingIcon({ children, ...props }: SVGProps<SVGSVGElement>): JSX.Element {
  return <Brain size={14} aria-hidden={props["aria-label"] ? undefined : true} {...props}>{children}</Brain>;
}
