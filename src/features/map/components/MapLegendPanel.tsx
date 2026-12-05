import { Info, ShieldAlert } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/Card";
import type { PilotCoverageMetadata } from "@/features/map/types";

interface MapLegendPanelProps {
  pilotMetadata: PilotCoverageMetadata | null;
}

export function MapLegendPanel({ pilotMetadata }: MapLegendPanelProps) {
  const { t } = useTranslation("common");

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{t("map.legend.title")}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 text-xs text-muted">
        <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <li className="flex items-center gap-2">
            <span
              className="h-3.5 w-3.5 shrink-0 rounded-[4px] border border-border bg-[#DC2626]"
              aria-hidden="true"
            />
            <span className="text-foreground">{t("map.legend.activeHazard")}</span>
          </li>
          <li className="flex items-center gap-2">
            <span
              className="h-3.5 w-3.5 shrink-0 rounded-[4px] border border-border bg-[#D97706]"
              aria-hidden="true"
            />
            <span className="text-foreground">{t("map.legend.pendingVerification")}</span>
          </li>
          <li className="flex items-center gap-2">
            <span
              className="h-3.5 w-3.5 shrink-0 rounded-[4px] border border-border bg-[#15803D]"
              aria-hidden="true"
            />
            <span className="text-foreground">{t("map.legend.verifiedRepair")}</span>
          </li>
          <li className="flex items-center gap-2">
            <span
              className="h-3.5 w-3.5 shrink-0 rounded-[4px] border border-border bg-[#64748B] opacity-75"
              aria-hidden="true"
            />
            <span className="text-foreground">{t("map.legend.staleReport")}</span>
          </li>
          <li className="flex items-center gap-2">
            <span
              className="h-3.5 w-3.5 shrink-0 rounded-[4px] border border-border bg-[#142E4C]"
              aria-hidden="true"
            />
            <span className="text-foreground">{t("map.legend.clusterCountNote")}</span>
          </li>
          <li className="flex items-center gap-2">
            <span
              className="h-3.5 w-3.5 shrink-0 rounded-[4px] border border-border bg-[#0369A1]"
              aria-hidden="true"
            />
            <span className="text-foreground">{t("map.legend.userLocation")}</span>
          </li>
          <li className="flex items-center gap-2 sm:col-span-2">
            <span
              className="h-3.5 w-3.5 shrink-0 rounded-[4px] border border-dashed border-accent bg-accent/10"
              aria-hidden="true"
            />
            <span className="text-foreground">{t("map.legend.pilotCoverageArea")}</span>
          </li>
        </ul>

        <div className="flex items-start gap-2 rounded-[6px] border border-border bg-subtle/40 p-2.5 leading-relaxed">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
          <span>
            {pilotMetadata?.boundaryEnforcementActive
              ? t("map.notices.boundaryActive")
              : t("map.notices.boundaryPending")}
          </span>
        </div>

        <div className="flex items-start gap-2 rounded-[6px] border border-border bg-subtle/40 p-2.5 leading-relaxed">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-pending-text" aria-hidden="true" />
          <span>{t("map.notices.tileAttributionAndLanguage")}</span>
        </div>
      </CardContent>
    </Card>
  );
}
