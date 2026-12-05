import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { ROUTE_PATHS } from "@/config/routes";
import { AuthPageCard } from "@/features/auth/components/AuthPageCard";
import { AuthStatusBanner } from "@/features/auth/components/AuthStatusBanner";
import { GoogleSignInButton } from "@/features/auth/components/GoogleSignInButton";
import { PasswordInputField } from "@/features/auth/components/PasswordInputField";
import { useAuth } from "@/features/auth/hooks/useAuth";
import {
  savePendingVerificationEmail,
  signInWithEmailPassword,
} from "@/features/auth/services/authService";
import { sanitizeReturnTo } from "@/features/auth/utils/redirect";
import {
  normalizeEmail,
  validateEmail,
  validateLoginPassword,
} from "@/features/auth/validation/authValidation";

export function LoginPage() {
  const { t } = useTranslation("common");
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { status, errorKey: authInitErrorKey, setPendingVerificationEmail } = useAuth();

  const returnTo = sanitizeReturnTo(searchParams.get("next"));
  const sessionExpiredNotice = searchParams.get("reason") === "session_expired";

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [emailErrorKey, setEmailErrorKey] = useState<string | null>(null);
  const [passwordErrorKey, setPasswordErrorKey] = useState<string | null>(null);
  const [formErrorKey, setFormErrorKey] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  if (status === "authenticated") {
    return <Navigate to={returnTo} replace />;
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSubmitting) {
      return;
    }

    const nextEmailErr = validateEmail(email);
    const nextPasswordErr = validateLoginPassword(password);
    setEmailErrorKey(nextEmailErr);
    setPasswordErrorKey(nextPasswordErr);
    setFormErrorKey(null);

    if (nextEmailErr || nextPasswordErr) {
      return;
    }

    setIsSubmitting(true);
    const result = await signInWithEmailPassword(email, password);
    setIsSubmitting(false);

    if (!result.ok) {
      if (result.errorKey === "auth.errors.emailNotConfirmed") {
        const normalized = normalizeEmail(email);
        savePendingVerificationEmail(normalized);
        setPendingVerificationEmail(normalized);
      }
      setFormErrorKey(result.errorKey ?? "auth.errors.genericError");
      return;
    }

    void navigate(returnTo, { replace: true });
  };

  const bannerKey = formErrorKey ?? authInitErrorKey;

  return (
    <AuthPageCard
      badge={t("auth.login.badge")}
      title={t("auth.login.pageTitle")}
      description={t("auth.login.pageDescription")}
      cardTitle={t("auth.login.cardTitle")}
      cardDescription={t("auth.login.cardDescription")}
      footer={
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>{t("auth.login.noAccountPrompt")}</span>
            <Link
              to={ROUTE_PATHS.register}
              className="font-medium text-accent underline-offset-4 hover:underline"
            >
              {t("auth.login.createAccountLink")}
            </Link>
          </div>
          <div className="flex flex-wrap items-center gap-3 border-t border-border pt-2.5 text-xs">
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
        </div>
      }
    >
      {sessionExpiredNotice && !bannerKey ? (
        <AuthStatusBanner tone="warning" message={t("auth.errors.sessionExpired")} />
      ) : null}

      {bannerKey ? (
        <div className="flex flex-col gap-2">
          <AuthStatusBanner tone="error" message={t(bannerKey)} />
          {bannerKey === "auth.errors.emailNotConfirmed" ? (
            <Link
              to={ROUTE_PATHS.verifyEmail}
              className="text-sm font-medium text-accent underline-offset-4 hover:underline"
            >
              {t("auth.login.goToVerifyEmail")}
            </Link>
          ) : null}
        </div>
      ) : null}

      <GoogleSignInButton
        returnTo={returnTo}
        disabled={isSubmitting || Boolean(authInitErrorKey)}
        onError={(key) => setFormErrorKey(key)}
      />

      <div className="relative flex items-center py-1" aria-hidden="true">
        <div className="w-full border-t border-border" />
        <span className="shrink-0 bg-card px-3 text-xs font-medium tracking-wide text-muted uppercase">
          {t("auth.common.orDivider")}
        </span>
        <div className="w-full border-t border-border" />
      </div>

      <form onSubmit={(e) => void handleSubmit(e)} noValidate className="flex flex-col gap-4">
        <Input
          label={t("auth.fields.emailLabel")}
          type="email"
          name="email"
          autoComplete="email"
          required
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
            if (emailErrorKey) {
              setEmailErrorKey(null);
            }
          }}
          error={emailErrorKey ? t(emailErrorKey) : undefined}
          placeholder={t("auth.fields.emailPlaceholder")}
          disabled={isSubmitting}
        />

        <PasswordInputField
          label={t("auth.fields.passwordLabel")}
          name="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(e) => {
            setPassword(e.target.value);
            if (passwordErrorKey) {
              setPasswordErrorKey(null);
            }
          }}
          error={passwordErrorKey ? t(passwordErrorKey) : undefined}
          placeholder={t("auth.fields.passwordPlaceholder")}
          disabled={isSubmitting}
        />

        <div className="flex justify-end">
          <Link
            to={ROUTE_PATHS.forgotPassword}
            className="text-sm font-medium text-accent underline-offset-4 hover:underline"
          >
            {t("auth.login.forgotPasswordLink")}
          </Link>
        </div>

        <Button
          type="submit"
          className="w-full"
          disabled={isSubmitting || Boolean(authInitErrorKey)}
        >
          {isSubmitting ? t("auth.login.submitting") : t("auth.login.submitButton")}
        </Button>
      </form>
    </AuthPageCard>
  );
}
