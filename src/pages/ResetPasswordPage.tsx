import { useEffect, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Link, useLocation, useNavigate } from "react-router";
import { PageContainer } from "@/components/layout/PageContainer";
import { Button } from "@/components/ui/Button";
import { ErrorState } from "@/components/ui/ErrorState";
import { LoadingIndicator } from "@/components/ui/LoadingIndicator";
import { ROUTE_PATHS } from "@/config/routes";
import { AuthPageCard } from "@/features/auth/components/AuthPageCard";
import { AuthStatusBanner } from "@/features/auth/components/AuthStatusBanner";
import { PasswordInputField } from "@/features/auth/components/PasswordInputField";
import { useAuth } from "@/features/auth/hooks/useAuth";
import {
  exchangePkceCodeForSession,
  initializeSdkCallbackSession,
  mapAuthErrorToKey,
  updateAuthenticatedPassword,
} from "@/features/auth/services/authService";
import {
  PASSWORD_POLICY,
  validateNewPassword,
  validatePasswordConfirmation,
} from "@/features/auth/validation/authValidation";

const processedRecoveryCodes = new Set<string>();

function readRecoveryUrlState(
  routerSearch: string,
  routerHash: string,
): {
  code: string | null;
  type: string | null;
  errorCode: string | null;
  errorDescription: string | null;
} {
  const searchStr = routerSearch || window.location.search;
  const search = new URLSearchParams(searchStr);
  const rawHash = routerHash || window.location.hash;
  const hashRaw = rawHash.startsWith("#") ? rawHash.slice(1) : rawHash;
  const hash = new URLSearchParams(hashRaw);

  return {
    code: search.get("code"),
    type: search.get("type") ?? hash.get("type"),
    errorCode:
      search.get("error_code") ??
      search.get("error") ??
      hash.get("error_code") ??
      hash.get("error"),
    errorDescription: search.get("error_description") ?? hash.get("error_description"),
  };
}

export function ResetPasswordPage() {
  const { t } = useTranslation("common");
  const navigate = useNavigate();
  const location = useLocation();
  const {
    status,
    isPasswordRecoveryActive,
    enterPasswordRecovery,
    clearPasswordRecovery,
    refreshAccount,
    ensureAuthClientReady,
    errorKey: authInitErrorKey,
  } = useAuth();

  const [isValidatingLink, setIsValidatingLink] = useState(true);
  const [linkErrorKey, setLinkErrorKey] = useState<string | null>(null);
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [newPasswordErrorKey, setNewPasswordErrorKey] = useState<string | null>(null);
  const [confirmPasswordErrorKey, setConfirmPasswordErrorKey] = useState<string | null>(null);
  const [formErrorKey, setFormErrorKey] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [resetCompleted, setResetCompleted] = useState(false);

  useEffect(() => {
    let isMounted = true;

    const verifyRecoveryContext = async () => {
      const { code, type, errorCode, errorDescription } = readRecoveryUrlState(
        location.search,
        location.hash,
      );

      if (errorCode || errorDescription) {
        window.history.replaceState({}, "", window.location.pathname);
        if (isMounted) {
          setLinkErrorKey(
            mapAuthErrorToKey({ code: errorCode ?? undefined, message: errorDescription ?? "" }),
          );
          setIsValidatingLink(false);
        }
        return;
      }

      await ensureAuthClientReady();
      const { initErrorKey, session, remainingCode } = await initializeSdkCallbackSession();

      if (initErrorKey) {
        window.history.replaceState({}, "", window.location.pathname);
        if (isMounted) {
          setLinkErrorKey(initErrorKey);
          setIsValidatingLink(false);
        }
        return;
      }

      let recoverySession = session;
      const candidateCode = remainingCode ?? (!recoverySession ? code : null);

      if (candidateCode) {
        if (!processedRecoveryCodes.has(candidateCode)) {
          processedRecoveryCodes.add(candidateCode);
          const exchange = await exchangePkceCodeForSession(candidateCode);
          if (!exchange.ok || !exchange.data) {
            window.history.replaceState({}, "", window.location.pathname);
            if (isMounted) {
              setLinkErrorKey(exchange.errorKey ?? "auth.errors.linkExpiredOrInvalid");
              setIsValidatingLink(false);
            }
            return;
          }
          recoverySession = exchange.data;
        } else if (!recoverySession) {
          window.history.replaceState({}, "", window.location.pathname);
          if (isMounted) {
            setLinkErrorKey("auth.errors.linkExpiredOrInvalid");
            setIsValidatingLink(false);
          }
          return;
        }

        window.history.replaceState({}, "", window.location.pathname);
        if (recoverySession) {
          enterPasswordRecovery();
        } else if (isMounted) {
          setLinkErrorKey("auth.errors.linkExpiredOrInvalid");
        }
      } else if (type === "recovery") {
        window.history.replaceState({}, "", window.location.pathname);
        if (recoverySession) {
          enterPasswordRecovery();
        } else if (isMounted) {
          setLinkErrorKey("auth.errors.linkExpiredOrInvalid");
        }
      }

      if (isMounted) {
        setIsValidatingLink(false);
      }
    };

    void verifyRecoveryContext();

    return () => {
      isMounted = false;
    };
  }, [ensureAuthClientReady, enterPasswordRecovery, location.hash, location.search]);

  if (isValidatingLink || status === "initializing") {
    return (
      <PageContainer>
        <LoadingIndicator label={t("auth.resetPassword.validatingLink")} />
      </PageContainer>
    );
  }

  if (linkErrorKey || authInitErrorKey) {
    return (
      <PageContainer>
        <ErrorState
          title={t("auth.resetPassword.invalidLinkTitle")}
          description={t(linkErrorKey ?? authInitErrorKey ?? "auth.errors.linkExpiredOrInvalid")}
          action={
            <div className="flex flex-wrap gap-2">
              <Button asChild>
                <Link to={ROUTE_PATHS.forgotPassword}>
                  {t("auth.resetPassword.requestNewLink")}
                </Link>
              </Button>
              <Button asChild variant="outline">
                <Link to={ROUTE_PATHS.login}>{t("auth.forgotPassword.backToLogin")}</Link>
              </Button>
            </div>
          }
        />
      </PageContainer>
    );
  }

  if (resetCompleted) {
    return (
      <AuthPageCard
        badge={t("auth.resetPassword.badge")}
        title={t("auth.resetPassword.pageTitle")}
        description={t("auth.resetPassword.pageDescription")}
        cardTitle={t("auth.resetPassword.successTitle")}
        cardDescription={t("auth.resetPassword.successDescription")}
        showWhyAccount={false}
      >
        <AuthStatusBanner tone="success" message={t("auth.resetPassword.successBanner")} />
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            onClick={() => void navigate(ROUTE_PATHS.account, { replace: true })}
          >
            {t("auth.resetPassword.continueToAccount")}
          </Button>
          <Button asChild variant="outline">
            <Link to={ROUTE_PATHS.login}>{t("auth.forgotPassword.backToLogin")}</Link>
          </Button>
        </div>
      </AuthPageCard>
    );
  }

  // Strictly block ordinary non-recovery sessions from bypassing recovery validation.
  if (!isPasswordRecoveryActive) {
    return (
      <PageContainer>
        <ErrorState
          title={t("auth.resetPassword.recoveryRequiredTitle")}
          description={t("auth.resetPassword.recoveryRequiredDescription")}
          action={
            <div className="flex flex-wrap gap-2">
              <Button asChild>
                <Link to={ROUTE_PATHS.forgotPassword}>
                  {t("auth.resetPassword.requestNewLink")}
                </Link>
              </Button>
              <Button asChild variant="outline">
                <Link to={status === "authenticated" ? ROUTE_PATHS.account : ROUTE_PATHS.login}>
                  {status === "authenticated"
                    ? t("routes.account.label")
                    : t("auth.forgotPassword.backToLogin")}
                </Link>
              </Button>
            </div>
          }
        />
      </PageContainer>
    );
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSubmitting) {
      return;
    }

    const nextPwdErr = validateNewPassword(newPassword);
    const nextConfirmErr = validatePasswordConfirmation(newPassword, confirmPassword);
    setNewPasswordErrorKey(nextPwdErr);
    setConfirmPasswordErrorKey(nextConfirmErr);
    setFormErrorKey(null);

    if (nextPwdErr || nextConfirmErr) {
      return;
    }

    setIsSubmitting(true);
    const result = await updateAuthenticatedPassword(newPassword);
    setIsSubmitting(false);

    if (!result.ok) {
      setFormErrorKey(result.errorKey ?? "auth.errors.genericError");
      return;
    }

    clearPasswordRecovery();
    await refreshAccount();
    setResetCompleted(true);
  };

  return (
    <AuthPageCard
      badge={t("auth.resetPassword.badge")}
      title={t("auth.resetPassword.pageTitle")}
      description={t("auth.resetPassword.pageDescription")}
      cardTitle={t("auth.resetPassword.cardTitle")}
      cardDescription={t("auth.resetPassword.cardDescription")}
      showWhyAccount={false}
    >
      {formErrorKey ? <AuthStatusBanner tone="error" message={t(formErrorKey)} /> : null}

      <form onSubmit={(e) => void handleSubmit(e)} noValidate className="flex flex-col gap-4">
        <PasswordInputField
          label={t("auth.fields.newPasswordLabel")}
          name="newPassword"
          autoComplete="new-password"
          required
          value={newPassword}
          onChange={(e) => {
            setNewPassword(e.target.value);
            if (newPasswordErrorKey) {
              setNewPasswordErrorKey(null);
            }
          }}
          hint={t("auth.validation.passwordPolicyHint", { min: PASSWORD_POLICY.minLength })}
          error={newPasswordErrorKey ? t(newPasswordErrorKey) : undefined}
          placeholder={t("auth.fields.newPasswordPlaceholder")}
          disabled={isSubmitting}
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
          disabled={isSubmitting}
        />

        <Button type="submit" className="w-full" disabled={isSubmitting}>
          {isSubmitting ? t("auth.resetPassword.submitting") : t("auth.resetPassword.submitButton")}
        </Button>
      </form>
    </AuthPageCard>
  );
}
