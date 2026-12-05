import { Calendar, CheckCircle2, ExternalLink, Info, MapPin, Navigation } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { Button } from "@/components/ui/Button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/Card";
import { HazardStatusBadge } from "@/features/map/components/HazardStatusBadge";
import { HazardVerificationPanel } from "@/features/map/components/HazardVerificationPanel";
import { FALLBACK_CATEGORY_TRANSLATION_KEYS } from "@/features/map/config/mapConfig";
import type { HazardCategoryRow, PublishedHazardMapRecord } from "@/features/map/types";
import { formatCoordinates } from "@/features/map/utils/geo";

interface HazardDetailsPanelProps {
  hazard: PublishedHazardMapRecord | null;
  categories: readonly HazardCategoryRow[];
}

function formatObservedDate(iso: string, language: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return new Intl.DateTimeFormat(language === "te" ? "te-IN" : "en-IN", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

export function HazardDetailsPanel({ hazard, categories }: HazardDetailsPanelProps) {
  const { t, i18n } = useTranslation("common");
  const isTelugu = i18n.resolvedLanguage === "te";

  if (!hazard) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("map.details.title")}</CardTitle>
          <CardDescription>{t("map.details.selectPrompt")}</CardDescription>
        </CardHeader>
      </Card>
    );
  }

  const matchedCategory = categories.find((c) => c.id === hazard.categoryId);
  const categoryLabel = matchedCategory
    ? isTelugu
      ? matchedCategory.name_te
      : matchedCategory.name_en
    : t(FALLBACK_CATEGORY_TRANSLATION_KEYS[hazard.categoryCode] ?? "map.details.unknownCategory");

  const severityDisplay =
    hazard.estimatedSeverity !== null
      ? t("map.details.severityValue", {
          level: hazard.estimatedSeverity,
          uncertainty: hazard.severityUncertainty,
        })
      : t("map.details.unavailable");

  const confidenceDisplay =
    hazard.evidenceConfidence !== null
      ? t("map.details.confidenceValue", {
          score: Math.round(hazard.evidenceConfidence * 100),
          status: hazard.confidenceStatus,
        })
      : t("map.details.unavailable");

  const accuracyDisplay =
    hazard.locationAccuracyMeters !== null
      ? t("map.details.accuracyMeters", { meters: Math.round(hazard.locationAccuracyMeters) })
      : t("map.details.unavailable");

  return (
    <Card aria-live="polite">
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex flex-col gap-1">
            <CardTitle className="text-base">{categoryLabel}</CardTitle>
            <CardDescription>{t("map.details.publicRecordSubtitle")}</CardDescription>
          </div>
          <HazardStatusBadge status={hazard.lifecycleStatus} />
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 text-sm">
        {hazard.lifecycleStatus === "stale" ? (
          <div className="flex items-start gap-2 rounded-[6px] border border-border bg-subtle/60 p-2.5 text-xs text-muted">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-pending-text" aria-hidden="true" />
            <span>{t("map.details.staleNotice")}</span>
          </div>
        ) : null}

        {hazard.lifecycleStatus === "repair_verified" ? (
          <div className="flex items-start gap-2 rounded-[6px] border border-verified-border bg-verified-bg p-2.5 text-xs text-verified-text">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{t("map.details.repairedNotice")}</span>
          </div>
        ) : null}

        <dl className="grid grid-cols-1 gap-2.5 text-xs sm:grid-cols-2">
          <div className="rounded-[6px] border border-border bg-subtle/30 p-2.5">
            <dt className="flex items-center gap-1.5 font-medium text-muted">
              <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t("map.details.coordinatesLabel")}</span>
            </dt>
            <dd className="mt-1 font-mono text-foreground">
              {formatCoordinates(hazard.latitude, hazard.longitude)}
            </dd>
          </div>

          <div className="rounded-[6px] border border-border bg-subtle/30 p-2.5">
            <dt className="flex items-center gap-1.5 font-medium text-muted">
              <Navigation className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t("map.details.accuracyLabel")}</span>
            </dt>
            <dd className="mt-1 text-foreground">{accuracyDisplay}</dd>
          </div>

          <div className="rounded-[6px] border border-border bg-subtle/30 p-2.5">
            <dt className="flex items-center gap-1.5 font-medium text-muted">
              <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t("map.details.firstObservedLabel")}</span>
            </dt>
            <dd className="mt-1 text-foreground">
              {formatObservedDate(hazard.firstObservedAt, i18n.resolvedLanguage ?? "en")}
            </dd>
          </div>

          <div className="rounded-[6px] border border-border bg-subtle/30 p-2.5">
            <dt className="flex items-center gap-1.5 font-medium text-muted">
              <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t("map.details.lastObservedLabel")}</span>
            </dt>
            <dd className="mt-1 text-foreground">
              {formatObservedDate(hazard.lastObservedAt, i18n.resolvedLanguage ?? "en")}
            </dd>
          </div>

          <div className="rounded-[6px] border border-border bg-subtle/30 p-2.5">
            <dt className="font-medium text-muted">{t("map.details.severityLabel")}</dt>
            <dd className="mt-1 text-foreground">{severityDisplay}</dd>
          </div>

          <div className="rounded-[6px] border border-border bg-subtle/30 p-2.5">
            <dt className="font-medium text-muted">{t("map.details.confidenceLabel")}</dt>
            <dd className="mt-1 text-foreground">{confidenceDisplay}</dd>
          </div>

          <div className="rounded-[6px] border border-border bg-subtle/30 p-2.5 sm:col-span-2">
            <dt className="font-medium text-muted">{t("map.details.confirmationsLabel")}</dt>
            <dd className="mt-1 text-foreground">
              {t("map.details.confirmationsSummary", {
                confirmations: hazard.independentConfirmationCount,
                reports: hazard.reportCount,
              })}
            </dd>
          </div>
        </dl>

        <HazardVerificationPanel hazardId={hazard.id} />

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <Button asChild variant="outline" size="sm">
            <Link to={`/hazards/${hazard.id}`}>
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t("map.details.openFullRecord")}</span>
            </Link>
          </Button>
          {hazard.lifecycleStatus !== "repair_verified" &&
          hazard.lifecycleStatus !== "repair_reported" &&
          hazard.lifecycleStatus !== "awaiting_verification" ? (
            <Button asChild variant="secondary" size="sm">
              <Link to={`/hazards/${hazard.id}/repair`}>
                <span>{t("repairs.actions.reportRepair")}</span>
              </Link>
            </Button>
          ) : null}
        </div>

        <p className="text-xs leading-relaxed text-muted">{t("map.details.repairFollowupNote")}</p>
      </CardContent>
    </Card>
  );
}
