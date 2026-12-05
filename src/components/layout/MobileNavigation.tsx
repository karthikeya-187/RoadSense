import { Download, Menu, Wifi, WifiOff, X } from "lucide-react";
import { Dialog } from "radix-ui";
import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocation } from "react-router";
import { RoadSenseMark } from "@/assets/RoadSenseMark";
import { NavigationItem } from "@/components/layout/NavigationItem";
import { Button } from "@/components/ui/Button";
import {
  AUTH_GUEST_NAV_ROUTES,
  AUTH_USER_NAV_ROUTES,
  PRIMARY_NAV_ROUTES,
  UPCOMING_NAV_ROUTES,
} from "@/config/routes";
import { useOptionalAuth } from "@/features/auth/hooks/useAuth";
import { useConnectivity } from "@/features/offline/hooks/useConnectivity";

export function MobileNavigation() {
  const { t } = useTranslation("common");
  const auth = useOptionalAuth();
  const { isOnline, canInstallApp, promptInstallApp, draftCount } = useConnectivity();
  const location = useLocation();
  const [openedPathname, setOpenedPathname] = useState<string | null>(null);
  const drawerId = useId();
  const accountNavRoutes =
    auth?.status === "authenticated" ? AUTH_USER_NAV_ROUTES : AUTH_GUEST_NAV_ROUTES;

  const open = openedPathname === location.pathname;

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }

    const mediaQuery = window.matchMedia("(min-width: 768px)");
    const handleViewportChange = (event: MediaQueryListEvent) => {
      if (event.matches) {
        setOpenedPathname(null);
      }
    };

    if (typeof mediaQuery.addEventListener === "function") {
      mediaQuery.addEventListener("change", handleViewportChange);
      return () => mediaQuery.removeEventListener("change", handleViewportChange);
    }

    return;
  }, []);

  const handleOpenChange = (nextOpen: boolean) => {
    setOpenedPathname(nextOpen ? location.pathname : null);
  };

  return (
    <Dialog.Root open={open} onOpenChange={handleOpenChange}>
      <Dialog.Trigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={t("nav.openMenuAria")}
          aria-expanded={open}
          aria-controls={drawerId}
          className="min-h-10 px-2.5 md:hidden"
        >
          <Menu className="h-4 w-4" aria-hidden="true" />
          <span>{t("nav.menuButton")}</span>
        </Button>
      </Dialog.Trigger>

      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-slate-950/55 md:hidden" />
        <Dialog.Content
          id={drawerId}
          className="fixed inset-y-0 left-0 z-50 flex w-[min(19rem,calc(100vw-2rem))] flex-col border-r border-border bg-card text-foreground shadow-sm focus:outline-none md:hidden"
        >
          <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
            <div className="flex items-center gap-2.5">
              <RoadSenseMark className="h-7 w-7 shrink-0" />
              <Dialog.Title className="text-base font-semibold tracking-tight text-foreground">
                {t("app.brand")}
              </Dialog.Title>
            </div>
            <Dialog.Close asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t("nav.closeMenuAria")}
                className="min-h-10 min-w-10"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </Button>
            </Dialog.Close>
          </div>

          <Dialog.Description className="sr-only">
            {t("nav.mobileDrawerDescription")}
          </Dialog.Description>

          <nav
            aria-label={t("nav.mobileAriaLabel")}
            className="flex flex-1 flex-col gap-5 overflow-y-auto p-4"
          >
            <div className="flex flex-col gap-1.5">
              <p className="px-3 text-xs font-semibold tracking-wide text-muted uppercase">
                {t("nav.sections.available")}
              </p>
              <ul className="flex flex-col gap-1">
                {PRIMARY_NAV_ROUTES.map((route) => (
                  <li key={route.id}>
                    <NavigationItem route={route} onSelect={() => setOpenedPathname(null)} />
                  </li>
                ))}
              </ul>
            </div>

            <div className="flex flex-col gap-1.5 border-t border-border pt-4">
              <p className="px-3 text-xs font-semibold tracking-wide text-muted uppercase">
                {t("nav.sections.account")}
              </p>
              <ul className="flex flex-col gap-1">
                {accountNavRoutes.map((route) => (
                  <li key={route.id}>
                    <NavigationItem route={route} onSelect={() => setOpenedPathname(null)} />
                  </li>
                ))}
              </ul>
            </div>

            {UPCOMING_NAV_ROUTES.length > 0 ? (
              <div className="flex flex-col gap-1.5 border-t border-border pt-4">
                <p className="px-3 text-xs font-semibold tracking-wide text-muted uppercase">
                  {t("nav.sections.upcoming")}
                </p>
                <ul className="flex flex-col gap-1">
                  {UPCOMING_NAV_ROUTES.map((route) => (
                    <li key={route.id}>
                      <NavigationItem route={route} />
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </nav>

          <div className="flex flex-col gap-2.5 border-t border-border p-4 text-xs leading-relaxed text-muted">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                {isOnline ? (
                  <Wifi className="h-3.5 w-3.5 text-verified-text" aria-hidden="true" />
                ) : (
                  <WifiOff className="h-3.5 w-3.5 text-pending-text" aria-hidden="true" />
                )}
                <span>{isOnline ? t("offline.status.online") : t("offline.status.offline")}</span>
              </span>
              {draftCount > 0 ? (
                <span className="font-medium text-foreground tabular-nums">
                  {t("offline.status.queuedBanner", { count: draftCount })}
                </span>
              ) : null}
            </div>
            {canInstallApp ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setOpenedPathname(null);
                  void promptInstallApp();
                }}
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t("pwa.installButton")}</span>
              </Button>
            ) : null}
            <div>
              <p className="font-medium text-foreground">{t("nav.sidebarPilotTitle")}</p>
              <p className="mt-1">{t("nav.sidebarPilotNote")}</p>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
