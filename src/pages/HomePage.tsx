import {
  AlertCircle,
  AlertTriangle,
  BookOpen,
  Compass,
  Info,
  Map,
  MapPin,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { DevelopmentNotice } from "@/components/layout/DevelopmentNotice";
import { PageContainer } from "@/components/layout/PageContainer";
import { PageHeader } from "@/components/layout/PageHeader";
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  EmptyState,
  StatusIndicator,
} from "@/components/ui";
import { ROUTE_PATHS } from "@/config/routes";

export function HomePage() {
  const { t } = useTranslation("common");

  const workflowSteps = [
    t("home.workflow.steps.one"),
    t("home.workflow.steps.two"),
    t("home.workflow.steps.three"),
    t("home.workflow.steps.four"),
  ];

  const safetyItems = [
    t("home.safety.items.incomplete"),
    t("home.safety.items.unverifiedSingleReport"),
    t("home.safety.items.absenceNotSafe"),
    t("home.safety.items.noGovernmentGuarantee"),
    t("home.safety.items.notEmergency"),
  ];

  return (
    <PageContainer variant="standard">
      <PageHeader
        badge={<StatusIndicator variant="info" label={t("home.developmentBadge")} />}
        title={t("home.headline")}
        description={t("home.description")}
        meta={
          <div className="flex flex-wrap items-center gap-2.5 text-sm">
            <span className="inline-flex items-center gap-2 rounded-[6px] border border-border bg-card px-3 py-1.5">
              <MapPin className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
              <span className="text-muted">{t("home.pilotRegionLabel")}:</span>
              <span className="font-medium text-foreground">{t("home.pilotRegionValue")}</span>
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-[6px] border border-border bg-subtle px-3 py-1.5 text-xs font-medium text-muted">
              <Info className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
              <span>{t("home.independentNotice")}</span>
            </span>
          </div>
        }
      />

      <DevelopmentNotice
        badgeLabel={t("home.intro.noticeBadge")}
        message={t("home.intro.problemStatement")}
      />

      <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-12">
        <div className="flex flex-col gap-6 xl:col-span-7">
          <Card>
            <CardHeader>
              <CardTitle>{t("home.availability.title")}</CardTitle>
              <CardDescription>{t("home.availability.subtitle")}</CardDescription>
            </CardHeader>
            <CardContent>
              <EmptyState
                icon={<Compass className="h-5 w-5" aria-hidden="true" />}
                title={t("home.availability.emptyTitle")}
                description={t("home.availability.emptyDescription")}
                action={
                  <div className="flex flex-wrap items-center gap-3">
                    <Button asChild variant="primary" size="sm">
                      <Link to={ROUTE_PATHS.map}>
                        <Map className="h-4 w-4" aria-hidden="true" />
                        <span>{t("home.availability.mapCta")}</span>
                      </Link>
                    </Button>
                    <Button asChild variant="outline" size="sm">
                      <Link to={ROUTE_PATHS.report}>
                        <AlertTriangle className="h-4 w-4" aria-hidden="true" />
                        <span>{t("home.availability.reportCta")}</span>
                      </Link>
                    </Button>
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
                }
              />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <CardTitle>{t("home.workflow.title")}</CardTitle>
                <StatusIndicator
                  variant="pending_verification"
                  label={t("home.workflow.plannedBadge")}
                />
              </div>
              <CardDescription>{t("home.workflow.subtitle")}</CardDescription>
            </CardHeader>
            <CardContent>
              <ol className="flex flex-col gap-3">
                {workflowSteps.map((stepText, index) => (
                  <li
                    key={index}
                    className="flex items-start gap-3 rounded-[6px] border border-border bg-subtle/40 p-3"
                  >
                    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[4px] bg-primary text-xs font-semibold text-primary-foreground">
                      {index + 1}
                    </span>
                    <span className="text-sm leading-relaxed text-foreground">{stepText}</span>
                  </li>
                ))}
              </ol>
            </CardContent>
          </Card>
        </div>

        <div className="flex flex-col gap-6 xl:col-span-5">
          <Card>
            <CardHeader>
              <CardTitle>{t("home.safety.title")}</CardTitle>
              <CardDescription>{t("home.safety.subtitle")}</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <ul className="flex flex-col gap-3">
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
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>{t("home.pilot.title")}</CardTitle>
              <CardDescription>{t("home.pilot.subtitle")}</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <p className="text-sm leading-relaxed text-muted">{t("home.pilot.description")}</p>
              <div className="flex flex-col gap-2 border-t border-border pt-3">
                <p className="text-xs font-semibold tracking-wide text-foreground uppercase">
                  {t("home.lifecycleTitle")}
                </p>
                <div className="flex flex-wrap gap-2">
                  <StatusIndicator variant="hazard" label={t("home.statuses.hazard.label")} />
                  <StatusIndicator
                    variant="pending_verification"
                    label={t("home.statuses.pending.label")}
                  />
                  <StatusIndicator
                    variant="verified_repair"
                    label={t("home.statuses.verified.label")}
                  />
                </div>
              </div>
              <div className="flex items-start gap-2 rounded-[6px] border border-border bg-subtle/50 p-3 text-xs leading-relaxed text-muted">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
                <span>{t("home.pilot.noCoverageDataNote")}</span>
              </div>
              <div className="flex items-start gap-2 rounded-[6px] border border-border bg-subtle/50 p-3 text-xs leading-relaxed text-muted">
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
                <span>{t("home.principles.evidenceDetail")}</span>
              </div>
            </CardContent>
          </Card>
        </div>
      </div>
    </PageContainer>
  );
}
