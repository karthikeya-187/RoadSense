import { Loader2 } from "lucide-react";
import type { HTMLAttributes } from "react";
import { cn } from "@/lib/cn";

export interface LoadingIndicatorProps extends HTMLAttributes<HTMLDivElement> {
  label: string;
  size?: "sm" | "md" | "lg";
  hideVisibleLabel?: boolean;
}

const SIZE_CLASSES = {
  sm: "h-4 w-4",
  md: "h-5 w-5",
  lg: "h-6 w-6",
} as const;

export function LoadingIndicator({
  label,
  size = "md",
  hideVisibleLabel = false,
  className,
  ...props
}: LoadingIndicatorProps) {
  return (
    <div
      role="status"
      aria-live="polite"
      className={cn("inline-flex items-center gap-2.5 text-sm text-muted", className)}
      {...props}
    >
      <Loader2
        className={cn(
          "shrink-0 animate-spin text-accent motion-reduce:animate-none",
          SIZE_CLASSES[size],
        )}
        aria-hidden="true"
      />
      <span className={hideVisibleLabel ? "sr-only" : undefined}>{label}</span>
    </div>
  );
}
