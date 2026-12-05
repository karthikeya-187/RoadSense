import { AlertTriangle, CheckCircle2, Info } from "lucide-react";
import { cn } from "@/lib/cn";

export type AuthBannerTone = "error" | "success" | "info" | "warning";

interface AuthStatusBannerProps {
  tone: AuthBannerTone;
  message: string;
  className?: string;
}

const TONE_CLASSES: Record<AuthBannerTone, string> = {
  error: "border-hazard-border bg-hazard-bg text-hazard-text",
  success: "border-verified-border bg-verified-bg text-verified-text",
  warning: "border-pending-border bg-pending-bg text-pending-text",
  info: "border-info-border bg-info-bg text-info-text",
};

export function AuthStatusBanner({ tone, message, className }: AuthStatusBannerProps) {
  const Icon = tone === "success" ? CheckCircle2 : tone === "info" ? Info : AlertTriangle;
  const role = tone === "error" ? "alert" : "status";

  return (
    <div
      role={role}
      className={cn(
        "flex items-start gap-2.5 rounded-[6px] border px-3.5 py-2.5 text-sm leading-relaxed",
        TONE_CLASSES[tone],
        className,
      )}
    >
      <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <span>{message}</span>
    </div>
  );
}
