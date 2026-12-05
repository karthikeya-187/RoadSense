import { useCallback, useState } from "react";
import {
  LOW_ACCURACY_THRESHOLD_METERS,
  NELLORE_CAMERA_CENTER,
  REFERENCE_CITY_RADIUS_METERS,
} from "@/features/map/config/mapConfig";
import type { BrowserLocationReading, GeolocationState } from "@/features/map/types";
import { haversineDistanceMeters } from "@/features/map/utils/geo";

function mapGeolocationErrorCode(
  code: number,
): "permission_denied" | "position_unavailable" | "timeout" | "unknown" {
  switch (code) {
    case 1:
      return "permission_denied";
    case 2:
      return "position_unavailable";
    case 3:
      return "timeout";
    default:
      return "unknown";
  }
}

/**
 * Strictly one-time, user-initiated browser Geolocation hook.
 * Never polls continuously, persists coordinates, or transmits location to Supabase.
 */
export function useBrowserGeolocation(onLocated?: (reading: BrowserLocationReading) => void) {
  const [locationState, setLocationState] = useState<GeolocationState>({ status: "idle" });

  const requestLocation = useCallback(() => {
    if (
      typeof navigator === "undefined" ||
      !("geolocation" in navigator) ||
      typeof navigator.geolocation.getCurrentPosition !== "function"
    ) {
      setLocationState({ status: "error", reason: "unsupported" });
      return;
    }

    setLocationState({ status: "locating" });

    navigator.geolocation.getCurrentPosition(
      (position) => {
        const { latitude, longitude, accuracy } = position.coords;
        if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
          setLocationState({ status: "error", reason: "position_unavailable" });
          return;
        }

        const accuracyMeters = Number.isFinite(accuracy) && accuracy >= 0 ? accuracy : null;
        const distanceMeters = haversineDistanceMeters(
          longitude,
          latitude,
          NELLORE_CAMERA_CENTER[0],
          NELLORE_CAMERA_CENTER[1],
        );

        const reading: BrowserLocationReading = {
          longitude,
          latitude,
          accuracyMeters,
          capturedAt: new Date(position.timestamp || Date.now()).toISOString(),
          isLowAccuracy: accuracyMeters !== null && accuracyMeters > LOW_ACCURACY_THRESHOLD_METERS,
          approximateDistanceFromNelloreKm: Number((distanceMeters / 1000).toFixed(1)),
          outsideReferenceRadius: distanceMeters > REFERENCE_CITY_RADIUS_METERS,
        };

        setLocationState({ status: "granted", reading });
        onLocated?.(reading);
      },
      (geoError) => {
        setLocationState({ status: "error", reason: mapGeolocationErrorCode(geoError.code) });
      },
      {
        enableHighAccuracy: true,
        timeout: 10_000,
        maximumAge: 60_000,
      },
    );
  }, [onLocated]);

  const clearLocation = useCallback(() => {
    setLocationState({ status: "idle" });
  }, []);

  return {
    locationState,
    requestLocation,
    clearLocation,
  };
}
