import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link, Navigate, useLocation } from "react-router";
import { PageContainer } from "@/components/layout/PageContainer";
import { Button } from "@/components/ui/Button";
import { ErrorState } from "@/components/ui/ErrorState";
import { LoadingIndicator } from "@/components/ui/LoadingIndicator";
import { ROUTE_PATHS } from "@/config/routes";
import { AuthPostCallbackWelcomeScreen } from "@/features/auth/components/AuthCinemaShell";
import { LegalOnboardingGate } from "@/features/auth/components/LegalOnboardingGate";
import {
  AUTH_POST_CALLBACK_WELCOME_MS,
  AUTH_REDUCED_TOTAL_MS,
} from "@/features/auth/config/authVideoConfig";
import { useAuth } from "@/features/auth/hooks/useAuth";
import {
  consumePostCallbackWelcomePending,
  hasPostCallbackWelcomePending,
} from "@/features/auth/utils/authTransitionState";
import { sanitizeReturnTo } from "@/features/auth/utils/redirect";

interface ProtectedRouteProps {
  children: ReactNode;
}

/**
 * UI-level authentication boundary guarding private contributor pages.
 * Actual security enforcement remains inside PostgreSQL RLS policies.
 */
export function ProtectedRoute({ children }: ProtectedRouteProps) {
  const { t } = useTranslation("common");
  const {
    status,
    profile,
    isAccountLoading,
    errorKey,
    retryAuthInitialization,
    ensureAuthClientReady,
  } = useAuth();
  const location = useLocation();
  const [showPostCallbackWelcome, setShowPostCallbackWelcome] = useState(false);

  useEffect(() => {
    void ensureAuthClientReady();
  }, [ensureAuthClientReady]);

  // Display welcome stage cleanly once OAuth/verification completes and legal onboarding (if any) is settled.
  useEffect(() => {
    if (status !== "authenticated" || isAccountLoading || profile?.needsLegalOnboarding) {
      return;
    }
    if (!hasPostCallbackWelcomePending()) {
      return;
    }
    const rafId = window.requestAnimationFrame(() => {
      if (consumePostCallbackWelcomePending()) {
        setShowPostCallbackWelcome(true);
      }
    });
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [isAccountLoading, profile?.needsLegalOnboarding, status]);

  useEffect(() => {
    if (!showPostCallbackWelcome) {
      return;
    }
    const reduced =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const delayMs = reduced ? AUTH_REDUCED_TOTAL_MS : AUTH_POST_CALLBACK_WELCOME_MS;
    const timer = window.setTimeout(() => {
      setShowPostCallbackWelcome(false);
    }, delayMs);
    return () => {
      window.clearTimeout(timer);
    };
  }, [showPostCallbackWelcome]);

  if (status === "initializing") {
    return (
      <PageContainer>
        <LoadingIndicator label={t("auth.session.initializing")} />
      </PageContainer>
    );
  }

  if (status === "error" && errorKey) {
    return (
      <PageContainer>
        <ErrorState
          title={t("auth.errors.sessionCheckTitle")}
          description={t(errorKey)}
          action={
            <div className="flex flex-wrap gap-2">
              <Button type="button" onClick={retryAuthInitialization}>
                {t("common.retry")}
              </Button>
              <Button asChild variant="outline">
                <Link to={ROUTE_PATHS.home}>{t("unavailable.returnHome")}</Link>
              </Button>
            </div>
          }
        />
      </PageContainer>
    );
  }

  if (status === "password_recovery") {
    return <Navigate to={ROUTE_PATHS.resetPassword} replace />;
  }

  if (status !== "authenticated") {
    const safeNext = sanitizeReturnTo(`${location.pathname}${location.search}`);
    const loginTarget =
      safeNext === ROUTE_PATHS.account
        ? ROUTE_PATHS.login
        : `${ROUTE_PATHS.login}?next=${encodeURIComponent(safeNext)}`;
    return <Navigate to={loginTarget} replace />;
  }

  if (profile?.needsLegalOnboarding) {
    return <LegalOnboardingGate />;
  }

  if (showPostCallbackWelcome) {
    return <AuthPostCallbackWelcomeScreen />;
  }

  return <>{children}</>;
}
