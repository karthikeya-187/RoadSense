import { useEffect, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link, Navigate, useLocation } from "react-router";
import { PageContainer } from "@/components/layout/PageContainer";
import { Button } from "@/components/ui/Button";
import { ErrorState } from "@/components/ui/ErrorState";
import { LoadingIndicator } from "@/components/ui/LoadingIndicator";
import { ROUTE_PATHS } from "@/config/routes";
import { LegalOnboardingGate } from "@/features/auth/components/LegalOnboardingGate";
import { useAuth } from "@/features/auth/hooks/useAuth";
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
  const { status, profile, errorKey, retryAuthInitialization, ensureAuthClientReady } = useAuth();
  const location = useLocation();

  useEffect(() => {
    void ensureAuthClientReady();
  }, [ensureAuthClientReady]);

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

  return <>{children}</>;
}
