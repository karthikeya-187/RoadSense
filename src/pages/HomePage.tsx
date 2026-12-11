import {
  AlertCircle,
  AlertTriangle,
  BookOpen,
  Camera,
  CheckCircle2,
  Compass,
  GitCompareArrows,
  Info,
  Map,
  MapPin,
  ShieldAlert,
  ShieldCheck,
  Users,
  Wrench,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { PageContainer } from "@/components/layout/PageContainer";
import { PageHeader } from "@/components/layout/PageHeader";
import { Button, EmptyState, LoadingIndicator, StatusIndicator } from "@/components/ui";
import { ROUTE_PATHS } from "@/config/routes";
import { useOptionalAuth } from "@/features/auth/hooks/useAuth";
import { useConnectivity } from "@/features/offline/hooks/useConnectivity";
import {
  fetchMyReports,
  fetchReportingEligibility,
} from "@/features/reporting/services/reportingService";
import type { MyHazardReportRecord, ReportingEligibility } from "@/features/reporting/types";
import { getModerationBadgeVariant } from "@/features/reporting/utils/reportStatus";

function formatReportDate(iso: string, language: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return new Intl.DateTimeFormat(language === "te" ? "te-IN" : "en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(date);
}

export function HomePage() {
  const { t, i18n } = useTranslation("common");
  const auth = useOptionalAuth();
  const { draftCount } = useConnectivity();
  const isAuthenticated = auth?.status === "authenticated";
  const displayName = auth?.profile?.displayName?.trim() || "";
  const isTelugu = i18n.resolvedLanguage === "te";

  const [recentReports, setRecentReports] = useState<MyHazardReportRecord[]>([]);
  const [totalReports, setTotalReports] = useState<number>(0);
  const [eligibility, setEligibility] = useState<ReportingEligibility | null>(null);
  const [isLoadingDashboard, setIsLoadingDashboard] = useState(false);

  useEffect(() => {
    if (!isAuthenticated) {
      return;
    }

    let cancelled = false;

    const loadDashboardData = async () => {
      await Promise.resolve();
      if (cancelled) {
        return;
      }
      setIsLoadingDashboard(true);
      try {
        const [reportsRes, eligibilityRes] = await Promise.all([
          fetchMyReports(4, 0),
          fetchReportingEligibility(),
        ]);
        if (cancelled) {
          return;
        }
        if (reportsRes.ok && reportsRes.data) {
          setRecentReports(reportsRes.data.reports);
          setTotalReports(reportsRes.data.totalCount);
        }
        if (eligibilityRes.ok && eligibilityRes.data) {
          setEligibility(eligibilityRes.data);
        }
      } finally {
        if (!cancelled) {
          setIsLoadingDashboard(false);
        }
      }
    };

    void loadDashboardData();

    return () => {
      cancelled = true;
    };
  }, [isAuthenticated]);

  const workflowStages = [
    { icon: Camera, text: t("home.workflow.steps.one") },
    { icon: GitCompareArrows, text: t("home.workflow.steps.two") },
    { icon: Users, text: t("home.workflow.steps.three") },
    { icon: Wrench, text: t("home.workflow.steps.four") },
  ];

  const safetyItems = [
    t("home.safety.items.incomplete"),
    t("home.safety.items.unverifiedSingleReport"),
    t("home.safety.items.absenceNotSafe"),
    t("home.safety.items.noGovernmentGuarantee"),
    t("home.safety.items.notEmergency"),
  ];

  const accessSummaryText = eligibility
    ? eligibility.isEligible
      ? t("home.dashboard.metrics.accessOpen")
      : t("home.dashboard.metrics.accessRestricted")
    : t("home.dashboard.metrics.accessPendingCheck");

  const greetingTitle = displayName
    ? t("home.dashboard.greetingNamed", { name: displayName })
    : t("home.dashboard.greetingDefault");

  return (
    <PageContainer variant="wide">
      <PageHeader
        title={greetingTitle}
        description={t("home.dashboard.subtitle")}
        actions={
          <>
            <Button asChild variant="primary" size="md">
              <Link to={ROUTE_PATHS.report}>
                <AlertTriangle className="h-4 w-4" aria-hidden="true" />
                <span>{t("home.availability.reportCta")}</span>
              </Link>
            </Button>
            <Button asChild variant="outline" size="md">
              <Link to={ROUTE_PATHS.map}>
                <Map className="h-4 w-4" aria-hidden="true" />
                <span>{t("home.availability.mapCta")}</span>
              </Link>
            </Button>
          </>
        }
        meta={
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-muted">
            <span className="inline-flex items-center gap-1.5">
              <MapPin className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
              <span className="font-medium text-foreground">{t("home.pilotRegionValue")}</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Info className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
              <span>{t("home.independentNotice")}</span>
            </span>
          </div>
        }
      />

      <section
        aria-label={t("home.availability.title")}
        className="grid grid-cols-1 divide-y divide-border border-y border-border sm:grid-cols-2 sm:divide-x sm:divide-y-0 lg:grid-cols-4"
      >
        <div className="flex flex-col gap-1 py-4 sm:pr-5">
          <span className="text-xs font-medium text-muted">
            {t("home.dashboard.metrics.submittedLabel")}
          </span>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-2xl font-semibold tracking-tight text-foreground tabular-nums">
              {totalReports}
            </span>
            <Link
              to={ROUTE_PATHS.myReports}
              className="text-xs font-medium text-accent hover:underline"
            >
              {t("home.dashboard.metrics.viewAll")}
            </Link>
          </div>
        </div>

        <div className="flex flex-col gap-1 py-4 sm:px-5">
          <span className="text-xs font-medium text-muted">
            {t("home.dashboard.metrics.draftsLabel")}
          </span>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-2xl font-semibold tracking-tight text-foreground tabular-nums">
              {draftCount}
            </span>
            <Link
              to={ROUTE_PATHS.report}
              className="text-xs font-medium text-accent hover:underline"
            >
              {t("home.dashboard.metrics.manageDrafts")}
            </Link>
          </div>
        </div>

        <div className="flex flex-col gap-1 py-4 sm:pr-5 lg:px-5">
          <span className="text-xs font-medium text-muted">
            {t("home.dashboard.metrics.accessLabel")}
          </span>
          <p className="flex items-center gap-1.5 text-sm font-medium text-foreground">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
            <span>{accessSummaryText}</span>
          </p>
        </div>

        <div className="flex flex-col gap-1 py-4 sm:pl-5">
          <span className="text-xs font-medium text-muted">
            {t("home.dashboard.metrics.coverageLabel")}
          </span>
          <p className="text-sm font-medium text-foreground">
            {t("home.dashboard.metrics.coverageDetail")}
          </p>
        </div>
      </section>

      <div className="grid grid-cols-1 items-start gap-10 lg:grid-cols-12">
        <div className="flex flex-col gap-10 lg:col-span-8">
          <section aria-labelledby="recent-reports-heading" className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2
                id="recent-reports-heading"
                className="text-lg font-semibold tracking-tight text-foreground"
              >
                {t("home.dashboard.recentTitle")}
              </h2>
              {recentReports.length > 0 ? (
                <Button asChild variant="ghost" size="sm">
                  <Link to={ROUTE_PATHS.myReports}>{t("home.dashboard.metrics.viewAll")}</Link>
                </Button>
              ) : null}
            </div>

            {isLoadingDashboard && recentReports.length === 0 ? (
              <LoadingIndicator label={t("common.loading")} />
            ) : recentReports.length > 0 ? (
              <ul className="divide-y divide-border border-y border-border">
                {recentReports.map((report) => {
                  const categoryName = isTelugu ? report.categoryNameTe : report.categoryNameEn;
                  return (
                    <li
                      key={report.reportId}
                      className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="flex min-w-0 flex-col gap-1">
                        <div className="flex flex-wrap items-center gap-2.5">
                          <span className="text-sm font-semibold text-foreground">
                            {categoryName}
                          </span>
                          <StatusIndicator
                            variant={getModerationBadgeVariant(report.moderationState)}
                            label={t(`myReports.moderationStates.${report.moderationState}`)}
                          />
                        </div>
                        <p className="truncate text-sm text-muted">
                          {report.landmarkNote || t("home.dashboard.noLandmark")}
                        </p>
                        <span className="text-xs text-muted">
                          {formatReportDate(report.submittedAt, i18n.resolvedLanguage ?? "en")}
                        </span>
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-2">
                        <Button asChild variant="outline" size="sm">
                          <Link to={`${ROUTE_PATHS.myReports}/${report.reportId}`}>
                            {t("home.dashboard.viewRecord")}
                          </Link>
                        </Button>
                        {report.linkedPublicHazardId ? (
                          <Button asChild variant="ghost" size="sm">
                            <Link to={`/hazards/${report.linkedPublicHazardId}`}>
                              {t("home.dashboard.viewPublicHazard")}
                            </Link>
                          </Button>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <EmptyState
                icon={<Compass className="h-5 w-5" aria-hidden="true" />}
                title={t("home.dashboard.recentEmptyTitle")}
                description={t("home.dashboard.recentEmptyDescription")}
                action={
                  <div className="flex flex-wrap items-center gap-3">
                    <Button asChild variant="primary" size="sm">
                      <Link to={ROUTE_PATHS.report}>
                        <AlertTriangle className="h-4 w-4" aria-hidden="true" />
                        <span>{t("home.availability.reportCta")}</span>
                      </Link>
                    </Button>
                    <Button asChild variant="outline" size="sm">
                      <Link to={ROUTE_PATHS.map}>
                        <Map className="h-4 w-4" aria-hidden="true" />
                        <span>{t("home.availability.mapCta")}</span>
                      </Link>
                    </Button>
                  </div>
                }
              />
            )}
          </section>

          <section aria-labelledby="workflow-heading" className="flex flex-col gap-4">
            <div className="flex flex-col gap-1">
              <h2
                id="workflow-heading"
                className="text-lg font-semibold tracking-tight text-foreground"
              >
                {t("home.workflow.title")}
              </h2>
              <p className="text-sm text-muted">{t("home.workflow.subtitle")}</p>
            </div>
            <ul className="divide-y divide-border border-y border-border">
              {workflowStages.map((stage, index) => {
                const StageIcon = stage.icon;
                return (
                  <li key={index} className="flex items-start gap-3.5 py-3.5">
                    <StageIcon className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
                    <span className="text-sm leading-relaxed text-foreground">{stage.text}</span>
                  </li>
                );
              })}
            </ul>
          </section>
        </div>

        <aside
          aria-label={t("home.safety.title")}
          className="flex flex-col gap-8 lg:col-span-4 lg:border-l lg:border-border lg:pl-8"
        >
          <section className="flex flex-col gap-3">
            <h2 className="text-base font-semibold tracking-tight text-foreground">
              {t("home.availability.title")}
            </h2>
            <p className="text-sm leading-relaxed text-muted">{t("home.availability.subtitle")}</p>
            <p className="text-sm leading-relaxed text-muted">{t("home.pilot.description")}</p>
            <div className="flex flex-wrap gap-2 pt-1">
              <Button asChild variant="outline" size="sm">
                <Link to={ROUTE_PATHS.about}>
                  <Info className="h-4 w-4" aria-hidden="true" />
                  <span>{t("home.availability.aboutCta")}</span>
                </Link>
              </Button>
              <Button asChild variant="outline" size="sm">
                <Link to={ROUTE_PATHS.guide}>
                  <BookOpen className="h-4 w-4" aria-hidden="true" />
                  <span>{t("home.availability.guideCta")}</span>
                </Link>
              </Button>
            </div>
          </section>

          <section className="flex flex-col gap-3 border-t border-border pt-6">
            <h2 className="text-base font-semibold tracking-tight text-foreground">
              {t("home.safety.title")}
            </h2>
            <p className="text-xs leading-relaxed text-muted">{t("home.safety.subtitle")}</p>
            <ul className="flex flex-col gap-3 pt-1">
              {safetyItems.map((item, index) => (
                <li key={index} className="flex items-start gap-2.5 text-sm text-muted">
                  <ShieldAlert
                    className="mt-0.5 h-4 w-4 shrink-0 text-pending-text"
                    aria-hidden="true"
                  />
                  <span className="leading-relaxed">{item}</span>
                </li>
              ))}
            </ul>
          </section>

          <section className="flex flex-col gap-3 border-t border-border pt-6 text-xs leading-relaxed text-muted">
            <div className="flex items-start gap-2.5">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
              <span>{t("home.pilot.noCoverageDataNote")}</span>
            </div>
            <div className="flex items-start gap-2.5">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
              <span>{t("home.principles.evidenceDetail")}</span>
            </div>
          </section>
        </aside>
      </div>
    </PageContainer>
  );
}
