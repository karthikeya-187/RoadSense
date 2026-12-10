import videoManifest from "@/features/landing/config/videoManifest.json";

export interface LandingVideoMeta {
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
  liteVideoSrc?: string;
  liteWidth?: number;
  liteHeight?: number;
  liteBytes?: number;
}

export const LANDING_VIDEO_META: LandingVideoMeta = videoManifest;

interface NetworkInfoLike {
  saveData?: boolean;
  effectiveType?: string;
}

type ConstrainedNavigator = Navigator & {
  deviceMemory?: number;
  connection?: NetworkInfoLike;
};

export interface LandingHardwareProfile {
  useLiteVideo: boolean;
  startInLightweightGlass: boolean;
  preferReducedDpr: boolean;
  useSimpleShaderOptics: boolean;
}

/**
 * Inspects non-invasive client capabilities so resource-constrained devices load the 720p stream
 * and lighter rendering path automatically without switching video sources mid-playback.
 */
export function resolveLandingHardwareProfile(): LandingHardwareProfile {
  if (typeof navigator === "undefined" || typeof window === "undefined") {
    return {
      useLiteVideo: false,
      startInLightweightGlass: false,
      preferReducedDpr: false,
      useSimpleShaderOptics: false,
    };
  }

  const nav = navigator as ConstrainedNavigator;
  const cores = typeof nav.hardwareConcurrency === "number" ? nav.hardwareConcurrency : 8;
  const memoryGb = typeof nav.deviceMemory === "number" ? nav.deviceMemory : 8;
  const saveData = Boolean(nav.connection?.saveData);
  const netType = nav.connection?.effectiveType ?? "4g";
  const slowNetwork = netType === "slow-2g" || netType === "2g" || netType === "3g";
  const isCoarsePointer =
    typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
  const isNarrowViewport = window.innerWidth <= 900;

  const isLowSpecDevice = cores <= 4 || memoryGb <= 4 || saveData;
  const isSeverelyConstrained = cores <= 2 || memoryGb <= 2 || saveData;

  return {
    useLiteVideo: isLowSpecDevice || slowNetwork || isCoarsePointer || isNarrowViewport,
    startInLightweightGlass: isSeverelyConstrained,
    preferReducedDpr: isLowSpecDevice || isCoarsePointer,
    useSimpleShaderOptics: isLowSpecDevice || isCoarsePointer,
  };
}

export function selectPreferredLandingVideoSrc(): string {
  const profile = resolveLandingHardwareProfile();
  if (profile.useLiteVideo && LANDING_VIDEO_META.liteVideoSrc) {
    return LANDING_VIDEO_META.liteVideoSrc;
  }
  return LANDING_VIDEO_META.videoSrc;
}

/**
 * Optical liquid-glass shader tuning with neutral-black obsidian crystal tint (#141414)
 * and silver-white edge reflections matching the Velvet Crystal glass system.
 */
export const VELVET_GLASS_CONFIG = {
  ior: 1.54,
  thickness: 34,
  bevel: 0.88,
  dispersion: 0.65,
  frost: 0.04,
  caustic: 1.25,
  lensZoom: 1.2,
  tintHex: "#141414",
  tint: [20 / 255, 20 / 255, 20 / 255] as const,
  tintDensity: 0.44,
  cardVeil: 0.16,
  edgeBorder: 0.34,
  specular: 0.32,
  fresnel: 0.22,
  lightAzimuthDeg: 275,
  lightElevationDeg: 18,
  followCursorLight: true,
} as const;

export const LANDING_CHAPTER_ANCHORS = {
  intro: "chapter-intro",
  about: "chapter-about",
  howItWorks: "chapter-how-it-works",
  community: "chapter-community",
  mapPreview: "landing-map-preview",
} as const;
