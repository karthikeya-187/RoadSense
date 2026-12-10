import { VELVET_GLASS_CONFIG } from "@/features/landing/config/landingConfig";

const SURFACE_SELECTOR = ".rs-lg-surface";

export function canTrackLiquidGlassPointer(): boolean {
  if (!VELVET_GLASS_CONFIG.followCursorLight || typeof window === "undefined") {
    return false;
  }
  if (typeof window.matchMedia === "function") {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      return false;
    }
    if (!window.matchMedia("(hover: hover) and (pointer: fine)").matches) {
      return false;
    }
  }
  return true;
}

export function syncLiquidGlassPointerLight(
  rootEl: HTMLElement | null,
  clientX: number,
  clientY: number,
): void {
  if (!rootEl || !canTrackLiquidGlassPointer()) {
    return;
  }
  const surfaces = rootEl.querySelectorAll<HTMLElement>(SURFACE_SELECTOR);
  surfaces.forEach((surface) => {
    const rect = surface.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) {
      return;
    }
    const lx = Math.max(-28, Math.min(rect.width + 28, clientX - rect.left));
    const ly = Math.max(-18, Math.min(rect.height + 18, clientY - rect.top));
    const normX = Math.max(-1, Math.min(1, ((clientX - rect.left) / rect.width) * 2 - 1));
    const rimAngle = 138 + normX * 16;

    surface.style.setProperty("--lg-lx", `${lx.toFixed(1)}px`);
    surface.style.setProperty("--lg-ly", `${ly.toFixed(1)}px`);
    surface.style.setProperty("--lg-rim-angle", `${rimAngle.toFixed(1)}deg`);
  });
}

export function resetLiquidGlassPointerLight(rootEl: HTMLElement | null): void {
  if (!rootEl) {
    return;
  }
  const surfaces = rootEl.querySelectorAll<HTMLElement>(SURFACE_SELECTOR);
  surfaces.forEach((surface) => {
    surface.style.removeProperty("--lg-lx");
    surface.style.removeProperty("--lg-ly");
    surface.style.removeProperty("--lg-rim-angle");
  });
}
