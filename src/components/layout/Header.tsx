import { MapPin } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { RoadSenseMark } from "@/assets/RoadSenseMark";
import { MobileNavigation } from "@/components/layout/MobileNavigation";
import { NavigationItem } from "@/components/layout/NavigationItem";
import {
  AUTH_GUEST_NAV_ROUTES,
  AUTH_USER_NAV_ROUTES,
  PRIMARY_NAV_ROUTES,
  ROUTE_PATHS,
} from "@/config/routes";
import { useOptionalAuth } from "@/features/auth/hooks/useAuth";
import { LanguageSwitcher } from "@/features/language/LanguageSwitcher";
import { ThemeSwitcher } from "@/features/theme/ThemeSwitcher";

export function Header() {
  const { t } = useTranslation("common");
  const auth = useOptionalAuth();
  const accountNavRoutes =
    auth?.status === "authenticated" ? AUTH_USER_NAV_ROUTES : AUTH_GUEST_NAV_ROUTES;

  return (
    <header className="sticky top-0 z-30 border-b border-border bg-card">
      <div className="mx-auto flex min-h-14 w-full max-w-screen-2xl items-center justify-between gap-2 px-3 py-2 sm:gap-3 sm:px-6">
        <div className="flex min-w-0 items-center gap-2 sm:gap-3">
          <MobileNavigation />
          <Link
            to={ROUTE_PATHS.home}
            className="inline-flex min-h-10 shrink-0 items-center gap-2 rounded-[6px] text-foreground transition-opacity hover:opacity-90"
          >
            <RoadSenseMark className="h-7 w-7 shrink-0 sm:h-8 sm:w-8" />
            <span className="text-base font-semibold tracking-tight sm:text-lg">
              {t("app.brand")}
            </span>
          </Link>
          <span className="hidden items-center gap-1.5 border-l border-border pl-3 text-xs font-medium text-muted sm:inline-flex">
            <MapPin className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
            <span>{t("app.pilotBadge")}</span>
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2 sm:gap-3">
          <nav aria-label={t("nav.headerAccountAriaLabel")} className="hidden md:block">
            <ul className="flex items-center gap-1.5">
              {accountNavRoutes.map((route) => (
                <li key={route.id}>
                  <NavigationItem route={route} compact />
                </li>
              ))}
            </ul>
          </nav>
          <ThemeSwitcher />
          <LanguageSwitcher />
        </div>
      </div>

      <nav
        aria-label={t("nav.tabletAriaLabel")}
        className="hidden border-t border-border bg-subtle/40 md:block lg:hidden"
      >
        <ul className="mx-auto flex w-full max-w-screen-2xl flex-wrap items-center gap-1.5 px-4 py-2 sm:px-6">
          {PRIMARY_NAV_ROUTES.map((route) => (
            <li key={route.id}>
              <NavigationItem route={route} compact />
            </li>
          ))}
        </ul>
      </nav>
    </header>
  );
}
