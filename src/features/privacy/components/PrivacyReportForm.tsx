import { AlertTriangle, CheckCircle2, Flag, Shield } from "lucide-react";
import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/Button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/Card";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { Textarea } from "@/components/ui/Textarea";
import { useOptionalAuth } from "@/features/auth/hooks/useAuth";
import { submitPrivacyOrContentReport } from "@/features/privacy/services/privacyService";
import type {
  PrivacyReportCategory,
  PrivacyReportSubmissionResult,
  PrivacyReportTargetType,
} from "@/features/privacy/types";

interface PrivacyReportFormProps {
  defaultTargetType?: PrivacyReportTargetType;
  defaultCategory?: PrivacyReportCategory;
  targetHazardId?: string | null;
  compact?: boolean;
  onSubmitted?: (result: PrivacyReportSubmissionResult) => void;
}

const TARGET_TYPE_OPTIONS: PrivacyReportTargetType[] = [
  "hazard",
  "hazard_description",
  "privacy_request",
  "harassment_abuse",
  "other",
];

const CATEGORY_OPTIONS: PrivacyReportCategory[] = [
  "personal_data_exposure",
  "face_or_plate_concern",
  "harassment_or_defamation",
  "false_or_spam_content",
  "dpdp_correction_or_grievance",
  "account_deletion_followup",
  "other",
];

export function PrivacyReportForm({
  defaultTargetType = "privacy_request",
  defaultCategory = "personal_data_exposure",
  targetHazardId = null,
  compact = false,
  onSubmitted,
}: PrivacyReportFormProps) {
  const { t } = useTranslation("common");
  const auth = useOptionalAuth();
  const isAuthenticated = auth?.status === "authenticated";

  const [targetType, setTargetType] = useState<PrivacyReportTargetType>(defaultTargetType);
  const [reportCategory, setReportCategory] = useState<PrivacyReportCategory>(defaultCategory);
  const [contactEmail, setContactEmail] = useState("");
  const [details, setDetails] = useState("");
  const [errorText, setErrorText] = useState<string | null>(null);
  const [submittedResult, setSubmittedResult] = useState<PrivacyReportSubmissionResult | null>(
    null,
  );
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSubmitting) {
      return;
    }

    setErrorText(null);
    setSubmittedResult(null);

    const trimmedDetails = details.trim();
    if (trimmedDetails.length < 10 || trimmedDetails.length > 1500) {
      setErrorText(t("privacyReport.validation.detailsLength"));
      return;
    }

    const trimmedEmail = contactEmail.trim();
    if (
      trimmedEmail.length > 0 &&
      (trimmedEmail.length < 5 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail))
    ) {
      setErrorText(t("privacyReport.validation.invalidEmail"));
      return;
    }

    setIsSubmitting(true);
    const res = await submitPrivacyOrContentReport({
      targetType,
      reportCategory,
      details: trimmedDetails,
      targetHazardId,
      contactEmail: trimmedEmail || null,
    });
    setIsSubmitting(false);

    if (!res.ok || !res.data) {
      if (res.errorCode === "rate_limit") {
        setErrorText(t("privacyReport.errors.rateLimited"));
      } else if (res.errorCode === "validation") {
        setErrorText(res.errorMessage ?? t("privacyReport.errors.validation"));
      } else if (res.errorCode === "network") {
        setErrorText(t("privacyReport.errors.network"));
      } else {
        setErrorText(res.errorMessage ?? t("privacyReport.errors.submitFailed"));
      }
      return;
    }

    setSubmittedResult(res.data);
    setDetails("");
    setContactEmail("");
    onSubmitted?.(res.data);
  };

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          <Flag className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
          <CardTitle className={compact ? "text-base" : undefined}>
            {t("privacyReport.title")}
          </CardTitle>
        </div>
        <CardDescription>{t("privacyReport.description")}</CardDescription>
      </CardHeader>

      <CardContent className="flex flex-col gap-4">
        <div className="flex items-start gap-2 rounded-[6px] border border-border bg-subtle/40 px-3 py-2 text-xs leading-relaxed text-muted">
          <Shield className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
          <span>{t("privacyReport.handlingNote")}</span>
        </div>

        {submittedResult ? (
          <div
            role="status"
            className="flex items-start gap-2 rounded-[6px] border border-verified-border bg-verified-bg px-3.5 py-2.5 text-xs leading-relaxed text-verified-text"
          >
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              {t("privacyReport.successMessage", {
                referenceId: submittedResult.reportId.slice(0, 8),
              })}
            </span>
          </div>
        ) : null}

        {errorText ? (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-[6px] border border-hazard-border bg-hazard-bg px-3.5 py-2.5 text-xs leading-relaxed text-hazard-text"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{errorText}</span>
          </div>
        ) : null}

        <form onSubmit={(e) => void handleSubmit(e)} noValidate className="flex flex-col gap-3.5">
          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <Select
              label={t("privacyReport.fields.targetLabel")}
              value={targetType}
              disabled={isSubmitting}
              options={TARGET_TYPE_OPTIONS.map((val) => ({
                value: val,
                label: t(`privacyReport.targets.${val}`),
              }))}
              onChange={(e) => setTargetType(e.target.value as PrivacyReportTargetType)}
            />

            <Select
              label={t("privacyReport.fields.categoryLabel")}
              value={reportCategory}
              disabled={isSubmitting}
              options={CATEGORY_OPTIONS.map((val) => ({
                value: val,
                label: t(`privacyReport.categories.${val}`),
              }))}
              onChange={(e) => setReportCategory(e.target.value as PrivacyReportCategory)}
            />
          </div>

          {!isAuthenticated ? (
            <Input
              label={t("privacyReport.fields.contactEmailOptionalLabel")}
              type="email"
              value={contactEmail}
              disabled={isSubmitting}
              placeholder={t("privacyReport.fields.contactEmailPlaceholder")}
              hint={t("privacyReport.fields.contactEmailHint")}
              onChange={(e) => setContactEmail(e.target.value)}
            />
          ) : null}

          <Textarea
            label={t("privacyReport.fields.detailsLabel")}
            value={details}
            rows={compact ? 3 : 4}
            maxLength={1500}
            required
            disabled={isSubmitting}
            placeholder={t("privacyReport.fields.detailsPlaceholder")}
            hint={t("privacyReport.fields.detailsHint", {
              count: details.trim().length,
              max: 1500,
            })}
            onChange={(e) => setDetails(e.target.value)}
          />

          <div>
            <Button type="submit" variant="outline" size="md" disabled={isSubmitting}>
              {isSubmitting ? t("privacyReport.submittingButton") : t("privacyReport.submitButton")}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
