import { cva, type VariantProps } from "class-variance-authority";
import { AlertTriangle, CheckCircle2, CircleDot, Clock, Info, type LucideIcon } from "lucide-react";
import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "@/lib/cn";

const statusIndicatorVariants = cva(
  "inline-flex items-center gap-1.5 rounded-[6px] border px-2.5 py-1 text-xs font-medium",
  {
    variants: {
      variant: {
        hazard: "border-hazard-border bg-hazard-bg text-hazard-text",
        pending_verification: "border-pending-border bg-pending-bg text-pending-text",
        verified_repair: "border-verified-border bg-verified-bg text-verified-text",
        info: "border-info-border bg-info-bg text-info-text",
        neutral: "border-border bg-subtle text-foreground",
      },
    },
    defaultVariants: {
      variant: "neutral",
    },
  },
);

const STATUS_ICONS: Record<
  NonNullable<VariantProps<typeof statusIndicatorVariants>["variant"]>,
  LucideIcon
> = {
  hazard: AlertTriangle,
  pending_verification: Clock,
  verified_repair: CheckCircle2,
  info: Info,
  neutral: CircleDot,
};

export interface StatusIndicatorProps
  extends HTMLAttributes<HTMLSpanElement>, VariantProps<typeof statusIndicatorVariants> {
  label: string;
  icon?: ReactNode;
}

export function StatusIndicator({
  variant = "neutral",
  label,
  icon,
  className,
  ...props
}: StatusIndicatorProps) {
  const resolvedVariant = variant ?? "neutral";
  const Icon = STATUS_ICONS[resolvedVariant];

  return (
    <span
      className={cn(statusIndicatorVariants({ variant: resolvedVariant, className }))}
      {...props}
    >
      {icon ?? <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
      <span>{label}</span>
    </span>
  );
}
