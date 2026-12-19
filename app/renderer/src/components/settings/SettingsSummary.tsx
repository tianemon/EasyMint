import type { ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import "./SettingsSummary.css";

export function SettingsSummary({ children, hint, className = "" }: {
  children: ReactNode; hint?: ReactNode; className?: string;
}) {
  return <summary className={`settings-summary flex list-none cursor-pointer items-center gap-1 ${className}`}>
    <span>{children}</span>
    <span aria-hidden="true" className="shrink-0 text-text-muted">
      <ChevronRight size={16} />
      <ChevronDown size={16} />
    </span>
    {hint}
  </summary>;
}
