import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Home,
  Info,
  Lock,
  MapPin,
  ShieldAlert,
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
  StatusIndicator,
} from "@/components/ui";
import { ROUTE_PATHS } from "@/config/routes";

export function GuidePage() {
  const { t } = useTranslation("common");

  const safetyRules = [
    t("guide.safety.rules.stoppedOrPassenger"),
    t("guide.safety.rules.noMovingTraffic"),
    t("guide.safety.rules.noPhoneWhileDriving"),
    t("guide.safety.rules.nonEmergency"),
  ];

  const categories = [
    {
      title: t("guide.categories.items.potholes.title"),
      detail: t("guide.categories.items.potholes.detail"),
    },
    {
      title: t("guide.categories.items.cracks.title"),
      detail: t("guide.categories.items.cracks.detail"),
    },
    {
      title: t("guide.categories.items.dividers.title"),
      detail: t("guide.categories.items.dividers.detail"),
    },
    {
      title: t("guide.categories.items.signs.title"),
      detail: t("guide.categories.items.signs.detail"),
    },
  ];

  return (
    <PageContainer variant="reading">
      <PageHeader
        badge={<StatusIndicator variant="info" label={t("guide.badge")} />}
        title={t("guide.title")}
        description={t("guide.description")}
      />

      <DevelopmentNotice
        badgeLabel={t("guide.devNoticeBadge")}
        message={t("guide.devNoticeMessage")}
      />

      <Card className="border-hazard-border">
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle>{t("guide.safety.title")}</CardTitle>
            <StatusIndicator variant="hazard" label={t("guide.safety.statusBadge")} />
          </div>
          <CardDescription>{t("guide.safety.subtitle")}</CardDescription>
        </CardHeader>
        <CardContent>
          <ul className="flex flex-col gap-3">
            {safetyRules.map((rule, index) => (
              <li key={index} className="flex items-start gap-2.5 text-sm text-foreground">
                <ShieldAlert
                  className="mt-0.5 h-4 w-4 shrink-0 text-hazard-text"
                  aria-hidden="true"
                />
                <span className="leading-relaxed">{rule}</span>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-accent" aria-hidden="true" />
            <CardTitle>{t("guide.categories.title")}</CardTitle>
          </div>
          <CardDescription>{t("guide.categories.subtitle")}</CardDescription>
        </CardHeader>
        <CardContent>
          <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {categories.map((category) => (
              <div
                key={category.title}
                className="flex flex-col gap-1 rounded-[6px] border border-border bg-subtle/40 p-3.5"
              >
                <dt className="text-sm font-semibold text-foreground">{category.title}</dt>
                <dd className="text-sm leading-relaxed text-muted">{category.detail}</dd>
              </div>
            ))}
          </dl>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <Camera className="h-4 w-4 text-accent" aria-hidden="true" />
            <CardTitle>{t("guide.evidence.title")}</CardTitle>
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-4 text-sm leading-relaxed text-muted">
          <p>{t("guide.evidence.captureBody")}</p>
          <div className="flex items-start gap-2.5 border-t border-border pt-3">
            <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
            <div>
              <h3 className="font-semibold text-foreground">{t("guide.evidence.locationTitle")}</h3>
              <p className="mt-1">{t("guide.evidence.locationBody")}</p>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-accent" aria-hidden="true" />
            <CardTitle>{t("guide.verification.title")}</CardTitle>
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-4 text-sm leading-relaxed text-muted">
          <div>
            <h3 className="font-semibold text-foreground">
              {t("guide.verification.duplicatesTitle")}
            </h3>
            <p className="mt-1">{t("guide.verification.duplicatesBody")}</p>
          </div>
          <div className="border-t border-border pt-3">
            <h3 className="font-semibold text-foreground">
              {t("guide.verification.confirmationsTitle")}
            </h3>
            <p className="mt-1">{t("guide.verification.confirmationsBody")}</p>
          </div>
          <div className="border-t border-border pt-3">
            <h3 className="font-semibold text-foreground">
              {t("guide.verification.repairsTitle")}
            </h3>
            <p className="mt-1">{t("guide.verification.repairsBody")}</p>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <Lock className="h-4 w-4 text-accent" aria-hidden="true" />
            <CardTitle>{t("guide.privacy.title")}</CardTitle>
          </div>
        </CardHeader>
        <CardContent>
          <p className="text-sm leading-relaxed text-muted">{t("guide.privacy.body")}</p>
        </CardContent>
      </Card>

      <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4">
        <Button asChild variant="primary" size="sm">
          <Link to={ROUTE_PATHS.report}>
            <Camera className="h-4 w-4" aria-hidden="true" />
            <span>{t("guide.actions.report")}</span>
          </Link>
        </Button>
        <Button asChild variant="outline" size="sm">
          <Link to={ROUTE_PATHS.home}>
            <Home className="h-4 w-4" aria-hidden="true" />
            <span>{t("guide.actions.home")}</span>
          </Link>
        </Button>
        <Button asChild variant="outline" size="sm">
          <Link to={ROUTE_PATHS.about}>
            <Info className="h-4 w-4" aria-hidden="true" />
            <span>{t("guide.actions.about")}</span>
          </Link>
        </Button>
      </div>
    </PageContainer>
  );
}
