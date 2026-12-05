import { AlertTriangle, ShieldCheck } from "lucide-react";
import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { PageContainer } from "@/components/layout/PageContainer";
import { PageHeader } from "@/components/layout/PageHeader";
import { Button } from "@/components/ui/Button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/Card";
import { StatusIndicator } from "@/components/ui/StatusIndicator";
import { LEGAL_TERMS_VERSION } from "@/config/privacy";
import { ROUTE_PATHS } from "@/config/routes";
import { useAuth } from "@/features/auth/hooks/useAuth";
import { recordMyLegalOnboarding } from "@/features/privacy/services/privacyService";

/**
 * First-time OAuth / pre-Phase-14 legal consent gate ensuring users explicitly accept
 * mandatory Terms & Community Guidelines before accessing authenticated workflows.
 */
export function LegalOnboardingGate() {
  const { t } = useTranslation("common");
  const { refreshAccount, signOut } = useAuth();

  const [acceptedMandatoryTerms, setAcceptedMandatoryTerms] = useState(false);
  const [optionalPrivacyConsent, setOptionalPrivacyConsent] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSubmitting) {
      return;
    }

    setErrorText(null);
    if (!acceptedMandatoryTerms) {
      setErrorText(t("legal.consent.mandatoryError"));
      return;
    }

    setIsSubmitting(true);
    const result = await recordMyLegalOnboarding({
      termsVersion: LEGAL_TERMS_VERSION,
      optionalPrivacyConsent,
    });
    if (!result.ok) {
      setIsSubmitting(false);
      setErrorText(result.errorMessage ?? t("legal.consent.onboardingSaveFailed"));
      return;
    }

    await refreshAccount();
    setIsSubmitting(false);
  };

  return (
    <PageContainer variant="reading">
      <PageHeader
        badge={<StatusIndicator variant="info" label={t("legal.onboarding.badge")} />}
        title={t("legal.onboarding.title")}
        description={t("legal.onboarding.description")}
      />

      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
            <CardTitle className="text-base">{t("legal.onboarding.cardTitle")}</CardTitle>
          </div>
          <CardDescription>{t("legal.onboarding.cardDescription")}</CardDescription>
        </CardHeader>

        <CardContent className="flex flex-col gap-4">
          <div className="flex flex-wrap gap-3 text-xs">
            <Link
              to={ROUTE_PATHS.privacy}
              className="font-medium text-accent underline underline-offset-4"
            >
              {t("routes.privacy.label")}
            </Link>
            <Link
              to={ROUTE_PATHS.terms}
              className="font-medium text-accent underline underline-offset-4"
            >
              {t("routes.terms.label")}
            </Link>
            <Link
              to={ROUTE_PATHS.communityGuidelines}
              className="font-medium text-accent underline underline-offset-4"
            >
              {t("routes.communityGuidelines.label")}
            </Link>
          </div>

          {errorText ? (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-[6px] border border-hazard-border bg-hazard-bg px-3 py-2 text-xs text-hazard-text"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{errorText}</span>
            </div>
          ) : null}

          <form onSubmit={(e) => void handleSubmit(e)} noValidate className="flex flex-col gap-4">
            <label className="flex cursor-pointer items-start gap-2.5 rounded-[6px] border border-border bg-subtle/40 p-3 text-xs leading-relaxed text-foreground">
              <input
                type="checkbox"
                checked={acceptedMandatoryTerms}
                disabled={isSubmitting}
                onChange={(e) => {
                  setAcceptedMandatoryTerms(e.target.checked);
                  if (e.target.checked) {
                    setErrorText(null);
                  }
                }}
                className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--rs-brand-primary)]"
                required
              />
              <span>
                <span className="font-semibold">{t("legal.consent.mandatoryTag")} </span>
                {t("legal.consent.mandatoryLabel")}
              </span>
            </label>

            <label className="flex cursor-pointer items-start gap-2.5 rounded-[6px] border border-border bg-card p-3 text-xs leading-relaxed text-muted">
              <input
                type="checkbox"
                checked={optionalPrivacyConsent}
                disabled={isSubmitting}
                onChange={(e) => setOptionalPrivacyConsent(e.target.checked)}
                className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--rs-brand-primary)]"
              />
              <span>
                <span className="font-semibold text-foreground">
                  {t("legal.consent.optionalTag")}{" "}
                </span>
                {t("legal.consent.optionalLabel")}
              </span>
            </label>

            <div className="flex flex-wrap items-center gap-3">
              <Button type="submit" variant="primary" size="md" disabled={isSubmitting}>
                {isSubmitting ? t("legal.onboarding.saving") : t("legal.onboarding.confirmButton")}
              </Button>

              <Button
                type="button"
                variant="outline"
                size="md"
                disabled={isSubmitting}
                onClick={() => void signOut()}
              >
                {t("legal.onboarding.signOutButton")}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </PageContainer>
  );
}
