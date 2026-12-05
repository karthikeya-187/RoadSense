import { useEffect, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { PageContainer } from "@/components/layout/PageContainer";
import { PageHeader } from "@/components/layout/PageHeader";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/Card";
import { ROUTE_PATHS } from "@/config/routes";
import { useOptionalAuth } from "@/features/auth/hooks/useAuth";

interface AuthPageCardProps {
  badge: string;
  title: string;
  description: string;
  cardTitle: string;
  cardDescription: string;
  children: ReactNode;
  footer?: ReactNode;
  showWhyAccount?: boolean;
}

export function AuthPageCard({
  badge,
  title,
  description,
  cardTitle,
  cardDescription,
  children,
  footer,
  showWhyAccount = true,
}: AuthPageCardProps) {
  const { t } = useTranslation("common");
  const auth = useOptionalAuth();
  const ensureAuthClientReady = auth?.ensureAuthClientReady;

  useEffect(() => {
    if (ensureAuthClientReady) {
      void ensureAuthClientReady();
    }
  }, [ensureAuthClientReady]);

  return (
    <PageContainer className="flex flex-col gap-6">
      <PageHeader badge={badge} title={title} description={description} />

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="lg:col-span-7">
          <Card>
            <CardHeader>
              <CardTitle>{cardTitle}</CardTitle>
              <CardDescription>{cardDescription}</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-5">{children}</CardContent>
            {footer ? (
              <div className="border-t border-border px-5 py-4 text-sm text-muted sm:px-6">
                {footer}
              </div>
            ) : null}
          </Card>
        </div>

        {showWhyAccount ? (
          <aside
            aria-label={t("auth.common.whyAccountTitle")}
            className="flex flex-col gap-4 lg:col-span-5"
          >
            <Card>
              <CardHeader>
                <CardTitle className="text-base">{t("auth.common.whyAccountTitle")}</CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-3 text-sm leading-relaxed text-muted">
                <p>{t("auth.common.whyAccountBody")}</p>
                <p>{t("auth.common.publicBrowsingNote")}</p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">{t("auth.common.preLaunchLegalTitle")}</CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-3 text-sm leading-relaxed text-muted">
                <p>{t("auth.common.preLaunchLegalBody")}</p>
                <div className="flex flex-wrap gap-3 text-xs">
                  <Link
                    to={ROUTE_PATHS.privacy}
                    className="font-medium text-accent underline-offset-4 hover:underline"
                  >
                    {t("routes.privacy.label")}
                  </Link>
                  <Link
                    to={ROUTE_PATHS.terms}
                    className="font-medium text-accent underline-offset-4 hover:underline"
                  >
                    {t("routes.terms.label")}
                  </Link>
                  <Link
                    to={ROUTE_PATHS.communityGuidelines}
                    className="font-medium text-accent underline-offset-4 hover:underline"
                  >
                    {t("routes.communityGuidelines.label")}
                  </Link>
                </div>
              </CardContent>
            </Card>
          </aside>
        ) : null}
      </div>
    </PageContainer>
  );
}
