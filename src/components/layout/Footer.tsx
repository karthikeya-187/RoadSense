import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { PRIMARY_NAV_ROUTES, ROUTE_PATHS } from "@/config/routes";

export function Footer() {
  const { t } = useTranslation("common");

  return (
    <footer className="border-t border-border bg-page">
      <div className="mx-auto flex w-full max-w-screen-2xl flex-col gap-4 px-4 py-6 text-xs text-muted sm:px-6 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-col gap-1">
          <p className="font-medium text-foreground">{t("footer.summary")}</p>
          <p>{t("footer.statusNote")}</p>
        </div>

        <nav aria-label={t("nav.footerAriaLabel")} className="flex flex-col gap-2 lg:items-end">
          <ul className="flex flex-wrap items-center gap-x-4 gap-y-2">
            {PRIMARY_NAV_ROUTES.map((route) => (
              <li key={route.id}>
                <Link
                  to={route.path}
                  className="rounded-[4px] font-medium text-muted transition-colors hover:text-foreground"
                >
                  {t(route.labelKey)}
                </Link>
              </li>
            ))}
          </ul>
          <ul className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
            <li>
              <Link
                to={ROUTE_PATHS.privacy}
                className="rounded-[4px] font-medium text-muted transition-colors hover:text-foreground"
              >
                {t("routes.privacy.label")}
              </Link>
            </li>
            <li>
              <Link
                to={ROUTE_PATHS.terms}
                className="rounded-[4px] font-medium text-muted transition-colors hover:text-foreground"
              >
                {t("routes.terms.label")}
              </Link>
            </li>
            <li>
              <Link
                to={ROUTE_PATHS.communityGuidelines}
                className="rounded-[4px] font-medium text-muted transition-colors hover:text-foreground"
              >
                {t("routes.communityGuidelines.label")}
              </Link>
            </li>
          </ul>
        </nav>
      </div>
    </footer>
  );
}
