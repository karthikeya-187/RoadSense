import { useTranslation } from "react-i18next";
import { PageContainer } from "@/components/layout/PageContainer";
import { PageHeader } from "@/components/layout/PageHeader";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/Card";
import { StatusIndicator } from "@/components/ui/StatusIndicator";
import { LegalDocumentMeta } from "@/features/privacy/components/LegalDocumentMeta";
import { PrivacyReportForm } from "@/features/privacy/components/PrivacyReportForm";

const PRIVACY_SECTION_KEYS = [
  "indianFramework",
  "dataCollected",
  "privatePhotos",
  "locationHandling",
  "offlineAndCookies",
  "thirdPartyProcessors",
  "retentionAndDeletion",
  "rightsAndGrievances",
] as const;

export function PrivacyPolicyPage() {
  const { t } = useTranslation("common");

  return (
    <PageContainer variant="reading">
      <PageHeader
        badge={<StatusIndicator variant="info" label={t("legal.privacy.badge")} />}
        title={t("legal.privacy.title")}
        description={t("legal.privacy.description")}
      />

      <LegalDocumentMeta currentRoute="privacy" />

      <div className="flex flex-col gap-4">
        {PRIVACY_SECTION_KEYS.map((key) => (
          <Card key={key}>
            <CardHeader>
              <CardTitle className="text-base">
                {t(`legal.privacy.sections.${key}.title`)}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-sm leading-relaxed text-muted">
                {t(`legal.privacy.sections.${key}.body`)}
              </p>
            </CardContent>
          </Card>
        ))}
      </div>

      <section id="privacy-complaint-channel" aria-label={t("privacyReport.title")}>
        <PrivacyReportForm
          defaultTargetType="privacy_request"
          defaultCategory="dpdp_correction_or_grievance"
        />
      </section>
    </PageContainer>
  );
}
