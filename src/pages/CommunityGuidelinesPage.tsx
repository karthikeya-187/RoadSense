import { ShieldAlert } from "lucide-react";
import { useTranslation } from "react-i18next";
import { PageContainer } from "@/components/layout/PageContainer";
import { PageHeader } from "@/components/layout/PageHeader";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/Card";
import { StatusIndicator } from "@/components/ui/StatusIndicator";
import { LegalDocumentMeta } from "@/features/privacy/components/LegalDocumentMeta";
import { PrivacyReportForm } from "@/features/privacy/components/PrivacyReportForm";

const GUIDELINE_SECTION_KEYS = [
  "trafficSafety",
  "bystanderPrivacy",
  "truthfulEvidence",
  "consensusConduct",
  "prohibitedBehavior",
  "reportingAndEnforcement",
] as const;

export function CommunityGuidelinesPage() {
  const { t } = useTranslation("common");

  return (
    <PageContainer variant="reading">
      <PageHeader
        badge={<StatusIndicator variant="info" label={t("legal.guidelines.badge")} />}
        title={t("legal.guidelines.title")}
        description={t("legal.guidelines.description")}
      />

      <div
        role="note"
        className="flex items-start gap-2.5 rounded-[6px] border border-hazard-border bg-hazard-bg px-3.5 py-2.5 text-xs leading-relaxed text-hazard-text"
      >
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <span>{t("legal.guidelines.emergencyDisclaimer")}</span>
      </div>

      <LegalDocumentMeta currentRoute="communityGuidelines" />

      <div className="flex flex-col gap-4">
        {GUIDELINE_SECTION_KEYS.map((key) => (
          <Card key={key}>
            <CardHeader>
              <CardTitle className="text-base">
                {t(`legal.guidelines.sections.${key}.title`)}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-sm leading-relaxed text-muted">
                {t(`legal.guidelines.sections.${key}.body`)}
              </p>
            </CardContent>
          </Card>
        ))}
      </div>

      <section id="report-violation" aria-label={t("privacyReport.title")}>
        <PrivacyReportForm
          defaultTargetType="harassment_abuse"
          defaultCategory="personal_data_exposure"
        />
      </section>
    </PageContainer>
  );
}
