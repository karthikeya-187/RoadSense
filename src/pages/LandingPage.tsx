import { Pause, Play } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { ROUTE_PATHS } from "@/config/routes";
import { LandingFooter } from "@/features/landing/components/LandingFooter";
import { LandingHeader } from "@/features/landing/components/LandingHeader";
import { LiquidGlassCanvas } from "@/features/landing/components/LiquidGlassCanvas";
import {
  LANDING_CHAPTER_ANCHORS,
  LANDING_VIDEO_META,
} from "@/features/landing/config/landingConfig";
import "@/features/landing/landing.css";

function getPrefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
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

  const metricsRef = useRef({
    wrapperTop: 0,
    travelPx: 0,
    stickyBandHeight: 0,
  });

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
    if (reducedMotion) {
      flowEl.style.transform = "none";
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

    if (reducedMotion) {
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

  return (
    <div className="rs-landing-root">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:border focus:border-[#FF681F] focus:bg-[#0B0B0F] focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-[#F2EFE8]"
      >
        {t("app.skipToContent")}
      </a>

      <LandingHeader onNavigateChapter={handleNavigateChapter} />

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
              {/* Static mirrored poster fallback */}
              {!hasPosterError ? (
                <img
                  ref={posterImgRef}
                  src={LANDING_VIDEO_META.posterSrc}
                  alt=""
                  aria-hidden="true"
                  onError={() => setHasPosterError(true)}
                  className="rs-glass-video-media z-0"
                />
              ) : null}

              {/* Single continuous horizontally mirrored video filling the liquid glass container */}
              {!hasVideoError ? (
                <video
                  ref={videoRef}
                  src={LANDING_VIDEO_META.videoSrc}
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
                  onError={() => setHasVideoError(true)}
                  className={`rs-glass-video-media z-[1] transition-opacity duration-500 ${
                    isVideoReady ? "opacity-100" : "opacity-0"
                  }`}
                />
              ) : null}

              {/* Left-side atmospheric fog blur dissolving smoothly into clear right video */}
              <div className="rs-glass-fog-overlay" aria-hidden="true" />

              {/* Left-side vertically scrolling narrative chapters */}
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
                    <p className="rs-landing-body mt-5">{t("landing.c1.description")}</p>
                    <div className="mt-7 flex flex-wrap items-center gap-3">
                      <Link to={ROUTE_PATHS.register} className="rs-landing-btn-primary">
                        {t("landing.c1.primaryAction")}
                      </Link>
                      <Link to={ROUTE_PATHS.map} className="rs-landing-btn-secondary">
                        {t("landing.c1.secondaryAction")}
                      </Link>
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
                    <div className="mt-7 flex flex-wrap items-center gap-3">
                      <Link to={ROUTE_PATHS.register} className="rs-landing-btn-primary">
                        {t("routes.register.label")}
                      </Link>
                      <Link to={ROUTE_PATHS.login} className="rs-landing-btn-secondary">
                        {t("routes.login.label")}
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

              {/* Accessible video pause control tucked neatly inside lower corner */}
              <button
                type="button"
                onClick={handleTogglePause}
                aria-pressed={effectivePaused}
                aria-label={
                  effectivePaused
                    ? t("landing.controls.playVideo")
                    : t("landing.controls.pauseVideo")
                }
                className="absolute right-4 bottom-4 z-[5] inline-flex items-center gap-2 rounded-[4px] border border-[#26262E] bg-[#0B0B0F]/85 px-3 py-1.5 text-xs font-medium text-[#A1A1AA] transition-colors hover:border-[#3A3A45] hover:text-[#F2EFE8] sm:right-6 sm:bottom-5"
              >
                {effectivePaused ? (
                  <Play className="h-3.5 w-3.5 text-[#FF681F]" aria-hidden="true" />
                ) : (
                  <Pause className="h-3.5 w-3.5 text-[#FF681F]" aria-hidden="true" />
                )}
                <span>
                  {effectivePaused
                    ? t("landing.controls.playLabel")
                    : t("landing.controls.pauseLabel")}
                </span>
              </button>
            </div>
          </div>
        </section>
      </main>

      <LandingFooter onNavigateChapter={handleNavigateChapter} />
    </div>
  );
}
