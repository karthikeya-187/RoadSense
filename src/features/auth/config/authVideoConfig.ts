import authVideoManifest from "@/features/auth/config/authVideoManifest.json";
import { resolveLandingHardwareProfile } from "@/features/landing/config/landingConfig";

export interface AuthVideoMeta {
  file: string;
  sourceBytes: number;
  optimizedBytes: number;
  width: number;
  height: number;
  durationSeconds: number;
  faststart: boolean;
  videoSrc: string;
  posterSrc: string;
  posterBytes?: number;
}

export const AUTH_VIDEO_META: AuthVideoMeta = authVideoManifest;

/**
 * Smooth ~4.5s post-auth success cadence (1.75s vapour dissolve + 2.75s welcome reveal/hold).
 */
export const AUTH_VAPOUR_DURATION_MS = 1750;
export const AUTH_WELCOME_HOLD_MS = 2750;
export const AUTH_POST_CALLBACK_WELCOME_MS = 2850;
export const AUTH_REDUCED_TOTAL_MS = 1600;

export interface AuthCinemaHardwareProfile {
  preferPosterOnly: boolean;
  allowParticles: boolean;
}

type ConstrainedConnection = Navigator & {
  connection?: {
    saveData?: boolean;
    effectiveType?: string;
  };
};

export function resolveAuthCinemaHardwareProfile(
  reducedMotion: boolean,
): AuthCinemaHardwareProfile {
  if (reducedMotion) {
    return {
      preferPosterOnly: true,
      allowParticles: false,
    };
  }

  const landingProfile = resolveLandingHardwareProfile();
  if (typeof navigator === "undefined") {
    return {
      preferPosterOnly: false,
      allowParticles: true,
    };
  }

  const nav = navigator as ConstrainedConnection;
  const saveData = Boolean(nav.connection?.saveData);
  const effectiveType = nav.connection?.effectiveType ?? "4g";
  const verySlowNetwork = effectiveType === "slow-2g" || effectiveType === "2g";

  return {
    preferPosterOnly: saveData || verySlowNetwork || landingProfile.startInLightweightGlass,
    allowParticles: !landingProfile.startInLightweightGlass && !saveData,
  };
}
