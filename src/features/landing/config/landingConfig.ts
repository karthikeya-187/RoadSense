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
}

export const LANDING_VIDEO_META: LandingVideoMeta = videoManifest;

/**
 * Optical liquid-glass shader tuning adapted from Velvet Crystal (`liquid-glass-btn-velvet-snippet.html`)
 * for a full-stage rounded container over live mirrored road footage.
 */
export const VELVET_GLASS_CONFIG = {
  ior: 1.54,
  thickness: 34,
  bevel: 0.88,
  dispersion: 0.65,
  frost: 0.04,
  caustic: 1.25,
  lensZoom: 1.2,
  tint: [17 / 255, 17 / 255, 22 / 255] as const,
  tintDensity: 0.05,
  edgeBorder: 0.24,
  specular: 0.55,
  fresnel: 0.48,
  lightAzimuthDeg: 315,
  lightElevationDeg: 42,
} as const;

export const LANDING_CHAPTER_ANCHORS = {
  intro: "chapter-intro",
  about: "chapter-about",
  howItWorks: "chapter-how-it-works",
  community: "chapter-community",
} as const;
