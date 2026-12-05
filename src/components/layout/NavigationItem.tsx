import { useTranslation } from "react-i18next";
import { NavLink } from "react-router";
import type { AppRouteConfig } from "@/config/routes";
import { cn } from "@/lib/cn";

export interface NavigationItemProps {
  route: AppRouteConfig;
  onSelect?: () => void;
  compact?: boolean;
}

export function NavigationItem({ route, onSelect, compact = false }: NavigationItemProps) {
  const { t } = useTranslation("common");
  const Icon = route.icon;
  const label = t(route.labelKey);

  if (route.status === "planned") {
    return (
      <div
        aria-disabled="true"
        className={cn(
          "flex items-center justify-between gap-2 rounded-[6px] border border-transparent text-muted select-none",
          compact ? "px-2.5 py-1.5 text-xs" : "min-h-10 px-2.5 py-2 text-[13px]",
        )}
      >
        <span className="flex min-w-0 items-center gap-2">
          <Icon className="h-4 w-4 shrink-0 opacity-75" aria-hidden="true" />
          <span className="leading-snug">{label}</span>
        </span>
        {route.plannedPhase ? (
          <span className="shrink-0 rounded-[4px] border border-border bg-subtle px-1.5 py-0.5 text-[10px] font-medium whitespace-nowrap text-muted">
            {t("nav.phaseBadge", { phase: route.plannedPhase })}
          </span>
        ) : null}
      </div>
    );
  }

  return (
    <NavLink
      to={route.path}
      end={route.path === "/"}
      onClick={onSelect}
      className={({ isActive }) =>
        cn(
          "flex items-center gap-2.5 rounded-[6px] font-medium transition-colors duration-150",
          compact ? "min-h-9 px-3 py-1.5 text-sm" : "min-h-10 px-3 py-2 text-sm",
          isActive ? "bg-primary text-primary-foreground" : "text-foreground hover:bg-subtle",
        )
      }
    >
      <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span>{label}</span>
    </NavLink>
  );
}
