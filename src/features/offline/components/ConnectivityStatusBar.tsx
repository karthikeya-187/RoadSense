import { Download, RefreshCw, Wifi, WifiOff, X } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { Button } from "@/components/ui/Button";
import { ROUTE_PATHS } from "@/config/routes";
import { useConnectivity } from "@/features/offline/hooks/useConnectivity";

export function ConnectivityStatusBar() {
  const { t } = useTranslation("common");
  const {
    isOnline,
    wasRecentlyReconnected,
    dismissReconnectedNotice,
    draftCount,
    canInstallApp,
    swUpdateWaiting,
    promptInstallApp,
    applySwUpdate,
  } = useConnectivity();
  const [installDismissed, setInstallDismissed] = useState(false);

  const showInstallPrompt = canInstallApp && !installDismissed;
  const showBar =
    !isOnline ||
    swUpdateWaiting ||
    showInstallPrompt ||
    (wasRecentlyReconnected && draftCount > 0) ||
    draftCount > 0;

  if (!showBar) {
    return null;
  }

  return (
    <div
      aria-live="polite"
      className="border-b border-border bg-subtle/60 px-4 py-2.5 text-xs text-foreground sm:px-6"
    >
      <div className="mx-auto flex w-full max-w-screen-2xl flex-col gap-2">
        {!isOnline ? (
          <div
            role="status"
            className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-pending-border bg-pending-bg px-3 py-2 text-pending-text"
          >
            <div className="flex items-start gap-2">
              <WifiOff className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{t("offline.status.offlineBanner")}</span>
            </div>
            {draftCount > 0 ? (
              <Button asChild variant="outline" size="sm">
                <Link to={ROUTE_PATHS.report}>{t("offline.status.openDrafts")}</Link>
              </Button>
            ) : null}
          </div>
        ) : null}

        {isOnline && wasRecentlyReconnected && draftCount > 0 ? (
          <div
            role="status"
            className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-verified-border bg-verified-bg px-3 py-2 text-verified-text"
          >
            <div className="flex items-center gap-2">
              <Wifi className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{t("offline.status.reconnectedReady", { count: draftCount })}</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button asChild variant="primary" size="sm">
                <Link to={ROUTE_PATHS.report}>{t("offline.status.reviewAndSyncCta")}</Link>
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={dismissReconnectedNotice}
                aria-label={t("offline.status.dismiss")}
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t("offline.status.dismiss")}</span>
              </Button>
            </div>
          </div>
        ) : null}

        {isOnline && draftCount > 0 && !wasRecentlyReconnected ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-border bg-card px-3 py-2">
            <span className="font-medium text-foreground">
              {t("offline.status.queuedBanner", { count: draftCount })}
            </span>
            <Button asChild variant="outline" size="sm">
              <Link to={ROUTE_PATHS.myReports}>{t("offline.status.openDrafts")}</Link>
            </Button>
          </div>
        ) : null}

        {swUpdateWaiting ? (
          <div
            role="status"
            className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-info-border bg-info-bg px-3 py-2 text-info-text"
          >
            <div className="flex items-center gap-2">
              <RefreshCw className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{t("pwa.updateBanner")}</span>
            </div>
            <Button type="button" variant="primary" size="sm" onClick={() => void applySwUpdate()}>
              {t("pwa.updateButton")}
            </Button>
          </div>
        ) : null}

        {showInstallPrompt ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-border bg-card px-3 py-2">
            <span>{t("pwa.installDescription")}</span>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void promptInstallApp()}
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t("pwa.installButton")}</span>
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setInstallDismissed(true)}
                aria-label={t("offline.status.dismiss")}
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
