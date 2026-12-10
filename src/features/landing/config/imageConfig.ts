import imageManifest from "@/features/landing/config/imageManifest.json";

export interface LandingShowcaseImageItem {
  sourceFile: string;
  sourceBytes: number;
  src: string;
  width: number;
  height: number;
  bytes: number;
  alt: string;
}

export interface LandingShowcaseManifest {
  p1: LandingShowcaseImageItem;
  p2: LandingShowcaseImageItem;
  p3: LandingShowcaseImageItem;
}

export const LANDING_SHOWCASE_IMAGES: LandingShowcaseManifest = imageManifest;
