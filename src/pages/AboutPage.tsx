import { BookOpen, Home } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { DevelopmentNotice } from "@/components/layout/DevelopmentNotice";
import { PageContainer } from "@/components/layout/PageContainer";
import { PageHeader } from "@/components/layout/PageHeader";
import { Button, Card, CardContent, CardHeader, CardTitle, StatusIndicator } from "@/components/ui";
import { ROUTE_PATHS } from "@/config/routes";

export function AboutPage() {
  const { t } = useTranslation("common");

  const sections = [
    {
      id: "problem",
      title: t("about.sections.problem.title"),
      body: t("about.sections.problem.body"),
    },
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
      id: "independence",
      title: t("about.sections.independence.title"),
      body: t("about.sections.independence.body"),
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
    <PageContainer variant="reading">
      <PageHeader
        badge={<StatusIndicator variant="info" label={t("about.badge")} />}
        title={t("about.title")}
        description={t("about.description")}
      />

      <DevelopmentNotice
        badgeLabel={t("about.devNoticeBadge")}
        message={t("about.devNoticeMessage")}
      />

      <div className="flex flex-col gap-4">
        {sections.map((section) => (
          <Card key={section.id}>
            <CardHeader>
              <CardTitle>{section.title}</CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-sm leading-relaxed text-muted sm:text-base">{section.body}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4">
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
