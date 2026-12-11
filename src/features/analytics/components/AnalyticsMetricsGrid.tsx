import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Clock,
  Layers,
  Repeat,
  ShieldCheck,
  Wrench,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import type { AnalyticsOverviewMetrics } from "@/features/analytics/types";
import { formatResolutionDuration } from "@/features/analytics/utils/formatters";
import { cn } from "@/lib/cn";

interface AnalyticsMetricsGridProps {
  overview: AnalyticsOverviewMetrics;
}

interface MetricCardItem {
  id: string;
  label: string;
  value: string;
  helper: string;
  accentClass: string;
  icon: typeof Layers;
}

export function AnalyticsMetricsGrid({ overview }: AnalyticsMetricsGridProps) {
  const { t, i18n } = useTranslation("common");
  const language = i18n.resolvedLanguage ?? "en";
  const numLocale = language === "te" ? "te-IN" : "en-IN";
  const formatCount = (n: number) => new Intl.NumberFormat(numLocale).format(n);

  const items: MetricCardItem[] = [
    {
      id: "total-published",
      label: t("analytics.metrics.totalPublished.label"),
      value: formatCount(overview.totalPublishedHazards),
      helper: t("analytics.metrics.totalPublished.helper", {
        reports: formatCount(overview.submittedPublishedReports),
      }),
      accentClass: "border-info-border bg-info-bg/50 text-info-text",
      icon: Layers,
    },
    {
      id: "community-confirmed",
      label: t("analytics.metrics.communityConfirmed.label"),
      value: formatCount(overview.communityConfirmedHazards),
      helper: t("analytics.metrics.communityConfirmed.helper"),
      accentClass: "border-hazard-border bg-hazard-bg/50 text-hazard-text",
      icon: ShieldCheck,
    },
    {
      id: "active-disputed",
      label: t("analytics.metrics.activeAndDisputed.label"),
      value: formatCount(overview.activeAndDisputedHazards),
      helper: t("analytics.metrics.activeAndDisputed.helper", {
        open: formatCount(overview.activeOpenHazards),
        disputed: formatCount(overview.disputedHazards),
      }),
      accentClass: "border-pending-border bg-pending-bg/50 text-pending-text",
      icon: AlertTriangle,
    },
    {
      id: "repair-claims-pending",
      label: t("analytics.metrics.repairClaimsPending.label"),
      value: formatCount(overview.repairClaimsAwaitingVerification),
      helper: t("analytics.metrics.repairClaimsPending.helper", {
        hazards: formatCount(overview.repairReportedHazards),
      }),
      accentClass: "border-info-border bg-info-bg/40 text-info-text",
      icon: Wrench,
    },
    {
      id: "community-resolved",
      label: t("analytics.metrics.communityResolved.label"),
      value: formatCount(overview.communityResolvedHazards),
      helper: t("analytics.metrics.communityResolved.helper"),
      accentClass: "border-verified-border bg-verified-bg/60 text-verified-text",
      icon: CheckCircle2,
    },
    {
      id: "stale",
      label: t("analytics.metrics.stale.label"),
      value: formatCount(overview.staleHazards),
      helper: t("analytics.metrics.stale.helper"),
      accentClass: "border-border bg-subtle/60 text-muted",
      icon: Archive,
    },
    {
      id: "recurring",
      label: t("analytics.metrics.recurring.label"),
      value: formatCount(overview.recurringHazards),
      helper: t("analytics.metrics.recurring.helper"),
      accentClass: "border-hazard-border bg-hazard-bg/40 text-hazard-text",
      icon: Repeat,
    },
    {
      id: "median-resolution",
      label: t("analytics.metrics.medianResolution.label"),
      value: formatResolutionDuration(overview.medianHoursToCommunityResolution, language, t),
      helper:
        overview.resolvedSampleCount > 0
          ? t("analytics.metrics.medianResolution.helperWithSample", {
              count: formatCount(overview.resolvedSampleCount),
            })
          : t("analytics.metrics.medianResolution.helperEmpty"),
      accentClass: "border-verified-border bg-verified-bg/40 text-verified-text",
      icon: Clock,
    },
  ];

  return (
    <section aria-labelledby="analytics-kpi-heading" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="analytics-kpi-heading" className="text-lg font-semibold text-foreground">
          {t("analytics.metrics.sectionTitle")}
        </h2>
        <p className="text-xs text-muted">{t("analytics.metrics.sectionSubtitle")}</p>
      </div>

      <div className="grid grid-cols-1 divide-y divide-border border border-border bg-card sm:grid-cols-2 sm:divide-x lg:grid-cols-4">
        {items.map((item, index) => {
          const Icon = item.icon;
          return (
            <div
              key={item.id}
              className={cn(
                "flex h-full flex-col justify-between gap-3 p-4",
                index >= 4 && "lg:border-t lg:border-border",
              )}
            >
              <div className="flex items-start justify-between gap-2">
                <span className="text-xs font-medium text-muted">{item.label}</span>
                <span
                  className={cn(
                    "inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[5px] border",
                    item.accentClass,
                  )}
                >
                  <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                </span>
              </div>
              <div className="flex flex-col gap-1">
                <p className="text-2xl font-semibold tracking-tight text-foreground tabular-nums">
                  {item.value}
                </p>
                <p className="text-xs leading-relaxed text-muted">{item.helper}</p>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
