import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { Button } from "@/components/ui/Button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/Card";
import { StatusIndicator } from "@/components/ui/StatusIndicator";
import { ROUTE_PATHS, type AppRouteConfig } from "@/config/routes";

export interface FeatureUnavailableProps {
  route: AppRouteConfig;
}

export function FeatureUnavailable({ route }: FeatureUnavailableProps) {
  const { t } = useTranslation("common");
  const Icon = route.icon;

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-[6px] border border-border bg-subtle text-accent">
              <Icon className="h-4 w-4" aria-hidden="true" />
            </span>
            <CardTitle>{t(route.labelKey)}</CardTitle>
          </div>
          {route.plannedPhase ? (
            <StatusIndicator
              variant="pending_verification"
              label={t("unavailable.plannedPhaseBadge", { phase: route.plannedPhase })}
            />
          ) : null}
        </div>
        <CardDescription>{t(route.descriptionKey)}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <p className="text-sm leading-relaxed text-muted">{t("unavailable.explanation")}</p>
        {route.accessLevel === "authenticated" ? (
          <p className="text-xs leading-relaxed text-muted">{t("unavailable.authNote")}</p>
        ) : null}
        <div className="flex flex-wrap items-center gap-3 pt-1">
          <Button asChild variant="primary" size="sm">
            <Link to={ROUTE_PATHS.home}>{t("unavailable.returnHome")}</Link>
          </Button>
          <Button asChild variant="outline" size="sm">
            <Link to={ROUTE_PATHS.guide}>{t("unavailable.readGuide")}</Link>
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
