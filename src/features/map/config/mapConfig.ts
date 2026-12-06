import type { MapThemeMode, PublicHazardLifecycleStatus } from "@/features/map/types";

/**
 * India-wide initial camera center [longitude, latitude] used cleanly when geolocation
 * permission has not been granted.
 */
export const INDIA_CAMERA_CENTER: readonly [number, number] = [78.9629, 22.5937];
export const INDIA_DEFAULT_ZOOM = 3.5;
export const INDIA_MIN_ZOOM = 3.0;
export const INDIA_MAX_ZOOM = 19;

/**
 * Bounded national overview bounding box (30.5 deg x 31.3 deg <= MAX_BBOX_SPAN_DEGREES).
 * Must remain <= the PostGIS RPC bound guard (45.0 degrees in migration 20261206120001).
 */
export const MAX_BBOX_SPAN_DEGREES = 44.0;
export const INDIA_OVERVIEW_BOUNDS = {
  minLng: 67.5,
  minLat: 6.2,
  maxLng: 98.0,
  maxLat: 37.5,
} as const;
export const MAP_QUERY_LIMIT = 500;
export const MAP_FETCH_DEBOUNCE_MS = 350;

export const LOW_ACCURACY_THRESHOLD_METERS = 150;

export const OPENFREEMAP_STYLES: Record<MapThemeMode, string> = {
  light: "https://tiles.openfreemap.org/styles/liberty",
  dark: "https://tiles.openfreemap.org/styles/fiord",
};

export const PUBLIC_HAZARD_STATUSES: readonly PublicHazardLifecycleStatus[] = [
  "reported",
  "verified_active",
  "repair_reported",
  "awaiting_verification",
  "repair_verified",
  "stale",
  "reopened",
];

export type StatusVisualGroup = "active" | "pending_repair" | "verified_repair" | "stale";

export interface HazardStatusVisualSpec {
  group: StatusVisualGroup;
  translationKey: string;
  markerColorLight: string;
  markerColorDark: string;
  strokeColorLight: string;
  strokeColorDark: string;
  badgeVariant: "hazard" | "pending_verification" | "verified_repair" | "neutral" | "info";
}

export const HAZARD_STATUS_VISUALS: Record<PublicHazardLifecycleStatus, HazardStatusVisualSpec> = {
  reported: {
    group: "active",
    translationKey: "map.statuses.reported",
    markerColorLight: "#D97706",
    markerColorDark: "#FBBF24",
    strokeColorLight: "#FFFFFF",
    strokeColorDark: "#0B1220",
    badgeVariant: "pending_verification",
  },
  verified_active: {
    group: "active",
    translationKey: "map.statuses.verified_active",
    markerColorLight: "#DC2626",
    markerColorDark: "#F87171",
    strokeColorLight: "#FFFFFF",
    strokeColorDark: "#0B1220",
    badgeVariant: "hazard",
  },
  reopened: {
    group: "active",
    translationKey: "map.statuses.reopened",
    markerColorLight: "#B91C1C",
    markerColorDark: "#FCA5A5",
    strokeColorLight: "#FFFFFF",
    strokeColorDark: "#0B1220",
    badgeVariant: "hazard",
  },
  repair_reported: {
    group: "pending_repair",
    translationKey: "map.statuses.repair_reported",
    markerColorLight: "#2563EB",
    markerColorDark: "#60A5FA",
    strokeColorLight: "#FFFFFF",
    strokeColorDark: "#0B1220",
    badgeVariant: "info",
  },
  awaiting_verification: {
    group: "pending_repair",
    translationKey: "map.statuses.awaiting_verification",
    markerColorLight: "#D97706",
    markerColorDark: "#FBBF24",
    strokeColorLight: "#FFFFFF",
    strokeColorDark: "#0B1220",
    badgeVariant: "pending_verification",
  },
  repair_verified: {
    group: "verified_repair",
    translationKey: "map.statuses.repair_verified",
    markerColorLight: "#15803D",
    markerColorDark: "#4ADE80",
    strokeColorLight: "#FFFFFF",
    strokeColorDark: "#0B1220",
    badgeVariant: "verified_repair",
  },
  stale: {
    group: "stale",
    translationKey: "map.statuses.stale",
    markerColorLight: "#64748B",
    markerColorDark: "#94A3B8",
    strokeColorLight: "#E2E8F0",
    strokeColorDark: "#1E293B",
    badgeVariant: "neutral",
  },
};

export const FALLBACK_CATEGORY_TRANSLATION_KEYS: Record<string, string> = {
  pothole: "hazards.categories.pothole",
  road_crack: "hazards.categories.road_crack",
  damaged_divider: "hazards.categories.damaged_divider",
  damaged_road_sign: "hazards.categories.damaged_road_sign",
  suspected_missing_road_sign: "hazards.categories.suspected_missing_road_sign",
  other_infrastructure_hazard: "hazards.categories.other_infrastructure_hazard",
};
