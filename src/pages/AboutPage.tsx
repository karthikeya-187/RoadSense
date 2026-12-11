import { BookOpen, Home, Map } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { DevelopmentNotice } from "@/components/layout/DevelopmentNotice";
import { PageContainer } from "@/components/layout/PageContainer";
import { PageHeader } from "@/components/layout/PageHeader";
import { Button } from "@/components/ui";
import { ROUTE_PATHS } from "@/config/routes";

export function AboutPage() {
  const { t } = useTranslation("common");

  const sections = [
    {
      id: "duplicates",
      title: t("about.sections.duplicates.title"),
      body: t("about.sections.duplicates.body"),
    },
    {
      id: "verification",
      title: t("about.sections.verification.title"),
      body: t("about.sections.verification.body"),
    },
    {
      id: "repairs",
      title: t("about.sections.repairs.title"),
      body: t("about.sections.repairs.body"),
    },
    {
      id: "recurring",
      title: t("about.sections.recurring.title"),
      body: t("about.sections.recurring.body"),
    },
    {
      id: "pilot",
      title: t("about.sections.pilot.title"),
      body: t("about.sections.pilot.body"),
    },
    {
      id: "limitations",
      title: t("about.sections.limitations.title"),
      body: t("about.sections.limitations.body"),
    },
    {
      id: "status",
      title: t("about.sections.status.title"),
      body: t("about.sections.status.body"),
    },
  ];

  return (
    <PageContainer variant="standard">
      <PageHeader
        title={t("about.title")}
        description={t("about.description")}
        actions={
          <>
            <Button asChild variant="primary" size="sm">
              <Link to={ROUTE_PATHS.guide}>
                <BookOpen className="h-4 w-4" aria-hidden="true" />
                <span>{t("about.actions.guide")}</span>
              </Link>
            </Button>
            <Button asChild variant="outline" size="sm">
              <Link to={ROUTE_PATHS.map}>
                <Map className="h-4 w-4" aria-hidden="true" />
                <span>{t("about.actions.map")}</span>
              </Link>
            </Button>
          </>
        }
      />

      <DevelopmentNotice
        badgeLabel={t("about.devNoticeBadge")}
        message={t("about.devNoticeMessage")}
      />

      <section
        aria-labelledby="about-mission-heading"
        className="grid grid-cols-1 items-center gap-8 border-b border-border pb-8 lg:grid-cols-12"
      >
        <div className="flex flex-col gap-5 lg:col-span-7">
          <div>
            <h2
              id="about-mission-heading"
              className="text-xl font-semibold tracking-tight text-foreground sm:text-2xl"
            >
              {t("about.sections.problem.title")}
            </h2>
            <p className="mt-2.5 text-sm leading-relaxed text-muted sm:text-base">
              {t("about.sections.problem.body")}
            </p>
          </div>
          <div className="border-t border-border pt-5">
            <h2 className="text-lg font-semibold tracking-tight text-foreground">
              {t("about.sections.independence.title")}
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-muted sm:text-base">
              {t("about.sections.independence.body")}
            </p>
          </div>
        </div>

        <figure className="flex flex-col gap-2.5 lg:col-span-5">
          <img
            src="/assets/landing/images/p3.webp"
            alt={t("about.media.surfaceCaption")}
            loading="lazy"
            decoding="async"
            className="aspect-[16/10] w-full rounded-[8px] border border-border object-cover"
          />
          <figcaption className="text-xs leading-relaxed text-muted">
            {t("about.media.surfaceCaption")}
          </figcaption>
        </figure>
      </section>

      <div className="grid grid-cols-1 items-start gap-8 lg:grid-cols-12">
        <div className="divide-y divide-border lg:col-span-8">
          {sections.map((section) => (
            <section
              key={section.id}
              aria-labelledby={`about-section-${section.id}`}
              className="grid grid-cols-1 gap-3 py-6 first:pt-0 md:grid-cols-12 md:gap-6"
            >
              <h2
                id={`about-section-${section.id}`}
                className="text-base font-semibold text-foreground md:col-span-4"
              >
                {section.title}
              </h2>
              <p className="text-sm leading-relaxed text-muted sm:text-base md:col-span-8">
                {section.body}
              </p>
            </section>
          ))}
        </div>

        <figure className="flex flex-col gap-2.5 lg:sticky lg:top-20 lg:col-span-4">
          <img
            src="/assets/landing/images/p1.webp"
            alt={t("about.media.signCaption")}
            loading="lazy"
            decoding="async"
            className="aspect-[4/3] w-full rounded-[8px] border border-border object-cover"
          />
          <figcaption className="text-xs leading-relaxed text-muted">
            {t("about.media.signCaption")}
          </figcaption>
        </figure>
      </div>

      <div className="flex flex-wrap items-center gap-3 border-t border-border pt-6">
        <Button asChild variant="primary" size="sm">
          <Link to={ROUTE_PATHS.guide}>
            <BookOpen className="h-4 w-4" aria-hidden="true" />
            <span>{t("about.actions.guide")}</span>
          </Link>
        </Button>
        <Button asChild variant="outline" size="sm">
          <Link to={ROUTE_PATHS.home}>
            <Home className="h-4 w-4" aria-hidden="true" />
            <span>{t("about.actions.home")}</span>
          </Link>
        </Button>
      </div>
    </PageContainer>
  );
}
