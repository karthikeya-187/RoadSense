import { useEffect, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Link, Navigate } from "react-router";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { ROUTE_PATHS } from "@/config/routes";
import { AuthPageCard } from "@/features/auth/components/AuthPageCard";
import { AuthStatusBanner } from "@/features/auth/components/AuthStatusBanner";
import { useAuth } from "@/features/auth/hooks/useAuth";
import { resendSignupVerificationEmail } from "@/features/auth/services/authService";
import { RESEND_COOLDOWN_SECONDS, validateEmail } from "@/features/auth/validation/authValidation";

export function VerifyEmailPage() {
  const { t } = useTranslation("common");
  const { status, pendingVerificationEmail, errorKey: authInitErrorKey } = useAuth();

  const [draftEmail, setDraftEmail] = useState<string | null>(null);
  const email = draftEmail ?? pendingVerificationEmail;
  const [emailErrorKey, setEmailErrorKey] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<{
    tone: "error" | "success" | "info";
    text: string;
  } | null>(null);
  const [cooldownSeconds, setCooldownSeconds] = useState(0);
  const [isSending, setIsSending] = useState(false);

  useEffect(() => {
    if (cooldownSeconds <= 0) {
      return;
    }
    const timer = window.setInterval(() => {
      setCooldownSeconds((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldownSeconds]);

  if (status === "authenticated") {
    return <Navigate to={ROUTE_PATHS.account} replace />;
  }

  const handleResend = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSending || cooldownSeconds > 0) {
      return;
    }

    const nextEmailErr = validateEmail(email);
    setEmailErrorKey(nextEmailErr);
    setStatusMessage(null);
    if (nextEmailErr) {
      return;
    }

    setIsSending(true);
    const result = await resendSignupVerificationEmail(email);
    setIsSending(false);

    if (!result.ok) {
      setStatusMessage({
        tone: "error",
        text: t(result.errorKey ?? "auth.errors.genericError"),
      });
      return;
    }

    setCooldownSeconds(RESEND_COOLDOWN_SECONDS);
    setStatusMessage({
      tone: "success",
      text: t("auth.verifyEmail.resendSuccess"),
    });
  };

  return (
    <AuthPageCard
      badge={t("auth.verifyEmail.badge")}
      title={t("auth.verifyEmail.pageTitle")}
      description={t("auth.verifyEmail.pageDescription")}
      cardTitle={t("auth.verifyEmail.cardTitle")}
      cardDescription={t("auth.verifyEmail.cardDescription")}
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Link
            to={ROUTE_PATHS.login}
            className="font-medium text-accent underline-offset-4 hover:underline"
          >
            {t("auth.verifyEmail.returnToLogin")}
          </Link>
          <Link
            to={ROUTE_PATHS.home}
            className="font-medium text-muted underline-offset-4 hover:text-foreground hover:underline"
          >
            {t("unavailable.returnHome")}
          </Link>
        </div>
      }
    >
      <AuthStatusBanner
        tone="info"
        message={
          pendingVerificationEmail
            ? t("auth.verifyEmail.checkInboxWithEmail", { email: pendingVerificationEmail })
            : t("auth.verifyEmail.checkInboxGeneric")
        }
      />

      {authInitErrorKey ? <AuthStatusBanner tone="error" message={t(authInitErrorKey)} /> : null}
      {statusMessage ? (
        <AuthStatusBanner tone={statusMessage.tone} message={statusMessage.text} />
      ) : null}

      <p className="text-sm leading-relaxed text-muted">
        {t("auth.verifyEmail.deliveryLimitsNote")}
      </p>

      <form onSubmit={(e) => void handleResend(e)} noValidate className="flex flex-col gap-4">
        <Input
          label={t("auth.fields.emailLabel")}
          type="email"
          name="email"
          autoComplete="email"
          required
          value={email}
          onChange={(e) => {
            setDraftEmail(e.target.value);
            if (emailErrorKey) {
              setEmailErrorKey(null);
            }
          }}
          error={emailErrorKey ? t(emailErrorKey) : undefined}
          placeholder={t("auth.fields.emailPlaceholder")}
          disabled={isSending}
        />

        <Button
          type="submit"
          variant="outline"
          className="w-full"
          disabled={isSending || cooldownSeconds > 0 || Boolean(authInitErrorKey)}
        >
          {isSending
            ? t("auth.verifyEmail.resending")
            : cooldownSeconds > 0
              ? t("auth.verifyEmail.cooldownButton", { seconds: cooldownSeconds })
              : t("auth.verifyEmail.resendButton")}
        </Button>
      </form>
    </AuthPageCard>
  );
}
