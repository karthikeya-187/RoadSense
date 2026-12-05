import { BookOpen, Home, Info } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { PageContainer } from "@/components/layout/PageContainer";
import { Button, ErrorState } from "@/components/ui";
import { ROUTE_PATHS } from "@/config/routes";

export function NotFoundPage() {
  const { t } = useTranslation("common");

  return (
    <PageContainer variant="reading" className="py-10 sm:py-16">
      <ErrorState
        headingLevel="h1"
        title={t("notFound.title")}
        description={t("notFound.description")}
        action={
          <div className="flex flex-wrap items-center gap-3">
            <Button asChild variant="primary" size="sm">
              <Link to={ROUTE_PATHS.home}>
                <Home className="h-4 w-4" aria-hidden="true" />
                <span>{t("notFound.action")}</span>
              </Link>
            </Button>
            <Button asChild variant="outline" size="sm">
              <Link to={ROUTE_PATHS.about}>
                <Info className="h-4 w-4" aria-hidden="true" />
                <span>{t("notFound.aboutAction")}</span>
              </Link>
            </Button>
            <Button asChild variant="outline" size="sm">
              <Link to={ROUTE_PATHS.guide}>
                <BookOpen className="h-4 w-4" aria-hidden="true" />
                <span>{t("notFound.guideAction")}</span>
              </Link>
            </Button>
          </div>
        }
      />
    </PageContainer>
  );
}
