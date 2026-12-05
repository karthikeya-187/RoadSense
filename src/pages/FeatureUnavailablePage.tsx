import { useTranslation } from "react-i18next";
import { FeatureUnavailable } from "@/components/layout/FeatureUnavailable";
import { PageContainer } from "@/components/layout/PageContainer";
import { PageHeader } from "@/components/layout/PageHeader";
import { StatusIndicator } from "@/components/ui/StatusIndicator";
import type { AppRouteConfig } from "@/config/routes";

export interface FeatureUnavailablePageProps {
  route: AppRouteConfig;
}

export function FeatureUnavailablePage({ route }: FeatureUnavailablePageProps) {
  const { t } = useTranslation("common");

  return (
    <PageContainer variant="reading">
      <PageHeader
        badge={<StatusIndicator variant="info" label={t("unavailable.headerBadge")} />}
        title={t(route.labelKey)}
        description={t("unavailable.subtitle")}
      />
      <FeatureUnavailable route={route} />
    </PageContainer>
  );
}
