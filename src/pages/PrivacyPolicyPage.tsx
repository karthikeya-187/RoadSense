import { useTranslation } from "react-i18next";
import { PageContainer } from "@/components/layout/PageContainer";
import { PageHeader } from "@/components/layout/PageHeader";
import { LegalDocumentMeta } from "@/features/privacy/components/LegalDocumentMeta";
import { PrivacyReportForm } from "@/features/privacy/components/PrivacyReportForm";

const PRIVACY_SECTION_KEYS = [
  "indianFramework",
  "dataCollected",
  "privatePhotos",
  "locationHandling",
  "anonymousReporting",
  "offlineAndCookies",
  "thirdPartyProcessors",
  "retentionAndDeletion",
  "rightsAndGrievances",
] as const;

export function PrivacyPolicyPage() {
  const { t } = useTranslation("common");

  return (
    <PageContainer variant="reading">
      <PageHeader title={t("legal.privacy.title")} description={t("legal.privacy.description")} />

      <LegalDocumentMeta currentRoute="privacy" />

      <div className="divide-y divide-border border-y border-border">
        {PRIVACY_SECTION_KEYS.map((key) => (
          <section key={key} className="py-5">
            <h2 className="text-base font-semibold text-foreground">
              {t(`legal.privacy.sections.${key}.title`)}
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-muted">
              {t(`legal.privacy.sections.${key}.body`)}
            </p>
          </section>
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
