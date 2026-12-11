import { AlertCircle, RotateCcw } from "lucide-react";
import type { HTMLAttributes, ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import i18n from "@/i18n";
import { cn } from "@/lib/cn";

export interface ErrorStateProps extends HTMLAttributes<HTMLDivElement> {
  title: string;
  description: string;
  headingLevel?: "h1" | "h2";
  onRetry?: () => void;
  retryLabel?: string;
  action?: ReactNode;
}

export function ErrorState({
  title,
  description,
  headingLevel = "h2",
  onRetry,
  retryLabel,
  action,
  className,
  ...props
}: ErrorStateProps) {
  const resolvedRetryLabel = retryLabel ?? i18n.t("common.retry");
  const Heading = headingLevel;

  return (
    <div
      role="alert"
      className={cn(
        "flex flex-col items-start gap-3 rounded-[8px] border border-hazard-border bg-hazard-bg p-5 sm:p-6",
        className,
      )}
      {...props}
    >
      <div className="flex h-10 w-10 items-center justify-center rounded-[6px] border border-hazard-border bg-card text-hazard-text">
        <AlertCircle className="h-5 w-5" aria-hidden="true" />
      </div>
      <div className="flex flex-col gap-1">
        <Heading className="text-base font-semibold text-foreground">{title}</Heading>
        <p className="max-w-2xl text-sm leading-relaxed text-muted">{description}</p>
      </div>
      {onRetry || action ? (
        <div className="flex flex-wrap items-center gap-3 pt-1">
          {onRetry ? (
            <Button variant="outline" size="sm" onClick={onRetry}>
              <RotateCcw className="h-4 w-4" aria-hidden="true" />
              <span>{resolvedRetryLabel}</span>
            </Button>
          ) : null}
          {action}
        </div>
      ) : null}
    </div>
  );
}
