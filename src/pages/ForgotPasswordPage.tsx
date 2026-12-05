import { useEffect, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { ROUTE_PATHS } from "@/config/routes";
import { AuthPageCard } from "@/features/auth/components/AuthPageCard";
import { AuthStatusBanner } from "@/features/auth/components/AuthStatusBanner";
import { useAuth } from "@/features/auth/hooks/useAuth";
import { requestPasswordResetEmail } from "@/features/auth/services/authService";
import { RESEND_COOLDOWN_SECONDS, validateEmail } from "@/features/auth/validation/authValidation";

export function ForgotPasswordPage() {
  const { t } = useTranslation("common");
  const { errorKey: authInitErrorKey } = useAuth();

  const [email, setEmail] = useState("");
  const [emailErrorKey, setEmailErrorKey] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<{
    tone: "error" | "success";
    text: string;
  } | null>(null);
  const [cooldownSeconds, setCooldownSeconds] = useState(0);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (cooldownSeconds <= 0) {
      return;
    }
    const timer = window.setInterval(() => {
      setCooldownSeconds((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldownSeconds]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSubmitting || cooldownSeconds > 0) {
      return;
    }

    const nextEmailErr = validateEmail(email);
    setEmailErrorKey(nextEmailErr);
    setStatusMessage(null);
    if (nextEmailErr) {
      return;
    }

    setIsSubmitting(true);
    const result = await requestPasswordResetEmail(email);
    setIsSubmitting(false);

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
      text: t("auth.forgotPassword.confirmationSent"),
    });
  };

  return (
    <AuthPageCard
      badge={t("auth.forgotPassword.badge")}
      title={t("auth.forgotPassword.pageTitle")}
      description={t("auth.forgotPassword.pageDescription")}
      cardTitle={t("auth.forgotPassword.cardTitle")}
      cardDescription={t("auth.forgotPassword.cardDescription")}
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Link
            to={ROUTE_PATHS.login}
            className="font-medium text-accent underline-offset-4 hover:underline"
          >
            {t("auth.forgotPassword.backToLogin")}
          </Link>
          <Link
            to={ROUTE_PATHS.register}
            className="font-medium text-muted underline-offset-4 hover:text-foreground hover:underline"
          >
            {t("auth.login.createAccountLink")}
          </Link>
        </div>
      }
    >
      {authInitErrorKey ? <AuthStatusBanner tone="error" message={t(authInitErrorKey)} /> : null}
      {statusMessage ? (
        <AuthStatusBanner tone={statusMessage.tone} message={statusMessage.text} />
      ) : null}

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

        <Button
          type="submit"
          className="w-full"
          disabled={isSubmitting || cooldownSeconds > 0 || Boolean(authInitErrorKey)}
        >
          {isSubmitting
            ? t("auth.forgotPassword.submitting")
            : cooldownSeconds > 0
              ? t("auth.forgotPassword.cooldownButton", { seconds: cooldownSeconds })
              : t("auth.forgotPassword.submitButton")}
        </Button>
      </form>
    </AuthPageCard>
  );
}
