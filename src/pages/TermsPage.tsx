import { useTranslation } from "react-i18next";
import { PageContainer } from "@/components/layout/PageContainer";
import { PageHeader } from "@/components/layout/PageHeader";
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
      <PageHeader title={t("legal.terms.title")} description={t("legal.terms.description")} />

      <LegalDocumentMeta currentRoute="terms" />

      <div className="divide-y divide-border border-y border-border">
        {TERMS_SECTION_KEYS.map((key) => (
          <section key={key} className="py-5">
            <h2 className="text-base font-semibold text-foreground">
              {t(`legal.terms.sections.${key}.title`)}
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-muted">
              {t(`legal.terms.sections.${key}.body`)}
            </p>
          </section>
        ))}
      </div>
    </PageContainer>
  );
}
