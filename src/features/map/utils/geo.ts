import type { Feature, FeatureCollection, Point, Polygon } from "geojson";
import { MAX_BBOX_SPAN_DEGREES } from "@/features/map/config/mapConfig";
import type {
  BrowserLocationReading,
  MapBoundingBox,
  PublishedHazardMapRecord,
} from "@/features/map/types";

export interface HazardGeoJsonProperties {
  id: string;
  categoryCode: string;
  categoryTranslationKey: string;
  lifecycleStatus: string;
  estimatedSeverity: number | null;
  reportCount: number;
}

const EARTH_RADIUS_METERS = 6_371_000;

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

export function haversineDistanceMeters(
  lngA: number,
  latA: number,
  lngB: number,
  latB: number,
): number {
  const dLat = toRadians(latB - latA);
  const dLng = toRadians(lngB - lngA);
  const sinHalfLat = Math.sin(dLat / 2);
  const sinHalfLng = Math.sin(dLng / 2);
  const a =
    sinHalfLat * sinHalfLat +
    Math.cos(toRadians(latA)) * Math.cos(toRadians(latB)) * sinHalfLng * sinHalfLng;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(a)));
}

/**
 * Clamps map viewport bounding boxes inside valid WGS 84 limits and the PostGIS
 * RPC maximum span guard so ultra-wide zoom views remain queryable safely.
 */
export function clampBoundsToSafeSpan(bounds: MapBoundingBox): MapBoundingBox {
  const centerLng = (bounds.minLng + bounds.maxLng) / 2;
  const centerLat = (bounds.minLat + bounds.maxLat) / 2;
  const halfSpanLng = Math.min(
    Math.max((bounds.maxLng - bounds.minLng) / 2, 0.0005),
    MAX_BBOX_SPAN_DEGREES / 2,
  );
  const halfSpanLat = Math.min(
    Math.max((bounds.maxLat - bounds.minLat) / 2, 0.0005),
    MAX_BBOX_SPAN_DEGREES / 2,
  );

  const minLng = Math.max(-180, centerLng - halfSpanLng);
  const maxLng = Math.min(180, centerLng + halfSpanLng);
  const minLat = Math.max(-85, centerLat - halfSpanLat);
  const maxLat = Math.min(85, centerLat + halfSpanLat);

  return { minLng, minLat, maxLng, maxLat };
}

export function buildHazardsFeatureCollection(
  hazards: readonly PublishedHazardMapRecord[],
): FeatureCollection<Point, HazardGeoJsonProperties> {
  return {
    type: "FeatureCollection",
    features: hazards.map((hazard) => ({
      type: "Feature",
      id: hazard.id,
      geometry: {
        type: "Point",
        coordinates: [hazard.longitude, hazard.latitude],
      },
      properties: {
        id: hazard.id,
        categoryCode: hazard.categoryCode,
        categoryTranslationKey: hazard.categoryTranslationKey,
        lifecycleStatus: hazard.lifecycleStatus,
        estimatedSeverity: hazard.estimatedSeverity,
        reportCount: hazard.reportCount,
      },
    })),
  };
}

export function isWithinCoverageRadius(
  longitude: number,
  latitude: number,
  centerLongitude: number,
  centerLatitude: number,
  radiusMeters: number,
): boolean {
  return (
    haversineDistanceMeters(longitude, latitude, centerLongitude, centerLatitude) <= radiusMeters
  );
}

export function buildPointFeatureCollection(
  longitude: number,
  latitude: number,
): FeatureCollection<Point> {
  return {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        geometry: {
          type: "Point",
          coordinates: [longitude, latitude],
        },
        properties: {},
      },
    ],
  };
}

export function buildGeographicCircleFeatureCollection(
  longitude: number,
  latitude: number,
  radiusMeters: number,
  steps = 64,
): FeatureCollection<Polygon> {
  if (!Number.isFinite(radiusMeters) || radiusMeters <= 0) {
    return { type: "FeatureCollection", features: [] };
  }

  const radiusKm = Math.min(radiusMeters, 100_000) / 1000;
  const latDistance = radiusKm / 110.574;
  const cosLat = Math.max(Math.cos(toRadians(latitude)), 0.01);
  const lngDistance = radiusKm / (111.32 * cosLat);

  const ring: Array<[number, number]> = [];
  for (let i = 0; i <= steps; i += 1) {
    const theta = (i / steps) * (2 * Math.PI);
    ring.push([
      longitude + lngDistance * Math.cos(theta),
      latitude + latDistance * Math.sin(theta),
    ]);
  }

  const feature: Feature<Polygon> = {
    type: "Feature",
    geometry: {
      type: "Polygon",
      coordinates: [ring],
    },
    properties: {},
  };

  return {
    type: "FeatureCollection",
    features: [feature],
  };
}

export function buildUserPointFeatureCollection(
  reading: BrowserLocationReading | null,
): FeatureCollection<Point> {
  if (!reading) {
    return { type: "FeatureCollection", features: [] };
  }
  return buildPointFeatureCollection(reading.longitude, reading.latitude);
}

export function buildAccuracyCircleFeatureCollection(
  reading: BrowserLocationReading | null,
  steps = 48,
): FeatureCollection<Polygon> {
  if (!reading || reading.accuracyMeters === null || reading.accuracyMeters <= 0) {
    return { type: "FeatureCollection", features: [] };
  }
  return buildGeographicCircleFeatureCollection(
    reading.longitude,
    reading.latitude,
    Math.min(reading.accuracyMeters, 25_000),
    steps,
  );
}

export function isWebGLAvailable(): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return false;
  }
  if (!window.WebGL2RenderingContext && !window.WebGLRenderingContext) {
    return false;
  }
  try {
    const canvas = document.createElement("canvas");
    return Boolean(
      canvas.getContext("webgl2") ||
      canvas.getContext("webgl") ||
      canvas.getContext("experimental-webgl"),
    );
  } catch {
    return false;
  }
}

export function formatCoordinates(latitude: number, longitude: number): string {
  return `${latitude.toFixed(5)}, ${longitude.toFixed(5)}`;
}
