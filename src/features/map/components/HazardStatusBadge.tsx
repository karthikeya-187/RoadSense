import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  HelpCircle,
  RotateCcw,
  ShieldAlert,
  Wrench,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { StatusIndicator } from "@/components/ui/StatusIndicator";
import { HAZARD_STATUS_VISUALS } from "@/features/map/config/mapConfig";
import type { PublicHazardLifecycleStatus } from "@/features/map/types";

interface HazardStatusBadgeProps {
  status: PublicHazardLifecycleStatus;
  className?: string;
}

function renderStatusIcon(status: PublicHazardLifecycleStatus) {
  switch (status) {
    case "reported":
      return <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
    case "verified_active":
      return <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
    case "repair_reported":
      return <Wrench className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
    case "awaiting_verification":
      return <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
    case "repair_verified":
      return <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
    case "stale":
      return <HelpCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
    case "reopened":
      return <RotateCcw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
  }
}

export function HazardStatusBadge({ status, className }: HazardStatusBadgeProps) {
  const { t } = useTranslation("common");
  const spec = HAZARD_STATUS_VISUALS[status];

  return (
    <StatusIndicator
      variant={spec.badgeVariant}
      label={t(spec.translationKey)}
      icon={renderStatusIcon(status)}
      className={className}
    />
  );
}
