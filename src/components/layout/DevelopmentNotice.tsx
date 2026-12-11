import { Info } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

export interface DevelopmentNoticeProps {
  badgeLabel: string;
  message: string;
  action?: ReactNode;
  className?: string;
}

export function DevelopmentNotice({
  badgeLabel,
  message,
  action,
  className,
}: DevelopmentNoticeProps) {
  return (
    <div
      className={cn(
        "flex flex-col gap-3 border-y border-border bg-subtle/40 px-4 py-4 text-sm text-foreground sm:flex-row sm:items-center sm:justify-between sm:px-5",
        className,
      )}
    >
      <div className="flex items-start gap-3">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
        <div className="flex flex-col gap-0.5">
          <p className="font-medium text-foreground">{badgeLabel}</p>
          <p className="leading-relaxed text-muted">{message}</p>
        </div>
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  );
}
