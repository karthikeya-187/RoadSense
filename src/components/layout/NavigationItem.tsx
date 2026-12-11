import { useTranslation } from "react-i18next";
import { NavLink } from "react-router";
import type { AppRouteConfig } from "@/config/routes";
import { cn } from "@/lib/cn";

export interface NavigationItemProps {
  route: AppRouteConfig;
  onSelect?: () => void;
  compact?: boolean;
  collapsed?: boolean;
}

export function NavigationItem({
  route,
  onSelect,
  compact = false,
  collapsed = false,
}: NavigationItemProps) {
  const { t } = useTranslation("common");
  const Icon = route.icon;
  const label = t(route.labelKey);

  if (route.status === "planned") {
    return (
      <div
        aria-disabled="true"
        title={collapsed ? label : undefined}
        className={cn(
          "flex items-center justify-between gap-2 rounded-[6px] border border-transparent text-muted select-none",
          compact ? "px-2.5 py-1.5 text-xs" : "min-h-10 px-2.5 py-2 text-[13px]",
          collapsed && "justify-center px-0",
        )}
      >
        <span className={cn("flex min-w-0 items-center gap-2", collapsed && "justify-center")}>
          <Icon className="h-4 w-4 shrink-0 opacity-75" aria-hidden="true" />
          <span className={collapsed ? "sr-only" : "leading-snug"}>{label}</span>
        </span>
        {!collapsed && route.plannedPhase ? (
          <span className="shrink-0 rounded-[4px] border border-border bg-subtle px-1.5 py-0.5 text-[10px] font-medium whitespace-nowrap text-muted">
            {t("nav.phaseBadge", { phase: route.plannedPhase })}
          </span>
        ) : null}
      </div>
    );
  }

  return (
    <div className="group/nav relative">
      <NavLink
        to={route.path}
        end={route.path === "/"}
        onClick={onSelect}
        title={collapsed ? label : undefined}
        className={({ isActive }) =>
          cn(
            "relative flex items-center rounded-[6px] font-medium transition-colors duration-150",
            compact
              ? "min-h-9 gap-2 border px-3 py-1.5 text-sm"
              : "min-h-10 gap-2.5 px-3 py-2 text-sm",
            collapsed && "justify-center px-0",
            compact
              ? isActive
                ? "border-border-strong bg-subtle text-foreground"
                : "border-transparent text-muted hover:bg-subtle/60 hover:text-foreground"
              : isActive
                ? "bg-subtle font-semibold text-foreground"
                : "text-muted hover:bg-subtle/60 hover:text-foreground",
          )
        }
      >
        {({ isActive }) => (
          <>
            {!compact && isActive ? (
              <span
                aria-hidden="true"
                className={cn(
                  "absolute top-2 bottom-2 left-0 w-0.5 rounded-[1px] bg-primary",
                  collapsed && "left-1",
                )}
              />
            ) : null}
            <Icon
              className={cn(
                "shrink-0 transition-colors duration-150",
                compact ? "h-3.5 w-3.5" : "h-4 w-4",
                isActive ? "text-accent" : "text-muted group-hover/nav:text-foreground",
              )}
              aria-hidden="true"
            />
            <span className={collapsed ? "sr-only" : "truncate"}>{label}</span>
          </>
        )}
      </NavLink>

      {collapsed ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 left-[calc(100%+10px)] z-40 hidden -translate-y-1/2 rounded-[6px] border border-border-strong bg-card px-2.5 py-1.5 text-xs font-medium whitespace-nowrap text-foreground opacity-0 transition-opacity duration-150 group-focus-within/nav:opacity-100 group-hover/nav:opacity-100 lg:block"
        >
          {label}
        </span>
      ) : null}
    </div>
  );
}
