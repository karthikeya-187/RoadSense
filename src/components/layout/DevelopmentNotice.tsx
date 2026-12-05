import type { ReactNode } from "react";
import { StatusIndicator } from "@/components/ui/StatusIndicator";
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
        "flex flex-col items-start gap-2.5 rounded-lg border border-info-border bg-info-bg p-4 text-sm text-foreground",
        className,
      )}
    >
      <StatusIndicator variant="info" label={badgeLabel} />
      <p className="leading-relaxed text-muted">{message}</p>
      {action ? <div className="pt-0.5">{action}</div> : null}
    </div>
  );
}
