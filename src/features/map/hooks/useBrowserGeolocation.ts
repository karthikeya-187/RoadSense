import { useCallback, useEffect, useRef, useState } from "react";
import { LOW_ACCURACY_THRESHOLD_METERS } from "@/features/map/config/mapConfig";
import type { BrowserLocationReading, GeolocationState } from "@/features/map/types";
import { isPointWithinIndiaCoverage } from "@/features/map/utils/geo";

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

export interface UseBrowserGeolocationOptions {
  /** Automatically read one-time position on mount only if browser permission is already 'granted'. */
  autoLocateIfGranted?: boolean;
}

/**
 * Strictly one-time browser Geolocation hook.
 * Never polls continuously, persists coordinates, or transmits location to Supabase.
 */
export function useBrowserGeolocation(
  onLocated?: (reading: BrowserLocationReading) => void,
  options?: UseBrowserGeolocationOptions,
) {
  const [locationState, setLocationState] = useState<GeolocationState>({ status: "idle" });
  const autoCheckedRef = useRef(false);
  const onLocatedRef = useRef(onLocated);
  useEffect(() => {
    onLocatedRef.current = onLocated;
  }, [onLocated]);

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

        const reading: BrowserLocationReading = {
          longitude,
          latitude,
          accuracyMeters,
          capturedAt: new Date(position.timestamp || Date.now()).toISOString(),
          isLowAccuracy: accuracyMeters !== null && accuracyMeters > LOW_ACCURACY_THRESHOLD_METERS,
          withinIndiaCoverage: isPointWithinIndiaCoverage(longitude, latitude),
        };

        setLocationState({ status: "granted", reading });
        onLocatedRef.current?.(reading);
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
  }, []);

  const clearLocation = useCallback(() => {
    setLocationState({ status: "idle" });
  }, []);

  const autoLocateIfGranted = Boolean(options?.autoLocateIfGranted);
  useEffect(() => {
    if (!autoLocateIfGranted || autoCheckedRef.current) {
      return;
    }
    autoCheckedRef.current = true;
    if (
      typeof navigator === "undefined" ||
      !("permissions" in navigator) ||
      typeof navigator.permissions?.query !== "function" ||
      !("geolocation" in navigator) ||
      typeof navigator.geolocation.getCurrentPosition !== "function"
    ) {
      return;
    }

    let cancelled = false;
    void navigator.permissions
      .query({ name: "geolocation" })
      .then((status) => {
        if (!cancelled && status.state === "granted") {
          requestLocation();
        }
      })
      .catch(() => {
        // Ignore Permissions API unavailability cleanly; map stays on India-wide fallback view.
      });

    return () => {
      cancelled = true;
    };
  }, [autoLocateIfGranted, requestLocation]);

  return {
    locationState,
    requestLocation,
    clearLocation,
  };
}
