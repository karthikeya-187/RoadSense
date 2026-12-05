import { RotateCcw } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/Button";
import { Card, CardContent } from "@/components/ui/Card";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { resolveDateWindowParams } from "@/features/analytics/services/analyticsService";
import type { AnalyticsDateRangePreset, AnalyticsFilters } from "@/features/analytics/types";
import type { HazardCategoryRow } from "@/features/map/types";

interface AnalyticsFiltersBarProps {
  filters: AnalyticsFilters;
  categories: readonly HazardCategoryRow[];
  isLoading: boolean;
  onChange: (next: AnalyticsFilters) => void;
  onReset: () => void;
}

export function AnalyticsFiltersBar({
  filters,
  categories,
  isLoading,
  onChange,
  onReset,
}: AnalyticsFiltersBarProps) {
  const { t, i18n } = useTranslation("common");
  const isTelugu = i18n.resolvedLanguage === "te";
  const validation = resolveDateWindowParams(filters);

  const presetOptions: { value: AnalyticsDateRangePreset; label: string }[] = [
    { value: "all", label: t("analytics.filters.presets.all") },
    { value: "7d", label: t("analytics.filters.presets.days7") },
    { value: "30d", label: t("analytics.filters.presets.days30") },
    { value: "90d", label: t("analytics.filters.presets.days90") },
    { value: "365d", label: t("analytics.filters.presets.days365") },
    { value: "custom", label: t("analytics.filters.presets.custom") },
  ];

  const categoryOptions = [
    { value: "", label: t("analytics.filters.allCategories") },
    ...categories.map((cat) => ({
      value: cat.id,
      label: isTelugu ? cat.name_te : cat.name_en,
    })),
  ];

  const isFiltered = filters.preset !== "all" || filters.categoryId !== "";

  return (
    <Card>
      <CardContent className="flex flex-col gap-3 p-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 lg:items-end">
          <Select
            label={t("analytics.filters.dateRangeLabel")}
            value={filters.preset}
            disabled={isLoading}
            options={presetOptions}
            onChange={(event) =>
              onChange({
                ...filters,
                preset: event.target.value as AnalyticsDateRangePreset,
              })
            }
          />

          <Select
            label={t("analytics.filters.categoryLabel")}
            value={filters.categoryId}
            disabled={isLoading}
            options={categoryOptions}
            onChange={(event) =>
              onChange({
                ...filters,
                categoryId: event.target.value,
              })
            }
          />

          {filters.preset === "custom" ? (
            <>
              <Input
                type="date"
                label={t("analytics.filters.dateFromLabel")}
                value={filters.dateFrom}
                disabled={isLoading}
                onChange={(event) =>
                  onChange({
                    ...filters,
                    dateFrom: event.target.value,
                  })
                }
              />
              <Input
                type="date"
                label={t("analytics.filters.dateToLabel")}
                value={filters.dateTo}
                disabled={isLoading}
                onChange={(event) =>
                  onChange({
                    ...filters,
                    dateTo: event.target.value,
                  })
                }
              />
            </>
          ) : null}
        </div>

        {!validation.valid && validation.validationReason ? (
          <p role="alert" className="text-xs font-medium text-hazard-text">
            {validation.validationReason === "inverted_range"
              ? t("analytics.filters.errors.invertedRange")
              : t("analytics.filters.errors.spanExceeded")}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2.5 text-xs text-muted">
          <span>{t("analytics.filters.cohortNote")}</span>
          {isFiltered ? (
            <Button type="button" variant="ghost" size="sm" onClick={onReset} disabled={isLoading}>
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t("analytics.filters.reset")}</span>
            </Button>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}
