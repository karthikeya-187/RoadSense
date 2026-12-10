import { useEffect, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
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
  const [isAuthFlowInProgress, setIsAuthFlowInProgress] = useState(false);
  const [transitionPhase, setTransitionPhase] = useState<AuthTransitionPhase>("form");

  const transitionTimersRef = useRef<number[]>([]);

  useEffect(() => {
    document.title = t("routes.login.title");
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

  // Refresh / existing session restoration navigates immediately without replaying success animation.
  if (status === "authenticated" && !isAuthFlowInProgress && transitionPhase === "form") {
    return <Navigate to={returnTo} replace />;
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
        void navigate(returnTo, { replace: true });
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
      void navigate(returnTo, { replace: true });
    }, AUTH_VAPOUR_DURATION_MS + AUTH_WELCOME_HOLD_MS);

    transitionTimersRef.current.push(welcomeTimer, navTimer);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSubmitting || transitionPhase !== "form") {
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

    setIsAuthFlowInProgress(true);
    setIsSubmitting(true);
    const result = await signInWithEmailPassword(email, password);
    setIsSubmitting(false);

    if (!result.ok) {
      setIsAuthFlowInProgress(false);
      if (result.errorKey === "auth.errors.emailNotConfirmed") {
        const normalized = normalizeEmail(email);
        savePendingVerificationEmail(normalized);
        setPendingVerificationEmail(normalized);
      }
      setFormErrorKey(result.errorKey ?? "auth.errors.genericError");
      return;
    }

    startSuccessTransition();
  };

  const bannerKey = formErrorKey ?? authInitErrorKey;
  const inputsLocked = isSubmitting || transitionPhase !== "form";

  return (
    <AuthCinemaShell maxWidth="sm" transitionPhase={transitionPhase}>
      <div className="mb-5 space-y-1.5">
        <p className="rs-auth-kicker">{t("auth.login.badge")}</p>
        <h1 className="rs-auth-heading">{t("auth.login.pageTitle")}</h1>
        <p className="text-sm leading-relaxed text-muted">{t("auth.login.pageDescription")}</p>
      </div>

      <div className="flex flex-col gap-4">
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
          variant="cinema"
          returnTo={returnTo}
          disabled={inputsLocked || Boolean(authInitErrorKey)}
          onError={(key) => setFormErrorKey(key)}
        />

        <div className="relative flex items-center py-0.5" aria-hidden="true">
          <div className="w-full border-t border-border" />
          <span className="shrink-0 bg-[#0C0C11] px-3 text-xs font-medium tracking-wide text-muted uppercase">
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
            disabled={inputsLocked}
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
            disabled={inputsLocked}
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
            className="rs-auth-primary-submit"
            disabled={inputsLocked || Boolean(authInitErrorKey)}
          >
            {isSubmitting ? t("auth.login.submitting") : t("auth.login.submitButton")}
          </Button>
        </form>
      </div>

      <div className="mt-5 flex flex-col gap-3 border-t border-border pt-4 text-xs text-muted">
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <span>{t("auth.login.noAccountPrompt")}</span>
          <Link
            to={ROUTE_PATHS.register}
            className="font-medium text-accent underline-offset-4 hover:underline"
          >
            {t("auth.login.createAccountLink")}
          </Link>
        </div>

        <div className="flex flex-col gap-1.5 border-t border-border/70 pt-3">
          <h2 className="text-[11px] font-semibold tracking-wider text-muted uppercase">
            {t("auth.common.preLaunchLegalTitle")}
          </h2>
          <p className="text-[11px] leading-relaxed text-muted">
            {t("auth.common.publicBrowsingNote")} {t("auth.common.preLaunchLegalBody")}
          </p>
          <div className="flex flex-wrap items-center gap-3 pt-0.5 text-xs">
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
      </div>
    </AuthCinemaShell>
  );
}
