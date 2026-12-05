import { useTranslation } from "react-i18next";
import { PageContainer } from "@/components/layout/PageContainer";
import { PageHeader } from "@/components/layout/PageHeader";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/Card";
import { StatusIndicator } from "@/components/ui/StatusIndicator";
import { LegalDocumentMeta } from "@/features/privacy/components/LegalDocumentMeta";

const TERMS_SECTION_KEYS = [
  "independentPlatform",
  "consentAndEligibility",
  "submissionsAndLicense",
  "communityConsensusLimits",
  "prohibitedConduct",
  "availabilityAndLiability",
  "changesAndJurisdiction",
] as const;

export function TermsPage() {
  const { t } = useTranslation("common");

  return (
    <PageContainer variant="reading">
      <PageHeader
        badge={<StatusIndicator variant="info" label={t("legal.terms.badge")} />}
        title={t("legal.terms.title")}
        description={t("legal.terms.description")}
      />

      <LegalDocumentMeta currentRoute="terms" />

      <div className="flex flex-col gap-4">
        {TERMS_SECTION_KEYS.map((key) => (
          <Card key={key}>
            <CardHeader>
              <CardTitle className="text-base">{t(`legal.terms.sections.${key}.title`)}</CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-sm leading-relaxed text-muted">
                {t(`legal.terms.sections.${key}.body`)}
              </p>
            </CardContent>
          </Card>
        ))}
      </div>
    </PageContainer>
  );
}
