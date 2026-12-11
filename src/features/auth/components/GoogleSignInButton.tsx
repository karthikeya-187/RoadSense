import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AuthStatusBanner } from "@/features/auth/components/AuthStatusBanner";
import { GoogleBrandMark } from "@/features/auth/components/GoogleBrandMark";
import { useAuth } from "@/features/auth/hooks/useAuth";
import { startGoogleOAuthSignIn } from "@/features/auth/services/authService";

interface GoogleSignInButtonProps {
  returnTo?: string;
  disabled?: boolean;
  onError?: (errorKey: string) => void;
  variant?: "default" | "cinema";
}

export function GoogleSignInButton({
  returnTo,
  disabled = false,
  onError,
  variant = "default",
}: GoogleSignInButtonProps) {
  const { t } = useTranslation("common");
  const { isGoogleOAuthAvailable, isGoogleOAuthChecking, errorKey } = useAuth();
  const [isRedirecting, setIsRedirecting] = useState(false);

  const isClientConfigError =
    errorKey === "auth.errors.configMissing" || errorKey === "auth.errors.configInvalid";

  const buttonClassName =
    variant === "cinema"
      ? "rs-auth-google-btn"
      : "inline-flex min-h-10 w-full cursor-pointer items-center justify-center gap-2.5 rounded-[6px] border border-border-strong bg-white px-4 py-2 text-sm font-medium text-slate-900 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-55 dark:border-[#8E918F] dark:bg-[#131314] dark:text-[#E3E3E3] dark:hover:bg-[#1F242D]";

  const loadingClassName =
    variant === "cinema"
      ? "rs-auth-google-btn cursor-wait opacity-70"
      : "inline-flex min-h-10 w-full cursor-wait items-center justify-center gap-2.5 rounded-[6px] border border-border-strong bg-white px-4 py-2 text-sm font-medium text-slate-900 opacity-70 dark:border-[#8E918F] dark:bg-[#131314] dark:text-[#E3E3E3]";

  if (isGoogleOAuthChecking) {
    return (
      <button type="button" disabled aria-busy="true" className={loadingClassName}>
        <GoogleBrandMark className="h-4 w-4 shrink-0" />
        <span>{t("auth.google.continueButton")}</span>
      </button>
    );
  }

  if (isClientConfigError) {
    return (
      <button type="button" disabled className={buttonClassName}>
        <GoogleBrandMark className="h-4 w-4 shrink-0" />
        <span>{t("auth.google.continueButton")}</span>
      </button>
    );
  }

  if (!isGoogleOAuthAvailable) {
    return <AuthStatusBanner tone="info" message={t("auth.google.unavailableNotice")} />;
  }

  const handleGoogleSignIn = async () => {
    if (isRedirecting || disabled) {
      return;
    }
    setIsRedirecting(true);
    const result = await startGoogleOAuthSignIn(returnTo);
    if (!result.ok) {
      setIsRedirecting(false);
      onError?.(result.errorKey ?? "auth.errors.genericError");
    }
  };

  return (
    <button
      type="button"
      onClick={() => void handleGoogleSignIn()}
      disabled={disabled || isRedirecting}
      className={buttonClassName}
    >
      <GoogleBrandMark className="h-4 w-4 shrink-0" />
      <span>{isRedirecting ? t("auth.google.redirecting") : t("auth.google.continueButton")}</span>
    </button>
  );
}
