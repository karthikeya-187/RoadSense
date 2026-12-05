import { useTranslation } from "react-i18next";
import { NavigationItem } from "@/components/layout/NavigationItem";
import {
  AUTH_GUEST_NAV_ROUTES,
  AUTH_USER_NAV_ROUTES,
  PRIMARY_NAV_ROUTES,
  UPCOMING_NAV_ROUTES,
} from "@/config/routes";
import { useOptionalAuth } from "@/features/auth/hooks/useAuth";

export function Sidebar() {
  const { t } = useTranslation("common");
  const auth = useOptionalAuth();
  const accountNavRoutes =
    auth?.status === "authenticated" ? AUTH_USER_NAV_ROUTES : AUTH_GUEST_NAV_ROUTES;

  return (
    <aside
      aria-label={t("nav.sidebarAriaLabel")}
      className="hidden border-r border-border bg-card lg:flex lg:w-[248px] lg:shrink-0 lg:flex-col"
    >
      <div className="flex flex-1 flex-col gap-6 p-4">
        <nav aria-label={t("nav.primaryAriaLabel")} className="flex flex-col gap-6">
          <div className="flex flex-col gap-1.5">
            <p className="px-3 text-xs font-semibold tracking-wide text-muted uppercase">
              {t("nav.sections.available")}
            </p>
            <ul className="flex flex-col gap-1">
              {PRIMARY_NAV_ROUTES.map((route) => (
                <li key={route.id}>
                  <NavigationItem route={route} />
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

        <nav
          aria-label={t("nav.accountAriaLabel")}
          className="flex flex-col gap-1.5 border-t border-border pt-4"
        >
          <p className="px-3 text-xs font-semibold tracking-wide text-muted uppercase">
            {t("nav.sections.account")}
          </p>
          <ul className="flex flex-col gap-1">
            {accountNavRoutes.map((route) => (
              <li key={route.id}>
                <NavigationItem route={route} />
              </li>
            ))}
          </ul>
        </nav>
      </div>

      <div className="border-t border-border p-4 text-xs leading-relaxed text-muted">
        <p className="font-medium text-foreground">{t("nav.sidebarPilotTitle")}</p>
        <p className="mt-1">{t("nav.sidebarPilotNote")}</p>
      </div>
    </aside>
  );
}
