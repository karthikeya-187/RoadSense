import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { RoadSenseMark } from "@/assets/RoadSenseMark";
import { ROUTE_PATHS } from "@/config/routes";
import {
  AUTH_VIDEO_META,
  resolveAuthCinemaHardwareProfile,
} from "@/features/auth/config/authVideoConfig";
import { useOptionalAuth } from "@/features/auth/hooks/useAuth";
import { LanguageSwitcher } from "@/features/language/LanguageSwitcher";
import "@/features/auth/authCinema.css";

export type AuthTransitionPhase = "form" | "vapour" | "welcome";

interface VapourParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  growth: number;
  alpha: number;
  life: number;
  maxLife: number;
  phase: number;
  tintWarm: boolean;
}

function getPrefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

interface AuthCinemaBackdropProps {
  paused: boolean;
  reducedMotion: boolean;
  preferPosterOnly: boolean;
}

function AuthCinemaBackdrop({ paused, reducedMotion, preferPosterOnly }: AuthCinemaBackdropProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [isVideoReady, setIsVideoReady] = useState(false);
  const [hasVideoError, setHasVideoError] = useState(false);

  const renderVideo = !reducedMotion && !preferPosterOnly && !hasVideoError;
  const showPoster = reducedMotion || preferPosterOnly || hasVideoError || !isVideoReady;

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !renderVideo) {
      return;
    }

    if (!paused) {
      try {
        void Promise.resolve(video.play()).catch(() => {
          // Autoplay blocked cleanly; poster remains visible underneath.
        });
      } catch {
        // Ignore JSDOM stubs.
      }
    } else {
      try {
        video.pause();
      } catch {
        // Ignore JSDOM stubs.
      }
    }
  }, [paused, renderVideo]);

  useEffect(() => {
    const video = videoRef.current;
    return () => {
      if (!video) {
        return;
      }
      try {
        video.pause();
      } catch {
        // Ignore cleanup stubs.
      }
      video.removeAttribute("src");
      try {
        video.load();
      } catch {
        // Ignore cleanup stubs.
      }
    };
  }, []);

  return (
    <div className="rs-auth-bg-layer" aria-hidden="true">
      {showPoster ? (
        <img src={AUTH_VIDEO_META.posterSrc} alt="" className="rs-auth-bg-media z-0" />
      ) : null}

      {renderVideo ? (
        <video
          ref={videoRef}
          src={AUTH_VIDEO_META.videoSrc}
          poster={AUTH_VIDEO_META.posterSrc}
          muted
          loop
          playsInline
          autoPlay={!paused}
          controls={false}
          disablePictureInPicture
          disableRemotePlayback
          preload="auto"
          onCanPlay={() => setIsVideoReady(true)}
          onPlaying={() => setIsVideoReady(true)}
          onError={() => setHasVideoError(true)}
          className="rs-auth-bg-media z-[1]"
        />
      ) : null}

      <div className="rs-auth-bg-scrim z-[2]" />
    </div>
  );
}

/**
 * Geometric mist-particle canvas triggered during Stage 1 dissolution.
 * Reads only the card container's outer bounding box; never snapshots form fields or inputs.
 */
function AuthVapourParticles({
  targetCardRef,
}: {
  targetCardRef: React.RefObject<HTMLDivElement | null>;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const card = targetCardRef.current;
    if (!canvas || !card || typeof window === "undefined") {
      return;
    }

    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = canvas.getContext("2d");
    } catch {
      ctx = null;
    }
    if (!ctx) {
      return;
    }

    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 720;
    canvas.width = Math.max(1, Math.floor(vw * dpr));
    canvas.height = Math.max(1, Math.floor(vh * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const rect = card.getBoundingClientRect();
    const boxLeft = rect.width > 0 ? rect.left : vw * 0.35;
    const boxTop = rect.height > 0 ? rect.top : vh * 0.2;
    const boxW = rect.width > 0 ? rect.width : 420;
    const boxH = rect.height > 0 ? rect.height : 480;

    const particles: VapourParticle[] = Array.from({ length: 56 }, (_, index) => ({
      x: boxLeft + Math.random() * boxW,
      y: boxTop + boxH * (0.12 + Math.random() * 0.88),
      vx: (Math.random() - 0.5) * 16,
      vy: -(20 + Math.random() * 34),
      radius: 11 + Math.random() * 19,
      growth: 11 + Math.random() * 16,
      alpha: 0.08 + Math.random() * 0.14,
      life: 0,
      maxLife: 1.25 + Math.random() * 0.55,
      phase: Math.random() * Math.PI * 2,
      tintWarm: index % 4 === 0,
    }));

    let rafId = 0;
    let lastTime = performance.now();

    const tick = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.008, (now - lastTime) / 1000));
      lastTime = now;

      ctx.clearRect(0, 0, vw, vh);
      let anyAlive = false;

      for (const p of particles) {
        p.life += dt;
        if (p.life >= p.maxLife) {
          continue;
        }
        anyAlive = true;
        const progress = p.life / p.maxLife;
        p.x += (p.vx + Math.sin(progress * 4.5 + p.phase) * 14) * dt;
        p.y += p.vy * dt;
        p.radius += p.growth * dt;

        const fadeIn = Math.min(1, progress / 0.18);
        const fadeOut = 1 - Math.pow(progress, 1.35);
        const currentAlpha = p.alpha * fadeIn * fadeOut;
        if (currentAlpha <= 0.004) {
          continue;
        }

        const grad = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.radius);
        const rgb = p.tintWarm ? "255, 155, 86" : "234, 231, 224";
        grad.addColorStop(0, `rgba(${rgb}, ${currentAlpha.toFixed(3)})`);
        grad.addColorStop(0.55, `rgba(${rgb}, ${(currentAlpha * 0.42).toFixed(3)})`);
        grad.addColorStop(1, `rgba(${rgb}, 0)`);
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
        ctx.fill();
      }

      if (anyAlive) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        ctx.clearRect(0, 0, vw, vh);
      }
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    };
  }, [targetCardRef]);

  return <canvas ref={canvasRef} aria-hidden="true" className="rs-auth-vapour-canvas" />;
}

export function AuthWelcomeStage() {
  const { t } = useTranslation("common");

  return (
    <div className="rs-auth-welcome-overlay" role="status" aria-live="polite">
      <div className="rs-auth-welcome-stack">
        <p className="rs-auth-welcome-eyebrow">{t("auth.welcome.eyebrow")}</p>
        <p className="rs-auth-welcome-brand">{t("auth.welcome.brand")}</p>
      </div>
    </div>
  );
}

interface AuthCinemaShellProps {
  children: ReactNode;
  maxWidth?: "sm" | "md";
  transitionPhase?: AuthTransitionPhase;
}

export function AuthCinemaShell({
  children,
  maxWidth = "sm",
  transitionPhase = "form",
}: AuthCinemaShellProps) {
  const { t } = useTranslation("common");
  const auth = useOptionalAuth();
  const ensureAuthClientReady = auth?.ensureAuthClientReady;
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [reducedMotion, setReducedMotion] = useState<boolean>(() => getPrefersReducedMotion());
  const [userPaused, setUserPaused] = useState(false);
  const [documentHidden, setDocumentHidden] = useState<boolean>(() =>
    typeof document !== "undefined" ? document.hidden : false,
  );

  useEffect(() => {
    if (ensureAuthClientReady) {
      void ensureAuthClientReady();
    }
  }, [ensureAuthClientReady]);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = () => setReducedMotion(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    const onVis = () => setDocumentHidden(document.hidden);
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);

  const hwProfile = useMemo(() => resolveAuthCinemaHardwareProfile(reducedMotion), [reducedMotion]);
  const effectivePaused =
    userPaused || reducedMotion || documentHidden || hwProfile.preferPosterOnly;

  return (
    <div
      className="rs-auth-cinema-root"
      data-cinema-lite={hwProfile.preferPosterOnly || reducedMotion ? "true" : "false"}
    >
      <AuthCinemaBackdrop
        paused={effectivePaused}
        reducedMotion={reducedMotion}
        preferPosterOnly={hwProfile.preferPosterOnly}
      />

      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-[6px] focus:border focus:border-[#FF681F] focus:bg-[#0B0B0F] focus:px-3.5 focus:py-2 focus:text-sm focus:font-medium focus:text-[#F2EFE8]"
      >
        {t("app.skipToContent")}
      </a>

      <header className="rs-auth-cinema-topbar">
        <Link
          to={ROUTE_PATHS.home}
          className="inline-flex min-h-10 items-center gap-2 text-[#F2EFE8] transition-opacity hover:opacity-90"
        >
          <RoadSenseMark className="h-6 w-6 shrink-0" />
          <span className="rs-auth-wordmark">{t("app.brand")}</span>
        </Link>

        <div className="rs-auth-lang-pill">
          <LanguageSwitcher />
        </div>
      </header>

      <main id="main-content" tabIndex={-1} className="rs-auth-cinema-main focus:outline-none">
        <div
          className={`rs-auth-card-wrap ${maxWidth === "md" ? "rs-auth-card-wrap--md" : "rs-auth-card-wrap--sm"}`}
        >
          <div
            ref={cardRef}
            data-auth-phase={transitionPhase}
            aria-hidden={transitionPhase !== "form" ? true : undefined}
            className="rs-auth-matte-card"
          >
            {children}
          </div>
        </div>
      </main>

      {transitionPhase === "vapour" && !reducedMotion && hwProfile.allowParticles ? (
        <AuthVapourParticles targetCardRef={cardRef} />
      ) : null}

      {transitionPhase === "welcome" ? <AuthWelcomeStage /> : null}

      {!reducedMotion && !hwProfile.preferPosterOnly ? (
        <button
          type="button"
          onClick={() => setUserPaused((prev) => !prev)}
          aria-pressed={userPaused}
          aria-label={
            userPaused ? t("landing.controls.playVideo") : t("landing.controls.pauseVideo")
          }
          className="rs-auth-motion-toggle"
        >
          {userPaused ? t("landing.controls.playLabel") : t("landing.controls.pauseLabel")}
        </button>
      ) : null}
    </div>
  );
}

/**
 * Full-screen post-OAuth / email-verification welcome screen triggered strictly once after
 * verification and legal onboarding finish cleanly.
 */
export function AuthPostCallbackWelcomeScreen() {
  const [reducedMotion] = useState<boolean>(() => getPrefersReducedMotion());
  const hwProfile = useMemo(() => resolveAuthCinemaHardwareProfile(reducedMotion), [reducedMotion]);

  return (
    <div className="rs-auth-cinema-root rs-auth-cinema-root--fullscreen">
      <AuthCinemaBackdrop
        paused={reducedMotion || hwProfile.preferPosterOnly}
        reducedMotion={reducedMotion}
        preferPosterOnly={hwProfile.preferPosterOnly}
      />
      <AuthWelcomeStage />
    </div>
  );
}
