import { useCallback, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { ROUTE_PATHS } from "@/config/routes";
import { LANDING_SHOWCASE_IMAGES } from "@/features/landing/config/imageConfig";
import {
  canTrackLiquidGlassPointer,
  resetLiquidGlassPointerLight,
  syncLiquidGlassPointerLight,
} from "@/features/landing/utils/liquidGlassPointer";

interface LandingShowcaseFanProps {
  reducedMotion: boolean;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / Math.max(0.0001, edge1 - edge0));
  return t * t * (3 - 2 * t);
}

export function LandingShowcaseFan({ reducedMotion }: LandingShowcaseFanProps) {
  const { t } = useTranslation("common");
  const wrapperRef = useRef<HTMLElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const ctaLeftRef = useRef<HTMLDivElement | null>(null);
  const ctaRightRef = useRef<HTMLDivElement | null>(null);
  const pointerRafRef = useRef(0);

  const syncFanProgress = useCallback(() => {
    const wrapper = wrapperRef.current;
    const stage = stageRef.current;
    if (!wrapper || !stage) {
      return;
    }

    if (reducedMotion) {
      stage.style.setProperty("--rs-fan-rise", "1");
      stage.style.setProperty("--rs-fan-spread", "1");
      stage.style.setProperty("--rs-fan-wordmark", "1");
      stage.style.setProperty("--rs-fan-cta", "1");
      stage.dataset.fanReady = "true";
      return;
    }

    const rect = wrapper.getBoundingClientRect();
    const vh = Math.max(1, window.innerHeight || 900);
    const navH = 64;
    const bandH = Math.max(1, vh - navH);
    const stickyTravel = Math.max(bandH * 0.6, rect.height - bandH);

    // Start rising smoothly as section enters the lower viewport; complete fan-out before releasing sticky hold.
    const startOffset = vh * 0.88;
    const totalScrollRange = startOffset + stickyTravel * 0.78;
    const scrolledThrough = startOffset - rect.top;
    const rawProgress = clamp01(scrolledThrough / Math.max(1, totalScrollRange));

    const rise = smoothstep(0.0, 0.36, rawProgress);
    const spread = smoothstep(0.28, 0.8, rawProgress);
    const wordmark = smoothstep(0.24, 0.74, rawProgress);
    const cta = smoothstep(0.68, 0.94, rawProgress);

    stage.style.setProperty("--rs-fan-rise", rise.toFixed(4));
    stage.style.setProperty("--rs-fan-spread", spread.toFixed(4));
    stage.style.setProperty("--rs-fan-wordmark", wordmark.toFixed(4));
    stage.style.setProperty("--rs-fan-cta", cta.toFixed(4));
    stage.dataset.fanReady = cta > 0.2 ? "true" : "false";
  }, [reducedMotion]);

  useEffect(() => {
    let rafId = 0;

    const scheduleSync = () => {
      if (!rafId) {
        rafId = window.requestAnimationFrame(() => {
          rafId = 0;
          syncFanProgress();
        });
      }
    };

    const initRaf = window.requestAnimationFrame(syncFanProgress);
    window.addEventListener("scroll", scheduleSync, { passive: true });
    window.addEventListener("resize", scheduleSync, { passive: true });

    return () => {
      window.cancelAnimationFrame(initRaf);
      if (rafId) {
        window.cancelAnimationFrame(rafId);
      }
      window.removeEventListener("scroll", scheduleSync);
      window.removeEventListener("resize", scheduleSync);
    };
  }, [syncFanProgress]);

  useEffect(() => {
    return () => {
      if (pointerRafRef.current) {
        window.cancelAnimationFrame(pointerRafRef.current);
      }
    };
  }, []);

  const handleStagePointerMove = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (!canTrackLiquidGlassPointer() || event.pointerType === "touch") {
      return;
    }
    const { clientX, clientY } = event;
    if (pointerRafRef.current) {
      window.cancelAnimationFrame(pointerRafRef.current);
    }
    pointerRafRef.current = window.requestAnimationFrame(() => {
      pointerRafRef.current = 0;
      syncLiquidGlassPointerLight(ctaLeftRef.current, clientX, clientY);
      syncLiquidGlassPointerLight(ctaRightRef.current, clientX, clientY);
    });
  }, []);

  const handleStagePointerLeave = useCallback(() => {
    if (pointerRafRef.current) {
      window.cancelAnimationFrame(pointerRafRef.current);
      pointerRafRef.current = 0;
    }
    resetLiquidGlassPointerLight(ctaLeftRef.current);
    resetLiquidGlassPointerLight(ctaRightRef.current);
  }, []);

  return (
    <section
      ref={wrapperRef}
      aria-label={t("landing.showcase.ariaLabel")}
      className="rs-fan-scroll-wrapper"
    >
      <div className="rs-fan-sticky-band">
        <div
          ref={stageRef}
          onPointerMove={handleStagePointerMove}
          onPointerLeave={handleStagePointerLeave}
          data-fan-ready={reducedMotion ? "true" : "false"}
          className="rs-fan-stage"
        >
          {/* Desktop order: Create Account (left) | Fanned P2-P1-P3 (center) | Sign In (right) */}
          <div ref={ctaLeftRef} className="rs-fan-cta-slot rs-fan-cta-slot--left">
            <Link
              to={ROUTE_PATHS.register}
              className="rs-lg-surface rs-lg-surface--interactive rs-lg-surface--orange rs-landing-btn-primary"
            >
              <span>{t("routes.register.label")}</span>
            </Link>
          </div>

          <div className="rs-fan-triad">
            <div className="rs-fan-backdrop-wordmark" aria-hidden="true">
              <span>{t("app.brand")}</span>
            </div>

            <figure className="rs-fan-card rs-fan-card--left">
              <img
                src={LANDING_SHOWCASE_IMAGES.p2.src}
                width={LANDING_SHOWCASE_IMAGES.p2.width}
                height={LANDING_SHOWCASE_IMAGES.p2.height}
                alt={t("landing.showcase.p2Alt")}
                loading="lazy"
                decoding="async"
                className="rs-fan-img"
              />
            </figure>

            <figure className="rs-fan-card rs-fan-card--right">
              <img
                src={LANDING_SHOWCASE_IMAGES.p3.src}
                width={LANDING_SHOWCASE_IMAGES.p3.width}
                height={LANDING_SHOWCASE_IMAGES.p3.height}
                alt={t("landing.showcase.p3Alt")}
                loading="lazy"
                decoding="async"
                className="rs-fan-img"
              />
            </figure>

            <figure className="rs-fan-card rs-fan-card--center">
              <img
                src={LANDING_SHOWCASE_IMAGES.p1.src}
                width={LANDING_SHOWCASE_IMAGES.p1.width}
                height={LANDING_SHOWCASE_IMAGES.p1.height}
                alt={t("landing.showcase.p1Alt")}
                loading="lazy"
                decoding="async"
                className="rs-fan-img"
              />
            </figure>
          </div>

          <div ref={ctaRightRef} className="rs-fan-cta-slot rs-fan-cta-slot--right">
            <Link
              to={ROUTE_PATHS.login}
              className="rs-lg-surface rs-lg-surface--interactive rs-landing-btn-secondary"
            >
              <span>{t("routes.login.label")}</span>
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}
