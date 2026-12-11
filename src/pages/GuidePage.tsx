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
import { Button, StatusIndicator } from "@/components/ui";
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
    <PageContainer variant="standard">
      <PageHeader
        title={t("guide.title")}
        description={t("guide.description")}
        actions={
          <>
            <Button asChild variant="primary" size="sm">
              <Link to={ROUTE_PATHS.report}>
                <Camera className="h-4 w-4" aria-hidden="true" />
                <span>{t("guide.actions.report")}</span>
              </Link>
            </Button>
            <Button asChild variant="outline" size="sm">
              <Link to={ROUTE_PATHS.about}>
                <Info className="h-4 w-4" aria-hidden="true" />
                <span>{t("guide.actions.about")}</span>
              </Link>
            </Button>
          </>
        }
      />

      <section
        aria-labelledby="guide-safety-heading"
        className="rounded-[8px] border border-hazard-border bg-hazard-bg p-5 sm:p-6"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
          <h2 id="guide-safety-heading" className="text-lg font-semibold text-foreground">
            {t("guide.safety.title")}
          </h2>
          <StatusIndicator variant="hazard" label={t("guide.safety.statusBadge")} />
        </div>
        <p className="text-sm text-muted">{t("guide.safety.subtitle")}</p>
        <ul className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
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
      </section>

      <DevelopmentNotice
        badgeLabel={t("guide.devNoticeBadge")}
        message={t("guide.devNoticeMessage")}
      />

      <section aria-labelledby="guide-categories-heading" className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <h2
            id="guide-categories-heading"
            className="flex items-center gap-2 text-lg font-semibold text-foreground"
          >
            <AlertTriangle className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
            <span>{t("guide.categories.title")}</span>
          </h2>
          <p className="text-sm text-muted">{t("guide.categories.subtitle")}</p>
        </div>

        <dl className="grid grid-cols-1 divide-y divide-border border-y border-border sm:grid-cols-2 sm:divide-x sm:divide-y-0">
          {categories.map((category, index) => (
            <div
              key={category.title}
              className={`flex flex-col gap-1.5 py-5 sm:px-5 ${
                index >= 2 ? "sm:border-t sm:border-border" : ""
              } ${index % 2 === 0 ? "sm:pl-0" : "sm:pr-0"}`}
            >
              <dt className="text-sm font-semibold text-foreground">{category.title}</dt>
              <dd className="text-sm leading-relaxed text-muted">{category.detail}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section
        aria-labelledby="guide-evidence-heading"
        className="grid grid-cols-1 items-start gap-8 border-b border-border pb-8 lg:grid-cols-12"
      >
        <div className="flex flex-col gap-6 lg:col-span-7">
          <div>
            <h2
              id="guide-evidence-heading"
              className="flex items-center gap-2 text-lg font-semibold text-foreground"
            >
              <Camera className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
              <span>{t("guide.evidence.title")}</span>
            </h2>
            <p className="mt-2.5 text-sm leading-relaxed text-muted sm:text-base">
              {t("guide.evidence.captureBody")}
            </p>
          </div>

          <div className="flex items-start gap-3 border-t border-border pt-5">
            <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
            <div>
              <h3 className="text-sm font-semibold text-foreground">
                {t("guide.evidence.locationTitle")}
              </h3>
              <p className="mt-1 text-sm leading-relaxed text-muted">
                {t("guide.evidence.locationBody")}
              </p>
            </div>
          </div>

          <div className="flex items-start gap-3 border-t border-border pt-5">
            <Lock className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
            <div>
              <h3 className="text-sm font-semibold text-foreground">{t("guide.privacy.title")}</h3>
              <p className="mt-1 text-sm leading-relaxed text-muted">{t("guide.privacy.body")}</p>
            </div>
          </div>
        </div>

        <figure className="flex flex-col gap-2.5 lg:col-span-5">
          <img
            src="/assets/landing/images/p2.webp"
            alt={t("guide.media.framingCaption")}
            loading="lazy"
            decoding="async"
            className="aspect-[16/10] w-full rounded-[8px] border border-border object-cover"
          />
          <figcaption className="text-xs leading-relaxed text-muted">
            {t("guide.media.framingCaption")}
          </figcaption>
        </figure>
      </section>

      <section aria-labelledby="guide-verification-heading" className="flex flex-col gap-5">
        <h2
          id="guide-verification-heading"
          className="flex items-center gap-2 text-lg font-semibold text-foreground"
        >
          <CheckCircle2 className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
          <span>{t("guide.verification.title")}</span>
        </h2>

        <div className="grid grid-cols-1 gap-6 md:grid-cols-3">
          <div className="border-t border-border pt-4">
            <h3 className="text-sm font-semibold text-foreground">
              {t("guide.verification.duplicatesTitle")}
            </h3>
            <p className="mt-1.5 text-sm leading-relaxed text-muted">
              {t("guide.verification.duplicatesBody")}
            </p>
          </div>
          <div className="border-t border-border pt-4">
            <h3 className="text-sm font-semibold text-foreground">
              {t("guide.verification.confirmationsTitle")}
            </h3>
            <p className="mt-1.5 text-sm leading-relaxed text-muted">
              {t("guide.verification.confirmationsBody")}
            </p>
          </div>
          <div className="border-t border-border pt-4">
            <h3 className="text-sm font-semibold text-foreground">
              {t("guide.verification.repairsTitle")}
            </h3>
            <p className="mt-1.5 text-sm leading-relaxed text-muted">
              {t("guide.verification.repairsBody")}
            </p>
          </div>
        </div>
      </section>

      <div className="flex flex-wrap items-center gap-3 border-t border-border pt-6">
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
