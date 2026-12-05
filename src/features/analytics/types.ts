import type { HazardCategoryRow, PublicHazardLifecycleStatus } from "@/features/map/types";

export type AnalyticsDateRangePreset = "all" | "7d" | "30d" | "90d" | "365d" | "custom";

export interface AnalyticsFilters {
  preset: AnalyticsDateRangePreset;
  dateFrom: string;
  dateTo: string;
  categoryId: string;
}

export interface AnalyticsOverviewMetrics {
  totalPublishedHazards: number;
  communityConfirmedHazards: number;
  activeOpenHazards: number;
  disputedHazards: number;
  activeAndDisputedHazards: number;
  repairReportedHazards: number;
  repairClaimsAwaitingVerification: number;
  communityResolvedHazards: number;
  staleHazards: number;
  recurringHazards: number;
  medianHoursToCommunityResolution: number | null;
  resolvedSampleCount: number;
  submittedPublishedReports: number;
}

export interface AnalyticsCategoryBreakdownRow {
  categoryId: string;
  categoryCode: string;
  categoryTranslationKey: string;
  categoryNameEn: string;
  categoryNameTe: string;
  displayOrder: number;
  totalHazards: number;
  activeHazards: number;
  disputedHazards: number;
  repairReportedHazards: number;
  resolvedHazards: number;
  staleHazards: number;
  recurringHazards: number;
  totalReopenEpisodes: number;
}

export type AnalyticsTrendGranularity = "day" | "week" | "month";

export interface AnalyticsTrendPoint {
  bucketDate: string;
  bucketGranularity: AnalyticsTrendGranularity;
  publishedHazardsCount: number;
  publishedReportsCount: number;
  repairClaimsSubmittedCount: number;
  communityResolvedCount: number;
}

export interface AnalyticsHotspotCell {
  cellKey: string;
  centerLatitude: number;
  centerLongitude: number;
  hazardCount: number;
  activeCount: number;
  disputedCount: number;
  repairPendingCount: number;
  resolvedCount: number;
  staleCount: number;
  recurringCount: number;
  topCategoryCode: string;
  topCategoryNameEn: string;
  topCategoryNameTe: string;
  representativeHazardId: string;
  latestObservedAt: string;
}

export interface RecurringHazardInsightRow {
  hazardId: string;
  categoryId: string;
  categoryCode: string;
  categoryNameEn: string;
  categoryNameTe: string;
  latitude: number;
  longitude: number;
  locationAccuracyMeters: number | null;
  reopenCount: number;
  currentLifecycleEpisode: number;
  previousResolutionDates: string[];
  latestReopenedAt: string | null;
  lifecycleStatus: PublicHazardLifecycleStatus;
  lastObservedAt: string;
  totalCount: number;
}

export interface AnalyticsDashboardData {
  categories: HazardCategoryRow[];
  overview: AnalyticsOverviewMetrics;
  categoryBreakdown: AnalyticsCategoryBreakdownRow[];
  trends: AnalyticsTrendPoint[];
  hotspots: AnalyticsHotspotCell[];
  recurringHazards: RecurringHazardInsightRow[];
  totalRecurringCount: number;
}
