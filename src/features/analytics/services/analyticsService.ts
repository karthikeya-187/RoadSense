import type {
  AnalyticsCategoryBreakdownRow,
  AnalyticsDashboardData,
  AnalyticsFilters,
  AnalyticsHotspotCell,
  AnalyticsOverviewMetrics,
  AnalyticsTrendGranularity,
  AnalyticsTrendPoint,
  RecurringHazardInsightRow,
} from "@/features/analytics/types";
import { getLazySupabaseClient } from "@/features/auth/services/authService";
import { fetchHazardCategories, type MapQueryErrorType } from "@/features/map/services/mapService";
import type { PublicHazardLifecycleStatus } from "@/features/map/types";

export const RECURRING_PAGE_SIZE = 20;
const HOTSPOTS_LIMIT = 30;
const MAX_DATE_RANGE_DAYS = 3650;

function toNonNegativeInt(value: number | string | null | undefined): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.max(0, Math.trunc(value));
  }
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return Math.max(0, Math.trunc(parsed));
    }
  }
  return 0;
}

function toNullableFiniteNumber(value: number | string | null | undefined): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return null;
}

function normalizeLifecycleStatus(value: string): PublicHazardLifecycleStatus {
  if (value === "rejected") {
    return "reported";
  }
  return value as PublicHazardLifecycleStatus;
}

function formatIstIsoDate(date: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function subtractDaysFromIstDate(baseDate: Date, days: number): string {
  const shifted = new Date(baseDate.getTime() - days * 24 * 60 * 60 * 1000);
  return formatIstIsoDate(shifted);
}

export function resolveDateWindowParams(
  filters: AnalyticsFilters,
  now: Date = new Date(),
): {
  valid: boolean;
  validationReason: "inverted_range" | "span_exceeded" | null;
  dateFrom?: string;
  dateTo?: string;
  categoryId?: string;
} {
  let resolvedFrom: string | undefined;
  let resolvedTo: string | undefined;

  if (filters.preset === "7d") {
    resolvedFrom = subtractDaysFromIstDate(now, 6);
    resolvedTo = formatIstIsoDate(now);
  } else if (filters.preset === "30d") {
    resolvedFrom = subtractDaysFromIstDate(now, 29);
    resolvedTo = formatIstIsoDate(now);
  } else if (filters.preset === "90d") {
    resolvedFrom = subtractDaysFromIstDate(now, 89);
    resolvedTo = formatIstIsoDate(now);
  } else if (filters.preset === "365d") {
    resolvedFrom = subtractDaysFromIstDate(now, 364);
    resolvedTo = formatIstIsoDate(now);
  } else if (filters.preset === "custom") {
    const cleanFrom = filters.dateFrom.trim();
    const cleanTo = filters.dateTo.trim();
    if (cleanFrom.length > 0) {
      resolvedFrom = cleanFrom;
    }
    if (cleanTo.length > 0) {
      resolvedTo = cleanTo;
    }
  }

  if (resolvedFrom && resolvedTo) {
    if (resolvedFrom > resolvedTo) {
      return {
        valid: false,
        validationReason: "inverted_range",
      };
    }
    const startMs = Date.parse(`${resolvedFrom}T00:00:00Z`);
    const endMs = Date.parse(`${resolvedTo}T00:00:00Z`);
    if (Number.isFinite(startMs) && Number.isFinite(endMs)) {
      const spanDays = Math.round((endMs - startMs) / (24 * 60 * 60 * 1000));
      if (spanDays > MAX_DATE_RANGE_DAYS) {
        return {
          valid: false,
          validationReason: "span_exceeded",
        };
      }
    }
  }

  return {
    valid: true,
    validationReason: null,
    ...(resolvedFrom ? { dateFrom: resolvedFrom } : {}),
    ...(resolvedTo ? { dateTo: resolvedTo } : {}),
    ...(filters.categoryId.trim().length > 0 ? { categoryId: filters.categoryId.trim() } : {}),
  };
}

function classifyError(message: string): MapQueryErrorType {
  const lower = message.toLowerCase();
  if (
    lower.includes("failed to fetch") ||
    lower.includes("networkerror") ||
    lower.includes("network request failed") ||
    lower.includes("timeout")
  ) {
    return "network";
  }
  return "database";
}

function normalizeGranularity(value: string): AnalyticsTrendGranularity {
  if (value === "week" || value === "month") {
    return value;
  }
  return "day";
}

function emptyOverview(): AnalyticsOverviewMetrics {
  return {
    totalPublishedHazards: 0,
    communityConfirmedHazards: 0,
    activeOpenHazards: 0,
    disputedHazards: 0,
    activeAndDisputedHazards: 0,
    repairReportedHazards: 0,
    repairClaimsAwaitingVerification: 0,
    communityResolvedHazards: 0,
    staleHazards: 0,
    recurringHazards: 0,
    medianHoursToCommunityResolution: null,
    resolvedSampleCount: 0,
    submittedPublishedReports: 0,
  };
}

export async function fetchAnalyticsDashboard(
  filters: AnalyticsFilters,
  recurringOffset = 0,
): Promise<{
  ok: boolean;
  data: AnalyticsDashboardData | null;
  errorType: MapQueryErrorType | null;
}> {
  const resolved = resolveDateWindowParams(filters);
  if (!resolved.valid) {
    return { ok: false, data: null, errorType: "database" };
  }

  const client = await getLazySupabaseClient();
  if (!client) {
    return { ok: false, data: null, errorType: "config" };
  }

  const sharedRpcArgs = {
    ...(resolved.dateFrom ? { p_date_from: resolved.dateFrom } : {}),
    ...(resolved.dateTo ? { p_date_to: resolved.dateTo } : {}),
    ...(resolved.categoryId ? { p_category_id: resolved.categoryId } : {}),
  };

  try {
    const [catRes, overviewRes, breakdownRes, trendsRes, hotspotsRes, recurringRes] =
      await Promise.all([
        fetchHazardCategories(),
        client.rpc("get_public_analytics_overview", sharedRpcArgs),
        client.rpc("get_public_analytics_category_breakdown", sharedRpcArgs),
        client.rpc("get_public_analytics_trends", sharedRpcArgs),
        client.rpc("get_public_analytics_hotspots", {
          ...sharedRpcArgs,
          p_limit: HOTSPOTS_LIMIT,
        }),
        client.rpc("get_public_recurring_hazards", {
          ...sharedRpcArgs,
          p_limit: RECURRING_PAGE_SIZE,
          p_offset: Math.max(0, Math.trunc(recurringOffset)),
        }),
      ]);

    const firstRpcError =
      overviewRes.error ??
      breakdownRes.error ??
      trendsRes.error ??
      hotspotsRes.error ??
      recurringRes.error;

    if (firstRpcError) {
      return {
        ok: false,
        data: null,
        errorType: classifyError(firstRpcError.message),
      };
    }

    if (!catRes.ok && catRes.errorType) {
      return {
        ok: false,
        data: null,
        errorType: catRes.errorType,
      };
    }

    const rawOverview = overviewRes.data?.[0];
    const overview: AnalyticsOverviewMetrics = rawOverview
      ? {
          totalPublishedHazards: toNonNegativeInt(rawOverview.total_published_hazards),
          communityConfirmedHazards: toNonNegativeInt(rawOverview.community_confirmed_hazards),
          activeOpenHazards: toNonNegativeInt(rawOverview.active_open_hazards),
          disputedHazards: toNonNegativeInt(rawOverview.disputed_hazards),
          activeAndDisputedHazards: toNonNegativeInt(rawOverview.active_and_disputed_hazards),
          repairReportedHazards: toNonNegativeInt(rawOverview.repair_reported_hazards),
          repairClaimsAwaitingVerification: toNonNegativeInt(
            rawOverview.repair_claims_awaiting_verification,
          ),
          communityResolvedHazards: toNonNegativeInt(rawOverview.community_resolved_hazards),
          staleHazards: toNonNegativeInt(rawOverview.stale_hazards),
          recurringHazards: toNonNegativeInt(rawOverview.recurring_hazards),
          medianHoursToCommunityResolution: toNullableFiniteNumber(
            rawOverview.median_hours_to_community_resolution,
          ),
          resolvedSampleCount: toNonNegativeInt(rawOverview.resolved_sample_count),
          submittedPublishedReports: toNonNegativeInt(rawOverview.submitted_published_reports),
        }
      : emptyOverview();

    const categoryBreakdown: AnalyticsCategoryBreakdownRow[] = (breakdownRes.data ?? []).map(
      (row) => ({
        categoryId: row.category_id,
        categoryCode: row.category_code,
        categoryTranslationKey: row.category_translation_key,
        categoryNameEn: row.category_name_en,
        categoryNameTe: row.category_name_te,
        displayOrder: toNonNegativeInt(row.display_order),
        totalHazards: toNonNegativeInt(row.total_hazards),
        activeHazards: toNonNegativeInt(row.active_hazards),
        disputedHazards: toNonNegativeInt(row.disputed_hazards),
        repairReportedHazards: toNonNegativeInt(row.repair_reported_hazards),
        resolvedHazards: toNonNegativeInt(row.resolved_hazards),
        staleHazards: toNonNegativeInt(row.stale_hazards),
        recurringHazards: toNonNegativeInt(row.recurring_hazards),
        totalReopenEpisodes: toNonNegativeInt(row.total_reopen_episodes),
      }),
    );

    const trends: AnalyticsTrendPoint[] = (trendsRes.data ?? []).map((row) => ({
      bucketDate: row.bucket_date,
      bucketGranularity: normalizeGranularity(row.bucket_granularity),
      publishedHazardsCount: toNonNegativeInt(row.published_hazards_count),
      publishedReportsCount: toNonNegativeInt(row.published_reports_count),
      repairClaimsSubmittedCount: toNonNegativeInt(row.repair_claims_submitted_count),
      communityResolvedCount: toNonNegativeInt(row.community_resolved_count),
    }));

    const hotspots: AnalyticsHotspotCell[] = (hotspotsRes.data ?? []).map((row) => ({
      cellKey: row.cell_key,
      centerLatitude: row.center_latitude,
      centerLongitude: row.center_longitude,
      hazardCount: toNonNegativeInt(row.hazard_count),
      activeCount: toNonNegativeInt(row.active_count),
      disputedCount: toNonNegativeInt(row.disputed_count),
      repairPendingCount: toNonNegativeInt(row.repair_pending_count),
      resolvedCount: toNonNegativeInt(row.resolved_count),
      staleCount: toNonNegativeInt(row.stale_count),
      recurringCount: toNonNegativeInt(row.recurring_count),
      topCategoryCode: row.top_category_code,
      topCategoryNameEn: row.top_category_name_en,
      topCategoryNameTe: row.top_category_name_te,
      representativeHazardId: row.representative_hazard_id,
      latestObservedAt: row.latest_observed_at,
    }));

    const recurringHazards: RecurringHazardInsightRow[] = (recurringRes.data ?? []).map((row) => ({
      hazardId: row.hazard_id,
      categoryId: row.category_id,
      categoryCode: row.category_code,
      categoryNameEn: row.category_name_en,
      categoryNameTe: row.category_name_te,
      latitude: row.latitude,
      longitude: row.longitude,
      locationAccuracyMeters: toNullableFiniteNumber(row.location_accuracy_meters),
      reopenCount: toNonNegativeInt(row.reopen_count),
      currentLifecycleEpisode: Math.max(1, toNonNegativeInt(row.current_lifecycle_episode)),
      previousResolutionDates: Array.isArray(row.previous_resolution_dates)
        ? row.previous_resolution_dates
        : [],
      latestReopenedAt: row.latest_reopened_at ?? null,
      lifecycleStatus: normalizeLifecycleStatus(row.lifecycle_status),
      lastObservedAt: row.last_observed_at,
      totalCount: toNonNegativeInt(row.total_count),
    }));

    return {
      ok: true,
      data: {
        categories: catRes.categories,
        overview,
        categoryBreakdown,
        trends,
        hotspots,
        recurringHazards,
        totalRecurringCount: recurringHazards[0]?.totalCount ?? 0,
      },
      errorType: null,
    };
  } catch (error) {
    return {
      ok: false,
      data: null,
      errorType:
        error instanceof Error && isNetworkLikeError(error.message) ? "network" : "database",
    };
  }
}

function isNetworkLikeError(message: string): boolean {
  const lower = message.toLowerCase();
  return lower.includes("fetch") || lower.includes("network") || lower.includes("load failed");
}
