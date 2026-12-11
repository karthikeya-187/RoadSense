import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { NavigationItem } from "@/components/layout/NavigationItem";
import { STORAGE_KEYS } from "@/config/constants";
import {
  AUTH_GUEST_NAV_ROUTES,
  AUTH_USER_NAV_ROUTES,
  PRIMARY_NAV_ROUTES,
  UPCOMING_NAV_ROUTES,
} from "@/config/routes";
import { useOptionalAuth } from "@/features/auth/hooks/useAuth";
import { cn } from "@/lib/cn";

function readInitialCollapsedState(): boolean {
  try {
    return typeof window !== "undefined" &&
      window.localStorage.getItem(STORAGE_KEYS.sidebarCollapsed) === "1"
      ? true
      : false;
  } catch {
    return false;
  }
}

export function Sidebar() {
  const { t } = useTranslation("common");
  const auth = useOptionalAuth();
  const [isCollapsed, setIsCollapsed] = useState<boolean>(readInitialCollapsedState);
  const navContainerId = useId();
  const accountNavRoutes =
    auth?.status === "authenticated" ? AUTH_USER_NAV_ROUTES : AUTH_GUEST_NAV_ROUTES;

  const toggleCollapsed = () => {
    setIsCollapsed((previous) => {
      const next = !previous;
      try {
        window.localStorage.setItem(STORAGE_KEYS.sidebarCollapsed, next ? "1" : "0");
      } catch {
        // Ignore storage write restriction in locked-down browser contexts.
      }
      return next;
    });
  };

  const collapseLabel = isCollapsed ? t("nav.expandSidebar") : t("nav.collapseSidebar");

  return (
    <aside
      aria-label={t("nav.sidebarAriaLabel")}
      data-collapsed={isCollapsed ? "true" : "false"}
      className={cn(
        "hidden border-r border-border bg-card transition-[width] duration-200 motion-reduce:transition-none lg:flex lg:shrink-0 lg:flex-col",
        isCollapsed ? "lg:w-[68px]" : "lg:w-[236px]",
      )}
    >
      <div
        className={cn(
          "flex items-center border-b border-border px-3 py-2.5",
          isCollapsed ? "justify-center" : "justify-between",
        )}
      >
        {!isCollapsed ? (
          <span className="px-1 text-xs font-medium text-muted">{t("nav.sections.available")}</span>
        ) : null}
        <div className="group/collapse relative">
          <button
            type="button"
            onClick={toggleCollapsed}
            aria-expanded={!isCollapsed}
            aria-controls={navContainerId}
            aria-label={collapseLabel}
            title={collapseLabel}
            className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-[6px] text-muted transition-colors hover:bg-subtle hover:text-foreground"
          >
            {isCollapsed ? (
              <PanelLeftOpen className="h-4 w-4" aria-hidden="true" />
            ) : (
              <PanelLeftClose className="h-4 w-4" aria-hidden="true" />
            )}
          </button>
          {isCollapsed ? (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-[calc(100%+10px)] z-40 hidden -translate-y-1/2 rounded-[6px] border border-border-strong bg-card px-2.5 py-1.5 text-xs font-medium whitespace-nowrap text-foreground opacity-0 transition-opacity duration-150 group-focus-within/collapse:opacity-100 group-hover/collapse:opacity-100 lg:block"
            >
              {collapseLabel}
            </span>
          ) : null}
        </div>
      </div>

      <div
        id={navContainerId}
        className={cn("flex flex-1 flex-col gap-5 py-3.5", isCollapsed ? "px-2" : "px-3")}
      >
        <nav aria-label={t("nav.primaryAriaLabel")} className="flex flex-col gap-5">
          <ul className="flex flex-col gap-1">
            {PRIMARY_NAV_ROUTES.map((route) => (
              <li key={route.id}>
                <NavigationItem route={route} collapsed={isCollapsed} />
              </li>
            ))}
          </ul>

          {UPCOMING_NAV_ROUTES.length > 0 ? (
            <div className="flex flex-col gap-1.5 border-t border-border pt-4">
              {!isCollapsed ? (
                <p className="px-3 text-xs font-medium text-muted">{t("nav.sections.upcoming")}</p>
              ) : null}
              <ul className="flex flex-col gap-1">
                {UPCOMING_NAV_ROUTES.map((route) => (
                  <li key={route.id}>
                    <NavigationItem route={route} collapsed={isCollapsed} />
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </nav>

        <nav
          aria-label={t("nav.accountAriaLabel")}
          className="flex flex-col gap-1.5 border-t border-border pt-4"
        >
          {!isCollapsed ? (
            <p className="px-3 text-xs font-medium text-muted">{t("nav.sections.account")}</p>
          ) : null}
          <ul className="flex flex-col gap-1">
            {accountNavRoutes.map((route) => (
              <li key={route.id}>
                <NavigationItem route={route} collapsed={isCollapsed} />
              </li>
            ))}
          </ul>
        </nav>
      </div>

      {!isCollapsed ? (
        <div className="border-t border-border px-4 py-3.5 text-xs leading-relaxed text-muted">
          <p className="font-medium text-foreground">{t("nav.sidebarPilotTitle")}</p>
          <p className="mt-1">{t("nav.sidebarPilotNote")}</p>
        </div>
      ) : null}
    </aside>
  );
}
