import { Calendar, Info, Mail, ShieldCheck } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/Card";
import { StatusIndicator } from "@/components/ui/StatusIndicator";
import {
  getConfiguredPrivacyContactEmail,
  LEGAL_LAST_UPDATED_DATE,
  LEGAL_TERMS_VERSION,
} from "@/config/privacy";
import { ROUTE_PATHS } from "@/config/routes";

interface LegalDocumentMetaProps {
  currentRoute: "privacy" | "terms" | "communityGuidelines";
}

export function LegalDocumentMeta({ currentRoute }: LegalDocumentMetaProps) {
  const { t, i18n } = useTranslation("common");
  const contactEmail = getConfiguredPrivacyContactEmail();
  const locale = i18n.resolvedLanguage === "te" ? "te-IN" : "en-IN";
  const formattedUpdated = new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(
    new Date(`${LEGAL_LAST_UPDATED_DATE}T00:00:00Z`),
  );

  return (
    <div className="flex flex-col gap-4">
      <div
        role="status"
        className="flex items-start gap-2.5 rounded-[6px] border border-pending-border bg-pending-bg px-3.5 py-2.5 text-xs leading-relaxed text-pending-text"
      >
        <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <span>{t("legal.common.preLaunchReviewNotice")}</span>
      </div>

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-base">{t("legal.common.metadataTitle")}</CardTitle>
            <StatusIndicator variant="info" label={LEGAL_TERMS_VERSION} />
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-3 text-xs leading-relaxed text-muted">
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
            <span className="inline-flex items-center gap-1.5 text-foreground">
              <Calendar className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
              <span>{t("legal.common.lastUpdatedLabel", { date: formattedUpdated })}</span>
            </span>
            <span className="inline-flex items-center gap-1.5 text-foreground">
              <ShieldCheck className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
              <span>{t("legal.common.independentScopeBadge")}</span>
            </span>
          </div>

          <div className="flex items-start gap-2 border-t border-border pt-2.5">
            <Mail className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
            <div>
              <span className="font-medium text-foreground">
                {t("legal.common.privacyContactLabel")}:{" "}
              </span>
              {contactEmail ? (
                <a
                  href={`mailto:${contactEmail}`}
                  className="font-medium text-accent underline underline-offset-4"
                >
                  {contactEmail}
                </a>
              ) : (
                <span>{t("legal.common.privacyContactPendingFallback")}</span>
              )}
            </div>
          </div>

          <nav
            aria-label={t("legal.common.relatedLinksAria")}
            className="flex flex-wrap items-center gap-3 border-t border-border pt-2.5"
          >
            {currentRoute !== "privacy" ? (
              <Link
                to={ROUTE_PATHS.privacy}
                className="font-medium text-accent underline-offset-4 hover:underline"
              >
                {t("routes.privacy.label")}
              </Link>
            ) : null}
            {currentRoute !== "terms" ? (
              <Link
                to={ROUTE_PATHS.terms}
                className="font-medium text-accent underline-offset-4 hover:underline"
              >
                {t("routes.terms.label")}
              </Link>
            ) : null}
            {currentRoute !== "communityGuidelines" ? (
              <Link
                to={ROUTE_PATHS.communityGuidelines}
                className="font-medium text-accent underline-offset-4 hover:underline"
              >
                {t("routes.communityGuidelines.label")}
              </Link>
            ) : null}
            <Link
              to={ROUTE_PATHS.account}
              className="font-medium text-accent underline-offset-4 hover:underline"
            >
              {t("routes.account.label")}
            </Link>
          </nav>
        </CardContent>
      </Card>
    </div>
  );
}
