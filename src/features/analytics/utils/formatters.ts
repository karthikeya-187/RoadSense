import { FALLBACK_CATEGORY_TRANSLATION_KEYS } from "@/features/map/config/mapConfig";
import type { TFunction } from "i18next";

export function formatAnalyticsTimestamp(iso: string | null | undefined, language: string): string {
  if (!iso) {
    return "--";
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return new Intl.DateTimeFormat(language === "te" ? "te-IN" : "en-IN", {
    timeZone: "Asia/Kolkata",
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

export function formatAnalyticsBucketDate(
  dateStr: string,
  granularity: "day" | "week" | "month",
  language: string,
): string {
  const parsed = new Date(`${dateStr}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) {
    return dateStr;
  }
  const locale = language === "te" ? "te-IN" : "en-IN";
  if (granularity === "month") {
    return new Intl.DateTimeFormat(locale, {
      timeZone: "UTC",
      month: "short",
      year: "numeric",
    }).format(parsed);
  }
  return new Intl.DateTimeFormat(locale, {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
  }).format(parsed);
}

export function formatResolutionDuration(
  hours: number | null,
  language: string,
  t: TFunction<"common">,
): string {
  if (hours === null || !Number.isFinite(hours)) {
    return t("analytics.metrics.notEnoughData");
  }
  const numberLocale = language === "te" ? "te-IN" : "en-IN";
  if (hours < 24) {
    const formattedHours = new Intl.NumberFormat(numberLocale, {
      maximumFractionDigits: 1,
    }).format(hours);
    return t("analytics.metrics.durationHours", { hours: formattedHours });
  }
  const days = Math.floor(hours / 24);
  const remHours = Math.round(hours - days * 24);
  return t("analytics.metrics.durationDaysHours", {
    days: new Intl.NumberFormat(numberLocale).format(days),
    hours: new Intl.NumberFormat(numberLocale).format(remHours),
  });
}

export function resolveCategoryLabel(
  code: string,
  nameEn: string,
  nameTe: string,
  language: string,
  t: TFunction<"common">,
): string {
  if (language === "te" && nameTe.trim().length > 0) {
    return nameTe;
  }
  if (nameEn.trim().length > 0) {
    return nameEn;
  }
  const key = FALLBACK_CATEGORY_TRANSLATION_KEYS[code] ?? "map.details.unknownCategory";
  return t(key);
}
