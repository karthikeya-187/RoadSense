import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { ROUTE_PATHS } from "@/config/routes";
import { LandingFooter } from "@/features/landing/components/LandingFooter";
import {
  LandingHeader,
  type LandingActiveChapter,
} from "@/features/landing/components/LandingHeader";
import { LandingMapPreview } from "@/features/landing/components/LandingMapPreview";
import { LandingShowcaseFan } from "@/features/landing/components/LandingShowcaseFan";
import { LiquidGlassCanvas } from "@/features/landing/components/LiquidGlassCanvas";
import {
  LANDING_CHAPTER_ANCHORS,
  LANDING_VIDEO_META,
  selectPreferredLandingVideoSrc,
} from "@/features/landing/config/landingConfig";
import {
  canTrackLiquidGlassPointer,
  resetLiquidGlassPointerLight,
  syncLiquidGlassPointerLight,
} from "@/features/landing/utils/liquidGlassPointer";
import "@/features/landing/landing.css";

function getPrefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function isMobileLandingViewport(): boolean {
  return typeof window !== "undefined" && window.innerWidth < 768;
}

const HOW_IT_WORKS_STEPS = [
  {
    number: "01",
    titleKey: "landing.c3.steps.one.title",
    descriptionKey: "landing.c3.steps.one.description",
  },
  {
    number: "02",
    titleKey: "landing.c3.steps.two.title",
    descriptionKey: "landing.c3.steps.two.description",
  },
  {
    number: "03",
    titleKey: "landing.c3.steps.three.title",
    descriptionKey: "landing.c3.steps.three.description",
  },
] as const;

export function LandingPage() {
  const { t, i18n } = useTranslation("common");

  const scrollWrapperRef = useRef<HTMLDivElement | null>(null);
  const glassContainerRef = useRef<HTMLDivElement | null>(null);
  const textViewportRef = useRef<HTMLDivElement | null>(null);
  const textFlowRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const posterImgRef = useRef<HTMLImageElement | null>(null);
  const ctaPointerRafRef = useRef(0);

  const metricsRef = useRef({
    wrapperTop: 0,
    travelPx: 0,
    stickyBandHeight: 0,
  });

  const [videoSrc] = useState<string>(() => selectPreferredLandingVideoSrc());
  const [activeChapter, setActiveChapter] = useState<LandingActiveChapter>("intro");
  const [wrapperHeightPx, setWrapperHeightPx] = useState<number | null>(null);
  const [reducedMotion, setReducedMotion] = useState<boolean>(() => getPrefersReducedMotion());
  const [userPaused, setUserPaused] = useState<boolean>(false);
  const [documentHidden, setDocumentHidden] = useState<boolean>(() =>
    typeof document !== "undefined" ? document.hidden : false,
  );
  const [isInViewport, setIsInViewport] = useState<boolean>(true);
  const [webglActive, setWebglActive] = useState<boolean>(false);
  const [isVideoReady, setIsVideoReady] = useState<boolean>(false);
  const [hasVideoError, setHasVideoError] = useState<boolean>(false);
  const [hasPosterError, setHasPosterError] = useState<boolean>(false);

  const effectivePaused = userPaused || reducedMotion || documentHidden;

  useEffect(() => {
    document.title = t("routes.home.title");
  }, [t]);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onMotionChange = () => {
      setReducedMotion(mq.matches);
    };
    mq.addEventListener("change", onMotionChange);
    return () => {
      mq.removeEventListener("change", onMotionChange);
    };
  }, []);

  useEffect(() => {
    const handleVisibility = () => {
      setDocumentHidden(document.hidden);
    };
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, []);

  // Measure left chapter flow height vs container viewport and map native window.scrollY -> text translateY cleanly.
  const applyScrollTransform = useCallback(() => {
    const flowEl = textFlowRef.current;
    if (!flowEl) {
      return;
    }
    if (reducedMotion || isMobileLandingViewport()) {
      flowEl.style.transform = isMobileLandingViewport() ? "" : "none";

      const mapPreviewEl = document.getElementById(LANDING_CHAPTER_ANCHORS.mapPreview);
      if (mapPreviewEl) {
        const mapRect = mapPreviewEl.getBoundingClientRect();
        if (mapRect.top <= window.innerHeight * 0.45 && mapRect.bottom >= 140) {
          setActiveChapter((prev) => (prev === "mapPreview" ? prev : "mapPreview"));
          return;
        }
      }

      const navThreshold = 156;
      const communityEl = document.getElementById(LANDING_CHAPTER_ANCHORS.community);
      const howEl = document.getElementById(LANDING_CHAPTER_ANCHORS.howItWorks);
      const aboutEl = document.getElementById(LANDING_CHAPTER_ANCHORS.about);

      let nextChapter: LandingActiveChapter = "intro";
      if (communityEl && communityEl.getBoundingClientRect().top <= navThreshold) {
        nextChapter = "community";
      } else if (howEl && howEl.getBoundingClientRect().top <= navThreshold) {
        nextChapter = "howItWorks";
      } else if (aboutEl && aboutEl.getBoundingClientRect().top <= navThreshold) {
        nextChapter = "about";
      }
      setActiveChapter((prev) => (prev === nextChapter ? prev : nextChapter));
      return;
    }
    const { wrapperTop, travelPx } = metricsRef.current;
    if (travelPx <= 0) {
      flowEl.style.transform = "translate3d(0, 0px, 0)";
      return;
    }
    const scrollDelta = window.scrollY - wrapperTop;
    const clamped = Math.max(0, Math.min(travelPx, scrollDelta));
    flowEl.style.transform = `translate3d(0, ${(-clamped).toFixed(2)}px, 0)`;

    const mapPreviewEl = document.getElementById(LANDING_CHAPTER_ANCHORS.mapPreview);
    if (mapPreviewEl) {
      const mapRect = mapPreviewEl.getBoundingClientRect();
      if (mapRect.top <= window.innerHeight * 0.45 && mapRect.bottom >= 140) {
        setActiveChapter((prev) => (prev === "mapPreview" ? prev : "mapPreview"));
        return;
      }
    }

    const viewportEl = textViewportRef.current;
    const viewportFocusY = clamped + (viewportEl ? viewportEl.clientHeight * 0.35 : 220);
    const communityEl = document.getElementById(LANDING_CHAPTER_ANCHORS.community);
    const howEl = document.getElementById(LANDING_CHAPTER_ANCHORS.howItWorks);
    const aboutEl = document.getElementById(LANDING_CHAPTER_ANCHORS.about);

    let nextChapter: LandingActiveChapter = "intro";
    if (communityEl && viewportFocusY >= communityEl.offsetTop) {
      nextChapter = "community";
    } else if (howEl && viewportFocusY >= howEl.offsetTop) {
      nextChapter = "howItWorks";
    } else if (aboutEl && viewportFocusY >= aboutEl.offsetTop) {
      nextChapter = "about";
    }
    setActiveChapter((prev) => (prev === nextChapter ? prev : nextChapter));
  }, [reducedMotion]);

  const measureAndSyncLayout = useCallback(() => {
    if (typeof window === "undefined") {
      return;
    }
    const wrapperEl = scrollWrapperRef.current;
    const viewportEl = textViewportRef.current;
    const flowEl = textFlowRef.current;
    const glassEl = glassContainerRef.current;

    if (!wrapperEl || !viewportEl || !flowEl || !glassEl) {
      return;
    }

    if (reducedMotion || isMobileLandingViewport()) {
      setWrapperHeightPx(null);
      metricsRef.current = { wrapperTop: 0, travelPx: 0, stickyBandHeight: 0 };
      applyScrollTransform();
      return;
    }

    const viewportH = viewportEl.getBoundingClientRect().height;
    const flowH = flowEl.scrollHeight;
    if (viewportH <= 0 || flowH <= 0) {
      return;
    }

    const navHeight = 64;
    const stickyBandHeight = Math.max(
      glassEl.parentElement?.getBoundingClientRect().height || 0,
      window.innerHeight - navHeight,
    );
    const travelPx = Math.max(0, Math.ceil(flowH - viewportH));
    const nextWrapperHeight = Math.ceil(stickyBandHeight + travelPx);

    const rect = wrapperEl.getBoundingClientRect();
    const wrapperTop = rect.top + window.scrollY - navHeight;

    metricsRef.current = {
      wrapperTop: Math.max(0, wrapperTop),
      travelPx,
      stickyBandHeight,
    };

    setWrapperHeightPx((prev) => (prev === nextWrapperHeight ? prev : nextWrapperHeight));
    applyScrollTransform();
  }, [applyScrollTransform, reducedMotion]);

  useEffect(() => {
    let rafId = 0;

    const scheduleTransform = () => {
      if (!rafId) {
        rafId = window.requestAnimationFrame(() => {
          rafId = 0;
          applyScrollTransform();
        });
      }
    };

    const handleResize = () => {
      measureAndSyncLayout();
    };

    const initRaf = window.requestAnimationFrame(measureAndSyncLayout);

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(handleResize);
      if (textFlowRef.current) resizeObserver.observe(textFlowRef.current);
      if (textViewportRef.current) resizeObserver.observe(textViewportRef.current);
    }

    window.addEventListener("scroll", scheduleTransform, { passive: true });
    window.addEventListener("resize", handleResize, { passive: true });

    return () => {
      window.cancelAnimationFrame(initRaf);
      if (rafId) {
        window.cancelAnimationFrame(rafId);
      }
      resizeObserver?.disconnect();
      window.removeEventListener("scroll", scheduleTransform);
      window.removeEventListener("resize", handleResize);
    };
  }, [applyScrollTransform, i18n.language, measureAndSyncLayout]);

  // Track sticky glass visibility so video pauses cleanly when scrolled down to footer
  useEffect(() => {
    const glassEl = glassContainerRef.current;
    if (!glassEl || typeof IntersectionObserver === "undefined") {
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry) {
          setIsInViewport(entry.isIntersecting);
        }
      },
      { threshold: 0.02 },
    );
    observer.observe(glassEl);
    return () => {
      observer.disconnect();
    };
  }, []);

  // Control continuous video playback without restarting or remounting the element
  useEffect(() => {
    const video = videoRef.current;
    if (!video || hasVideoError) {
      return;
    }

    if (!effectivePaused && isInViewport) {
      try {
        void Promise.resolve(video.play()).catch(() => {
          // Autoplay policy or low-power mode prevented playback cleanly; poster fallback remains visible.
        });
      } catch {
        // Ignore JSDOM playback stubs.
      }
    } else {
      try {
        video.pause();
      } catch {
        // Ignore JSDOM pause stubs.
      }
    }
  }, [effectivePaused, hasVideoError, isInViewport]);

  // Release video buffer cleanly when unmounting away from landing page
  useEffect(() => {
    const video = videoRef.current;
    return () => {
      if (!video) {
        return;
      }
      try {
        video.pause();
      } catch {
        // Ignore cleanup pause stubs.
      }
      video.removeAttribute("src");
      try {
        video.load();
      } catch {
        // Ignore cleanup load stubs.
      }
    };
  }, []);

  const handleNavigateChapter = useCallback(
    (chapterId: string) => {
      const targetEl = document.getElementById(chapterId);
      if (!targetEl) {
        return;
      }
      const isInsideScrubFlow = Boolean(
        textFlowRef.current && textFlowRef.current.contains(targetEl),
      );
      if (!isInsideScrubFlow || isMobileLandingViewport()) {
        const navHeight = 64;
        const mobileOffset = isMobileLandingViewport() && isInsideScrubFlow ? 16 : 0;
        const targetTop =
          targetEl.getBoundingClientRect().top + window.scrollY - navHeight - mobileOffset;
        window.scrollTo({
          top: Math.max(0, targetTop),
          behavior: reducedMotion ? "auto" : "smooth",
        });
        return;
      }
      if (reducedMotion || metricsRef.current.travelPx <= 0) {
        targetEl.scrollIntoView({
          behavior: reducedMotion ? "auto" : "smooth",
          block: "start",
        });
        return;
      }

      const flowTopPad = textFlowRef.current
        ? Number.parseFloat(window.getComputedStyle(textFlowRef.current).paddingTop) || 44
        : 44;
      const desiredOffset = Math.max(0, targetEl.offsetTop - flowTopPad);
      const clampedOffset = Math.min(metricsRef.current.travelPx, desiredOffset);
      const destinationY = metricsRef.current.wrapperTop + clampedOffset;

      window.scrollTo({
        top: destinationY,
        behavior: "smooth",
      });
    },
    [reducedMotion],
  );

  const handleWebglStateChange = useCallback((supported: boolean) => {
    setWebglActive(supported);
  }, []);

  const handleTogglePause = useCallback(() => {
    setUserPaused((prev) => !prev);
  }, []);

  const handleCtaGroupPointerMove = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (!canTrackLiquidGlassPointer() || event.pointerType === "touch") {
      return;
    }
    const groupEl = event.currentTarget;
    const { clientX, clientY } = event;
    if (ctaPointerRafRef.current) {
      window.cancelAnimationFrame(ctaPointerRafRef.current);
    }
    ctaPointerRafRef.current = window.requestAnimationFrame(() => {
      ctaPointerRafRef.current = 0;
      syncLiquidGlassPointerLight(groupEl, clientX, clientY);
    });
  }, []);

  const handleCtaGroupPointerLeave = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (ctaPointerRafRef.current) {
      window.cancelAnimationFrame(ctaPointerRafRef.current);
      ctaPointerRafRef.current = 0;
    }
    resetLiquidGlassPointerLight(event.currentTarget);
  }, []);

  useEffect(() => {
    return () => {
      if (ctaPointerRafRef.current) {
        window.cancelAnimationFrame(ctaPointerRafRef.current);
      }
    };
  }, []);

  const showStaticPoster = !hasPosterError && (reducedMotion || hasVideoError || !isVideoReady);
  const renderVideoElement = !reducedMotion && !hasVideoError;

  return (
    <div
      className="rs-landing-root"
      data-glass-lite={!webglActive || reducedMotion ? "true" : "false"}
    >
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:border focus:border-[#FF681F] focus:bg-[#0B0B0F] focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-[#F2EFE8]"
      >
        {t("app.skipToContent")}
      </a>

      <LandingHeader onNavigateChapter={handleNavigateChapter} activeChapter={activeChapter} />

      <main id="main-content" tabIndex={-1} className="rs-landing-main focus:outline-none">
        <section
          ref={scrollWrapperRef}
          aria-label={t("landing.stageAriaLabel")}
          className="rs-glass-scroll-wrapper"
          style={wrapperHeightPx ? { height: `${wrapperHeightPx}px` } : undefined}
        >
          <div className="rs-glass-sticky-band">
            <div
              ref={glassContainerRef}
              className="rs-glass-container"
              data-glass-fallback={!webglActive || reducedMotion ? "true" : "false"}
            >
              <div className="rs-glass-media-stage" aria-hidden="true">
                <div className="rs-glass-media-sticky">
                  {/* Static mirrored poster fallback (rendered when reduced-motion, error, or buffering initial frame) */}
                  {showStaticPoster ? (
                    <img
                      ref={posterImgRef}
                      src={LANDING_VIDEO_META.posterSrc}
                      alt=""
                      aria-hidden="true"
                      onError={() => setHasPosterError(true)}
                      className="rs-glass-video-media z-0"
                    />
                  ) : null}

                  {/* Single continuous horizontally mirrored video without visible playback controls */}
                  {renderVideoElement ? (
                    <video
                      ref={videoRef}
                      src={videoSrc}
                      poster={!hasPosterError ? LANDING_VIDEO_META.posterSrc : undefined}
                      muted
                      loop
                      playsInline
                      autoPlay={!effectivePaused}
                      controls={false}
                      disablePictureInPicture
                      disableRemotePlayback
                      preload="auto"
                      aria-hidden="true"
                      onCanPlay={() => setIsVideoReady(true)}
                      onPlaying={() => setIsVideoReady(true)}
                      onError={() => setHasVideoError(true)}
                      className="rs-glass-video-media z-[1]"
                    />
                  ) : null}
                </div>

                {/* Left-side atmospheric fog blur extending flush past left/top/bottom-left corners */}
                <div className="rs-glass-fog-overlay" aria-hidden="true" />
              </div>

              {/* Left-side vertically scrolling narrative chapters (~49% desktop width) */}
              <div ref={textViewportRef} className="rs-glass-text-viewport">
                <div ref={textFlowRef} className="rs-glass-chapters-flow">
                  {/* CHAPTER 01 — INTRODUCTION */}
                  <article
                    id={LANDING_CHAPTER_ANCHORS.intro}
                    aria-labelledby="landing-c1-heading"
                    className="rs-glass-chapter"
                  >
                    <p className="rs-landing-kicker">{t("landing.c1.eyebrow")}</p>
                    <h1 id="landing-c1-heading" className="rs-landing-display">
                      {t("landing.c1.headline")}
                    </h1>
                    <p className="rs-landing-body mt-4 text-[#F2EFE8]">
                      {t("landing.c1.description")}
                    </p>
                    <div className="mt-5 border-t border-[#F2EFE8]/15 pt-4">
                      <p className="text-[0.68rem] font-semibold tracking-[0.14em] text-[#FF681F] uppercase">
                        {t("landing.c1.aboutLabel")}
                      </p>
                      <p className="rs-landing-muted mt-1.5 text-[#D4D4D8]">
                        {t("landing.c1.aboutText")}
                      </p>
                    </div>
                    <div
                      onPointerMove={handleCtaGroupPointerMove}
                      onPointerLeave={handleCtaGroupPointerLeave}
                      className="mt-6 flex flex-col items-start gap-2"
                    >
                      <div className="rs-landing-cta-pair flex flex-wrap items-center gap-3">
                        <Link
                          to={ROUTE_PATHS.reportAnonymous}
                          className="rs-lg-surface rs-lg-surface--interactive rs-lg-surface--orange rs-landing-btn-primary"
                        >
                          <span>{t("landing.c1.primaryAction")}</span>
                        </Link>
                        <a
                          href={`#${LANDING_CHAPTER_ANCHORS.mapPreview}`}
                          onClick={(e) => {
                            e.preventDefault();
                            handleNavigateChapter(LANDING_CHAPTER_ANCHORS.mapPreview);
                          }}
                          className="rs-lg-surface rs-lg-surface--interactive rs-landing-btn-secondary"
                        >
                          <span>{t("landing.c1.secondaryAction")}</span>
                        </a>
                      </div>
                      <p className="rs-landing-supporting-note text-xs font-medium tracking-wide text-[#F2EFE8]/85">
                        {t("landing.c1.primarySupportingNote")}
                      </p>
                    </div>
                  </article>

                  {/* CHAPTER 02 — ABOUT ROADSENSE */}
                  <article
                    id={LANDING_CHAPTER_ANCHORS.about}
                    aria-labelledby="landing-c2-heading"
                    className="rs-glass-chapter"
                  >
                    <p className="rs-landing-kicker">{t("landing.c2.eyebrow")}</p>
                    <h2 id="landing-c2-heading" className="rs-landing-display">
                      {t("landing.c2.headline")}
                    </h2>
                    <p className="rs-landing-body mt-5">{t("landing.c2.description")}</p>
                  </article>

                  {/* CHAPTER 03 — HOW IT WORKS */}
                  <article
                    id={LANDING_CHAPTER_ANCHORS.howItWorks}
                    aria-labelledby="landing-c3-heading"
                    className="rs-glass-chapter"
                  >
                    <p className="rs-landing-kicker">{t("landing.c3.eyebrow")}</p>
                    <h2 id="landing-c3-heading" className="rs-landing-display">
                      {t("landing.c3.headline")}
                    </h2>
                    <ol className="mt-7 divide-y divide-[#F2EFE8]/15 border-y border-[#F2EFE8]/15">
                      {HOW_IT_WORKS_STEPS.map((step) => (
                        <li key={step.number} className="py-5">
                          <div className="flex items-baseline gap-2.5">
                            <span className="font-mono text-xs font-semibold tracking-widest text-[#FF681F]">
                              {step.number}.
                            </span>
                            <h3 className="rs-landing-step-title">{t(step.titleKey)}</h3>
                          </div>
                          <p className="rs-landing-body mt-2">{t(step.descriptionKey)}</p>
                        </li>
                      ))}
                    </ol>
                  </article>

                  {/* CHAPTER 04 — COMMUNITY */}
                  <article
                    id={LANDING_CHAPTER_ANCHORS.community}
                    aria-labelledby="landing-c4-heading"
                    className="rs-glass-chapter rs-glass-chapter--last"
                  >
                    <p className="rs-landing-kicker">{t("landing.c4.eyebrow")}</p>
                    <h2 id="landing-c4-heading" className="rs-landing-display">
                      {t("landing.c4.headline")}
                    </h2>
                    <p className="rs-landing-body mt-5">{t("landing.c4.description")}</p>
                    <p className="rs-landing-muted mt-5 border-l-2 border-[#FF681F] pl-3.5">
                      {t("landing.c4.preLaunchNote")}
                    </p>
                    <div
                      onPointerMove={handleCtaGroupPointerMove}
                      onPointerLeave={handleCtaGroupPointerLeave}
                      className="mt-7 flex flex-wrap items-center gap-3"
                    >
                      <Link
                        to={ROUTE_PATHS.register}
                        className="rs-lg-surface rs-lg-surface--interactive rs-lg-surface--orange rs-landing-btn-primary"
                      >
                        <span>{t("routes.register.label")}</span>
                      </Link>
                      <Link
                        to={ROUTE_PATHS.login}
                        className="rs-lg-surface rs-lg-surface--interactive rs-landing-btn-secondary"
                      >
                        <span>{t("routes.login.label")}</span>
                      </Link>
                    </div>
                  </article>
                </div>
              </div>

              {/* Liquid Glass WebGL Optical Perimeter Layer */}
              <LiquidGlassCanvas
                containerRef={glassContainerRef}
                videoRef={videoRef}
                posterImgRef={posterImgRef}
                isPlaying={!effectivePaused}
                isInViewport={isInViewport}
                reducedMotion={reducedMotion}
                onWebglStateChange={handleWebglStateChange}
              />
            </div>
          </div>
        </section>

        <LandingMapPreview />

        <LandingShowcaseFan reducedMotion={reducedMotion} />
      </main>

      <LandingFooter
        onNavigateChapter={handleNavigateChapter}
        isVideoPaused={effectivePaused}
        onToggleVideo={reducedMotion ? undefined : handleTogglePause}
      />
    </div>
  );
}
