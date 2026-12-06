import {
  INDIA_BOUNDARY_COASTAL_TOLERANCE_KM,
  INDIA_BOUNDARY_PARTS,
} from "@/features/map/config/indiaBoundaryData";

const KM_PER_DEGREE_LAT = 111.32;
const BBOX_DEGREE_MARGIN = 0.035;

function pointToSegmentDistanceKm(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cosLat: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  if (dx === 0 && dy === 0) {
    const dLngKm = (px - ax) * KM_PER_DEGREE_LAT * cosLat;
    const dLatKm = (py - ay) * KM_PER_DEGREE_LAT;
    return Math.hypot(dLngKm, dLatKm);
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  const projX = ax + t * dx;
  const projY = ay + t * dy;
  const dLngKm = (px - projX) * KM_PER_DEGREE_LAT * cosLat;
  const dLatKm = (py - projY) * KM_PER_DEGREE_LAT;
  return Math.hypot(dLngKm, dLatKm);
}

function isPointInsideRing(longitude: number, latitude: number, ring: readonly number[]): boolean {
  let inside = false;
  const pairCount = Math.floor(ring.length / 2);
  if (pairCount < 3) {
    return false;
  }
  for (let i = 0, j = pairCount - 1; i < pairCount; j = i, i += 1) {
    const xi = ring[i * 2]!;
    const yi = ring[i * 2 + 1]!;
    const xj = ring[j * 2]!;
    const yj = ring[j * 2 + 1]!;
    const intersects =
      yi > latitude !== yj > latitude &&
      longitude < ((xj - xi) * (latitude - yi)) / (yj - yi || 1e-15) + xi;
    if (intersects) {
      inside = !inside;
    }
  }
  return inside;
}

/**
 * Checks whether coordinates lie inside the Survey of India / DataMeet MultiPolygon boundary
 * (including a small coastal/island tolerance buffer) for immediate offline & UI feedback.
 * Authoritative boundary enforcement runs server-side in PostGIS (`is_point_in_india_coverage`).
 */
export function isPointWithinIndiaCoverage(longitude: number, latitude: number): boolean {
  if (
    !Number.isFinite(longitude) ||
    !Number.isFinite(latitude) ||
    latitude < -90 ||
    latitude > 90 ||
    longitude < -180 ||
    longitude > 180
  ) {
    return false;
  }

  const cosLat = Math.max(Math.cos((latitude * Math.PI) / 180), 0.2);

  for (const [bbox, ring] of INDIA_BOUNDARY_PARTS) {
    if (longitude < bbox[0] || longitude > bbox[2] || latitude < bbox[1] || latitude > bbox[3]) {
      continue;
    }
    if (isPointInsideRing(longitude, latitude, ring)) {
      return true;
    }
  }

  for (const [bbox, ring] of INDIA_BOUNDARY_PARTS) {
    if (
      longitude < bbox[0] - BBOX_DEGREE_MARGIN ||
      longitude > bbox[2] + BBOX_DEGREE_MARGIN ||
      latitude < bbox[1] - BBOX_DEGREE_MARGIN ||
      latitude > bbox[3] + BBOX_DEGREE_MARGIN
    ) {
      continue;
    }
    const pairCount = Math.floor(ring.length / 2);
    for (let i = 0; i < pairCount - 1; i += 1) {
      const km = pointToSegmentDistanceKm(
        longitude,
        latitude,
        ring[i * 2]!,
        ring[i * 2 + 1]!,
        ring[(i + 1) * 2]!,
        ring[(i + 1) * 2 + 1]!,
        cosLat,
      );
      if (km <= INDIA_BOUNDARY_COASTAL_TOLERANCE_KM) {
        return true;
      }
    }
  }

  return false;
}
