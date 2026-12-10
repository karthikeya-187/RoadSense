import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useLocation, useNavigate } from "react-router";
import { PageContainer } from "@/components/layout/PageContainer";
import { Button } from "@/components/ui/Button";
import { ErrorState } from "@/components/ui/ErrorState";
import { LoadingIndicator } from "@/components/ui/LoadingIndicator";
import { ROUTE_PATHS } from "@/config/routes";
import { useAuth } from "@/features/auth/hooks/useAuth";
import {
  clearPendingAuthTransientState,
  consumeAuthReturnTo,
  exchangePkceCodeForSession,
  initializeSdkCallbackSession,
  mapAuthErrorToKey,
} from "@/features/auth/services/authService";
import { markPostCallbackWelcomePending } from "@/features/auth/utils/authTransitionState";

const processedPkceCodes = new Set<string>();

function readCallbackParameters(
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
  const hashClean = rawHash.startsWith("#") ? rawHash.slice(1) : rawHash;
  const hash = new URLSearchParams(hashClean);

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

export function AuthCallbackPage() {
  const { t } = useTranslation("common");
  const navigate = useNavigate();
  const location = useLocation();
  const { enterPasswordRecovery, isPasswordRecoveryActive, ensureAuthClientReady } = useAuth();
  const [callbackErrorKey, setCallbackErrorKey] = useState<string | null>(null);
  const recoveryRef = useRef(isPasswordRecoveryActive);

  useEffect(() => {
    recoveryRef.current = isPasswordRecoveryActive;
  }, [isPasswordRecoveryActive]);

  useEffect(() => {
    let isMounted = true;

    const completeCallback = async () => {
      const { code, type, errorCode, errorDescription } = readCallbackParameters(
        location.search,
        location.hash,
      );

      if (errorCode || errorDescription) {
        clearPendingAuthTransientState();
        window.history.replaceState({}, "", window.location.pathname);
        const normalizedErr = `${errorCode ?? ""} ${errorDescription ?? ""}`.toLowerCase();
        const mappedKey =
          errorCode === "access_denied" || normalizedErr.includes("access_denied")
            ? "auth.errors.googleCancelled"
            : mapAuthErrorToKey({ code: errorCode ?? undefined, message: errorDescription ?? "" });
        if (isMounted) {
          setCallbackErrorKey(mappedKey);
        }
        return;
      }

      await ensureAuthClientReady();
      const { initErrorKey, session, remainingCode } = await initializeSdkCallbackSession();

      if (initErrorKey) {
        window.history.replaceState({}, "", window.location.pathname);
        if (isMounted) {
          setCallbackErrorKey(initErrorKey);
        }
        return;
      }

      let activeSession = session;

      // Only attempt manual exchange if an unconsumed ?code= remained (for instance, missing
      // PKCE verifier or test environment where auto URL detection did not run). Never retry
      // after SDK failure, and never consume the same code twice across StrictMode renders.
      const candidateCode = remainingCode ?? (!activeSession ? code : null);
      if (candidateCode) {
        if (!processedPkceCodes.has(candidateCode)) {
          processedPkceCodes.add(candidateCode);
          const exchangeResult = await exchangePkceCodeForSession(candidateCode);
          if (!exchangeResult.ok || !exchangeResult.data) {
            window.history.replaceState({}, "", window.location.pathname);
            if (isMounted) {
              setCallbackErrorKey(exchangeResult.errorKey ?? "auth.errors.linkExpiredOrInvalid");
            }
            return;
          }
          activeSession = exchangeResult.data;
        } else if (!activeSession) {
          window.history.replaceState({}, "", window.location.pathname);
          if (isMounted) {
            setCallbackErrorKey("auth.errors.linkExpiredOrInvalid");
          }
          return;
        }
      }

      window.history.replaceState({}, "", window.location.pathname);

      if (!activeSession) {
        if (isMounted) {
          setCallbackErrorKey("auth.errors.linkExpiredOrInvalid");
        }
        return;
      }

      if (type === "recovery" || recoveryRef.current) {
        enterPasswordRecovery();
        if (isMounted) {
          void navigate(ROUTE_PATHS.resetPassword, { replace: true });
        }
        return;
      }

      const nextPath = consumeAuthReturnTo(ROUTE_PATHS.account);
      markPostCallbackWelcomePending();
      if (isMounted) {
        void navigate(nextPath, { replace: true });
      }
    };

    void completeCallback();

    return () => {
      isMounted = false;
    };
  }, [ensureAuthClientReady, enterPasswordRecovery, location.hash, location.search, navigate]);

  if (callbackErrorKey) {
    return (
      <PageContainer>
        <ErrorState
          title={t("auth.callback.errorTitle")}
          description={t(callbackErrorKey)}
          action={
            <div className="flex flex-wrap gap-2">
              <Button asChild>
                <Link to={ROUTE_PATHS.login}>{t("auth.callback.returnToLogin")}</Link>
              </Button>
              <Button asChild variant="outline">
                <Link to={ROUTE_PATHS.verifyEmail}>{t("auth.callback.resendVerification")}</Link>
              </Button>
            </div>
          }
        />
      </PageContainer>
    );
  }

  return (
    <PageContainer>
      <LoadingIndicator label={t("auth.callback.verifying")} />
    </PageContainer>
  );
}
