import { useEffect, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Link, Navigate, useNavigate } from "react-router";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { LEGAL_TERMS_VERSION } from "@/config/privacy";
import { ROUTE_PATHS } from "@/config/routes";
import {
  AuthCinemaShell,
  type AuthTransitionPhase,
} from "@/features/auth/components/AuthCinemaShell";
import { AuthStatusBanner } from "@/features/auth/components/AuthStatusBanner";
import { GoogleSignInButton } from "@/features/auth/components/GoogleSignInButton";
import { PasswordInputField } from "@/features/auth/components/PasswordInputField";
import {
  AUTH_REDUCED_TOTAL_MS,
  AUTH_VAPOUR_DURATION_MS,
  AUTH_WELCOME_HOLD_MS,
} from "@/features/auth/config/authVideoConfig";
import { useAuth } from "@/features/auth/hooks/useAuth";
import { signUpWithEmailPassword } from "@/features/auth/services/authService";
import {
  normalizeEmail,
  PASSWORD_POLICY,
  validateEmail,
  validateNewPassword,
  validateOptionalDisplayName,
  validatePasswordConfirmation,
} from "@/features/auth/validation/authValidation";
import type { SupportedLanguage } from "@/types/i18n";

export function RegisterPage() {
  const { t, i18n } = useTranslation("common");
  const navigate = useNavigate();
  const { status, errorKey: authInitErrorKey, setPendingVerificationEmail } = useAuth();

  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [acceptedMandatoryTerms, setAcceptedMandatoryTerms] = useState(false);
  const [optionalPrivacyConsent, setOptionalPrivacyConsent] = useState(false);

  const [displayNameErrorKey, setDisplayNameErrorKey] = useState<string | null>(null);
  const [emailErrorKey, setEmailErrorKey] = useState<string | null>(null);
  const [passwordErrorKey, setPasswordErrorKey] = useState<string | null>(null);
  const [confirmPasswordErrorKey, setConfirmPasswordErrorKey] = useState<string | null>(null);
  const [termsErrorKey, setTermsErrorKey] = useState<string | null>(null);
  const [formErrorKey, setFormErrorKey] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isAuthFlowInProgress, setIsAuthFlowInProgress] = useState(false);
  const [transitionPhase, setTransitionPhase] = useState<AuthTransitionPhase>("form");

  const transitionTimersRef = useRef<number[]>([]);

  useEffect(() => {
    document.title = t("routes.register.title");
  }, [t]);

  useEffect(() => {
    const timers = transitionTimersRef.current;
    return () => {
      for (const timerId of timers) {
        window.clearTimeout(timerId);
      }
      timers.length = 0;
    };
  }, []);

  if (status === "authenticated" && !isAuthFlowInProgress && transitionPhase === "form") {
    return <Navigate to={ROUTE_PATHS.account} replace />;
  }

  const startSuccessTransition = () => {
    const reduced =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (reduced) {
      setTransitionPhase("welcome");
      const navTimer = window.setTimeout(() => {
        setEmail("");
        setPassword("");
        setConfirmPassword("");
        void navigate(ROUTE_PATHS.account, { replace: true });
      }, AUTH_REDUCED_TOTAL_MS);
      transitionTimersRef.current.push(navTimer);
      return;
    }

    setTransitionPhase("vapour");
    const welcomeTimer = window.setTimeout(() => {
      setTransitionPhase("welcome");
    }, AUTH_VAPOUR_DURATION_MS);

    const navTimer = window.setTimeout(() => {
      setEmail("");
      setPassword("");
      setConfirmPassword("");
      void navigate(ROUTE_PATHS.account, { replace: true });
    }, AUTH_VAPOUR_DURATION_MS + AUTH_WELCOME_HOLD_MS);

    transitionTimersRef.current.push(welcomeTimer, navTimer);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSubmitting || transitionPhase !== "form") {
      return;
    }

    const nextDisplayNameErr = validateOptionalDisplayName(displayName);
    const nextEmailErr = validateEmail(email);
    const nextPasswordErr = validateNewPassword(password);
    const nextConfirmErr = validatePasswordConfirmation(password, confirmPassword);
    const nextTermsErr = acceptedMandatoryTerms ? null : "legal.consent.mandatoryError";

    setDisplayNameErrorKey(nextDisplayNameErr);
    setEmailErrorKey(nextEmailErr);
    setPasswordErrorKey(nextPasswordErr);
    setConfirmPasswordErrorKey(nextConfirmErr);
    setTermsErrorKey(nextTermsErr);
    setFormErrorKey(null);

    if (nextDisplayNameErr || nextEmailErr || nextPasswordErr || nextConfirmErr || nextTermsErr) {
      return;
    }

    const preferredLanguage: SupportedLanguage = i18n.resolvedLanguage === "te" ? "te" : "en";

    setIsAuthFlowInProgress(true);
    setIsSubmitting(true);
    const result = await signUpWithEmailPassword({
      email,
      password,
      displayName,
      preferredLanguage,
      termsAcceptedVersion: LEGAL_TERMS_VERSION,
      optionalPrivacyConsent,
    });
    setIsSubmitting(false);

    if (!result.ok || !result.data) {
      setIsAuthFlowInProgress(false);
      setFormErrorKey(result.errorKey ?? "auth.errors.genericError");
      return;
    }

    // Complete email verification before showing any welcome transition.
    if (result.data.requiresEmailVerification) {
      setIsAuthFlowInProgress(false);
      setPendingVerificationEmail(normalizeEmail(email));
      void navigate(ROUTE_PATHS.verifyEmail, { replace: true });
      return;
    }

    startSuccessTransition();
  };

  const bannerKey = formErrorKey ?? authInitErrorKey;
  const inputsLocked = isSubmitting || transitionPhase !== "form";

  return (
    <AuthCinemaShell maxWidth="md" transitionPhase={transitionPhase}>
      <div className="mb-5 space-y-1.5">
        <p className="rs-auth-kicker">{t("auth.register.badge")}</p>
        <h1 className="rs-auth-heading">{t("auth.register.pageTitle")}</h1>
        <p className="text-sm leading-relaxed text-muted">{t("auth.register.pageDescription")}</p>
      </div>

      <div className="flex flex-col gap-4">
        {bannerKey ? <AuthStatusBanner tone="error" message={t(bannerKey)} /> : null}

        <GoogleSignInButton
          variant="cinema"
          returnTo={ROUTE_PATHS.account}
          disabled={inputsLocked || Boolean(authInitErrorKey)}
          onError={(key) => setFormErrorKey(key)}
        />
        <p className="text-xs leading-relaxed text-muted">
          {t("legal.consent.googleOnboardingNote")}
        </p>

        <div className="relative flex items-center py-0.5" aria-hidden="true">
          <div className="w-full border-t border-border" />
          <span className="shrink-0 bg-[#0C0C11] px-3 text-xs font-medium tracking-wide text-muted uppercase">
            {t("auth.common.orDivider")}
          </span>
          <div className="w-full border-t border-border" />
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} noValidate className="flex flex-col gap-3.5">
          <Input
            label={t("auth.fields.displayNameOptionalLabel")}
            type="text"
            name="displayName"
            autoComplete="name"
            value={displayName}
            onChange={(e) => {
              setDisplayName(e.target.value);
              if (displayNameErrorKey) {
                setDisplayNameErrorKey(null);
              }
            }}
            hint={t("auth.fields.displayNameHint")}
            error={displayNameErrorKey ? t(displayNameErrorKey) : undefined}
            placeholder={t("auth.fields.displayNamePlaceholder")}
            disabled={inputsLocked}
          />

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
            disabled={inputsLocked}
          />

          <PasswordInputField
            label={t("auth.fields.passwordLabel")}
            name="newPassword"
            autoComplete="new-password"
            required
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
              if (passwordErrorKey) {
                setPasswordErrorKey(null);
              }
            }}
            hint={t("auth.validation.passwordPolicyHint", { min: PASSWORD_POLICY.minLength })}
            error={passwordErrorKey ? t(passwordErrorKey) : undefined}
            placeholder={t("auth.fields.newPasswordPlaceholder")}
            disabled={inputsLocked}
          />

          <PasswordInputField
            label={t("auth.fields.confirmPasswordLabel")}
            name="confirmPassword"
            autoComplete="new-password"
            required
            value={confirmPassword}
            onChange={(e) => {
              setConfirmPassword(e.target.value);
              if (confirmPasswordErrorKey) {
                setConfirmPasswordErrorKey(null);
              }
            }}
            error={confirmPasswordErrorKey ? t(confirmPasswordErrorKey) : undefined}
            placeholder={t("auth.fields.confirmPasswordPlaceholder")}
            disabled={inputsLocked}
          />

          <div className="flex flex-col gap-2.5 pt-1">
            <label className="flex cursor-pointer items-start gap-2.5 rounded-[6px] border border-border bg-subtle/80 p-3 text-xs leading-relaxed text-foreground">
              <input
                type="checkbox"
                checked={acceptedMandatoryTerms}
                disabled={inputsLocked}
                onChange={(e) => {
                  setAcceptedMandatoryTerms(e.target.checked);
                  if (e.target.checked && termsErrorKey) {
                    setTermsErrorKey(null);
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

            {termsErrorKey ? (
              <p role="alert" className="text-xs font-medium text-hazard-text">
                {t(termsErrorKey)}
              </p>
            ) : null}

            <label className="flex cursor-pointer items-start gap-2.5 rounded-[6px] border border-border bg-card/80 p-3 text-xs leading-relaxed text-muted">
              <input
                type="checkbox"
                checked={optionalPrivacyConsent}
                disabled={inputsLocked}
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

            <div className="flex flex-wrap gap-3 text-xs text-muted">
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

          <Button
            type="submit"
            className="rs-auth-primary-submit"
            disabled={inputsLocked || Boolean(authInitErrorKey)}
          >
            {isSubmitting ? t("auth.register.submitting") : t("auth.register.submitButton")}
          </Button>
        </form>
      </div>

      <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4 text-sm text-muted">
        <span>{t("auth.register.hasAccountPrompt")}</span>
        <Link
          to={ROUTE_PATHS.login}
          className="font-medium text-accent underline-offset-4 hover:underline"
        >
          {t("auth.register.signInLink")}
        </Link>
      </div>
    </AuthCinemaShell>
  );
}
