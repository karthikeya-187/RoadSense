import { AlertTriangle, ShieldCheck } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useTheme } from "@/hooks/useTheme";

interface TurnstileApi {
  render: (
    container: HTMLElement,
    options: {
      sitekey: string;
      theme?: "dark" | "light" | "auto";
      language?: string;
      callback?: (token: string) => void;
      "expired-callback"?: () => void;
      "error-callback"?: (errorCode?: string) => void;
    },
  ) => string;
  reset: (widgetId?: string) => void;
  remove: (widgetId?: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const TURNSTILE_SCRIPT_ID = "roadsense-cf-turnstile-script";
const TURNSTILE_SCRIPT_SRC =
  "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

let scriptLoadPromise: Promise<void> | null = null;

function ensureTurnstileScriptLoaded(): Promise<void> {
  if (typeof window === "undefined") {
    return Promise.reject(new Error("Window unavailable"));
  }
  if (window.turnstile) {
    return Promise.resolve();
  }
  if (scriptLoadPromise) {
    return scriptLoadPromise;
  }

  scriptLoadPromise = new Promise<void>((resolve, reject) => {
    const existing = document.getElementById(TURNSTILE_SCRIPT_ID) as HTMLScriptElement | null;
    if (existing) {
      if (window.turnstile) {
        resolve();
        return;
      }
      if (existing.dataset.loadState === "loading") {
        existing.addEventListener("load", () => resolve(), { once: true });
        existing.addEventListener(
          "error",
          () => {
            scriptLoadPromise = null;
            reject(new Error("Turnstile script load failed"));
          },
          { once: true },
        );
        return;
      }
      // Remove stale/failed script elements before inserting a clean retry
      existing.remove();
    }

    const script = document.createElement("script");
    script.id = TURNSTILE_SCRIPT_ID;
    script.src = TURNSTILE_SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.dataset.loadState = "loading";
    script.onload = () => {
      script.dataset.loadState = "ready";
      resolve();
    };
    script.onerror = () => {
      script.dataset.loadState = "error";
      scriptLoadPromise = null;
      reject(new Error("Turnstile script load failed"));
    };
    document.head.appendChild(script);
  });

  return scriptLoadPromise;
}

interface TurnstileWidgetProps {
  siteKey: string | null;
  resetNonce: number;
  disabled?: boolean;
  onTokenChange: (token: string | null) => void;
}

export function TurnstileWidget({ siteKey, resetNonce, onTokenChange }: TurnstileWidgetProps) {
  const { t, i18n } = useTranslation("common");
  const { resolvedTheme } = useTheme();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | null>(null);
  const onTokenChangeRef = useRef(onTokenChange);
  const resetNonceRef = useRef(resetNonce);
  const renderSeqRef = useRef(0);
  const activeWidgetSeqRef = useRef<number | null>(null);

  useEffect(() => {
    onTokenChangeRef.current = onTokenChange;
    resetNonceRef.current = resetNonce;
  }, [onTokenChange, resetNonce]);

  const [failedSiteKey, setFailedSiteKey] = useState<string | null>(null);
  const [statusState, setStatusState] = useState<{
    nonce: number;
    value: "idle" | "verified" | "expired" | "error";
  }>({ nonce: 0, value: "idle" });

  const loadFailed = siteKey !== null && failedSiteKey === siteKey;
  const challengeStatus = statusState.nonce === resetNonce ? statusState.value : "idle";
  const mountFnRef = useRef<(() => void) | null>(null);
  const prevResetNonceRef = useRef(resetNonce);

  useEffect(() => {
    if (!siteKey) {
      mountFnRef.current = null;
      return;
    }

    let cancelled = false;

    const mountWidget = () => {
      const seq = ++renderSeqRef.current;

      void ensureTurnstileScriptLoaded()
        .then(() => {
          if (cancelled || !containerRef.current || !window.turnstile) {
            return;
          }
          setFailedSiteKey(null);
          if (widgetIdRef.current) {
            try {
              window.turnstile.remove(widgetIdRef.current);
            } catch {
              // Ignore cleanup failure for replaced widget
            }
            widgetIdRef.current = null;
          }
          containerRef.current.replaceChildren();
          activeWidgetSeqRef.current = seq;

          const widgetId = window.turnstile.render(containerRef.current, {
            sitekey: siteKey,
            theme: resolvedTheme,
            // Cloudflare Turnstile does not support 'te'; use 'auto' when UI is Telugu
            language: i18n.resolvedLanguage === "te" ? "auto" : "en",
            callback: (token: string) => {
              if (cancelled || activeWidgetSeqRef.current !== seq) {
                return;
              }
              setFailedSiteKey(null);
              setStatusState({ nonce: resetNonceRef.current, value: "verified" });
              onTokenChangeRef.current(token);
            },
            "expired-callback": () => {
              if (cancelled || activeWidgetSeqRef.current !== seq) {
                return;
              }
              setStatusState({ nonce: resetNonceRef.current, value: "expired" });
              onTokenChangeRef.current(null);
            },
            "error-callback": () => {
              if (cancelled || activeWidgetSeqRef.current !== seq) {
                return;
              }
              setStatusState({ nonce: resetNonceRef.current, value: "error" });
              onTokenChangeRef.current(null);
            },
          });
          widgetIdRef.current = widgetId;
        })
        .catch(() => {
          if (!cancelled) {
            setFailedSiteKey(siteKey);
            onTokenChangeRef.current(null);
          }
        });
    };

    mountFnRef.current = mountWidget;
    mountWidget();

    return () => {
      cancelled = true;
      mountFnRef.current = null;
      activeWidgetSeqRef.current = null;
      if (widgetIdRef.current && window.turnstile) {
        try {
          window.turnstile.remove(widgetIdRef.current);
        } catch {
          // Ignore unmount cleanup failure
        }
        widgetIdRef.current = null;
      }
    };
  }, [siteKey, resolvedTheme, i18n.resolvedLanguage]);

  useEffect(() => {
    if (prevResetNonceRef.current === resetNonce) {
      return;
    }
    prevResetNonceRef.current = resetNonce;
    onTokenChangeRef.current(null);
    if (widgetIdRef.current && window.turnstile) {
      try {
        window.turnstile.reset(widgetIdRef.current);
        return;
      } catch {
        widgetIdRef.current = null;
      }
    }
    mountFnRef.current?.();
  }, [resetNonce]);

  if (!siteKey) {
    return (
      <div
        role="status"
        className="flex items-start gap-2 rounded-[6px] border border-pending-border bg-pending-bg px-3 py-2.5 text-xs leading-relaxed text-pending-text"
      >
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <span>{t("anonymousReport.turnstile.notConfigured")}</span>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <div ref={containerRef} data-testid="turnstile-widget-host" className="min-h-[65px]" />
      {loadFailed ? (
        <p role="alert" className="text-xs text-hazard-text">
          {t("anonymousReport.turnstile.loadFailed")}
        </p>
      ) : null}
      {challengeStatus === "expired" ? (
        <p role="status" className="text-xs text-pending-text">
          {t("anonymousReport.turnstile.expired")}
        </p>
      ) : null}
      {challengeStatus === "error" ? (
        <p role="alert" className="text-xs text-hazard-text">
          {t("anonymousReport.turnstile.challengeError")}
        </p>
      ) : null}
      {challengeStatus === "verified" ? (
        <p className="inline-flex items-center gap-1.5 text-xs text-verified-text">
          <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{t("anonymousReport.turnstile.verified")}</span>
        </p>
      ) : null}
    </div>
  );
}
