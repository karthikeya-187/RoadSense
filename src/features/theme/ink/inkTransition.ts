// Adapted from Ink Bleed (Copyright (c) 2026 Codemure, MIT License).
import gsap from "gsap";
import { flushSync } from "react-dom";
import {
  buildInkClipKeyframes,
  computeCleanup,
  farthestCorner,
  INK_PARAMS,
  inkArrivalFraction,
  randomSeed,
  SPREAD,
  type InkSeed,
  type Point,
} from "@/features/theme/ink/inkContour";
import { InkOverlayRenderer } from "@/features/theme/ink/overlayRenderer";
import { ThemeIcon } from "@/features/theme/ink/themeIcon";
import type { ResolvedTheme } from "@/types/theme";

interface ViewTransitionLike {
  ready: Promise<void>;
  finished: Promise<void>;
  skipTransition(): void;
}

type DocumentWithViewTransition = Document & {
  startViewTransition?: (updateCallback: () => void) => ViewTransitionLike;
};

const CSS_FADE_S = 0.42;

function getReducedMotionQuery(): MediaQueryList | null {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return null;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)");
}

function currentDomTheme(): ResolvedTheme {
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

function otherTheme(theme: ResolvedTheme): ResolvedTheme {
  return theme === "dark" ? "light" : "dark";
}

function renderScale(): number {
  const coarse =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(pointer: coarse)").matches;
  return Math.min(window.devicePixelRatio || 1, coarse ? 1.5 : 2);
}

function supportsViewTransition(): boolean {
  if (typeof document === "undefined" || typeof navigator === "undefined") {
    return false;
  }
  if (navigator.userAgent.toLowerCase().includes("jsdom")) {
    return false;
  }
  const doc = document as DocumentWithViewTransition;
  return typeof doc.startViewTransition === "function";
}

/**
 * Coordinates theme transitions:
 * - Captures pixel-exact Old/New frames via native `document.startViewTransition`
 * - Drives an organic ink contour `clip-path` synced frame-for-frame with a transparent
 *   WebGL2 watercolor rim/haze/droplets overlay (`InkOverlayRenderer`) and GSAP icon morph
 * - Falls back cleanly to a CSS cross-fade when reduced motion is enabled or View Transitions are unsupported
 */
export class InkTransition {
  private readonly toggleButton: HTMLButtonElement | null;
  private readonly icon: ThemeIcon | null;
  private readonly overlayCanvas: HTMLCanvasElement;
  private readonly overlayRenderer: InkOverlayRenderer | null;
  private readonly onApplyTheme: (nextTheme: ResolvedTheme) => void;
  private readonly reducedMotion: MediaQueryList | null;

  private activeTransition: ViewTransitionLike | null = null;
  private activeClipAnim: Animation | null = null;
  private activeTween: gsap.core.Tween | null = null;
  private readonly state = { progress: 0, time: 0 };
  private transitionGen = 0;
  private cssFadeTimer = 0;
  private destroyed = false;

  constructor(
    overlayCanvas: HTMLCanvasElement,
    toggleButton: HTMLButtonElement | null,
    initialTheme: ResolvedTheme,
    onApplyTheme: (nextTheme: ResolvedTheme) => void,
  ) {
    this.overlayCanvas = overlayCanvas;
    this.toggleButton = toggleButton;
    this.onApplyTheme = onApplyTheme;
    this.icon = toggleButton ? new ThemeIcon(toggleButton) : null;
    this.icon?.set(initialTheme);
    this.reducedMotion = getReducedMotionQuery();
    this.overlayRenderer = InkOverlayRenderer.create(overlayCanvas);
    if (this.overlayRenderer) {
      this.overlayRenderer.resize(renderScale());
    }
  }

  syncTheme(theme: ResolvedTheme): void {
    if (this.activeTransition === null) {
      this.icon?.set(theme);
    }
  }

  toggle(point?: Point): void {
    if (this.destroyed) {
      return;
    }

    const current = currentDomTheme();
    const to = otherTheme(current);
    const isReduced = Boolean(this.reducedMotion?.matches);

    this.cancelActiveViewTransition();

    const doc = document as DocumentWithViewTransition;
    if (isReduced || !supportsViewTransition() || typeof doc.startViewTransition !== "function") {
      this.crossFade(to);
      return;
    }

    const root = document.documentElement;
    const center = point ?? this.toggleCenter();
    const viewport = {
      width: Math.max(1, root.clientWidth || window.innerWidth),
      height: Math.max(1, root.clientHeight || window.innerHeight),
    };
    const maxDist = farthestCorner(center, viewport);
    const seed: InkSeed = randomSeed();
    const chromeFrom = this.icon?.readChrome();
    const gen = ++this.transitionGen;

    root.classList.add("rs-vt-active", "rs-vt-instant");

    let vt: ViewTransitionLike;
    try {
      vt = doc.startViewTransition(() => {
        flushSync(() => {
          this.onApplyTheme(to);
        });
        this.overlayCanvas.classList.add("is-active");
        this.overlayRenderer?.resize(renderScale());
        this.overlayRenderer?.clear();
      });
    } catch {
      this.overlayCanvas.classList.remove("is-active");
      root.classList.remove("rs-vt-active", "rs-vt-instant");
      this.crossFade(to);
      return;
    }

    this.activeTransition = vt;

    void vt.ready
      .then(() => {
        if (this.destroyed || this.transitionGen !== gen) {
          return;
        }
        const keyframes = buildInkClipKeyframes(center, viewport, seed);
        const clipAnim = root.animate(
          { clipPath: keyframes },
          {
            duration: INK_PARAMS.duration * 1000,
            easing: "linear",
            pseudoElement: "::view-transition-new(root)",
            fill: "forwards",
          },
        );
        clipAnim.pause();
        this.activeClipAnim = clipAnim;

        this.state.progress = 0;
        this.state.time = 0;
        const drawOverlayFrame = () => {
          const radius = this.state.progress * maxDist * SPREAD.growth;
          const cleanup = computeCleanup(this.state.time, maxDist);
          this.overlayRenderer?.draw({
            to,
            center,
            radius,
            cleanup,
            time: this.state.time,
            seed,
          });
        };

        drawOverlayFrame();

        this.icon?.morphTo(to, {
          duration: INK_PARAMS.duration,
          ease: "power3.out",
          timeScale: INK_PARAMS.timeScale,
          chromeFrom,
          chromeDelay:
            inkArrivalFraction(center, maxDist, this.toggleCenter()) * INK_PARAMS.duration,
        });

        this.activeTween = gsap.to(this.state, {
          progress: 1,
          duration: INK_PARAMS.duration,
          ease: "power3.out",
          onUpdate: () => {
            if (this.destroyed || this.transitionGen !== gen) {
              return;
            }
            const tSec = this.activeTween?.time() ?? 0;
            this.state.time = tSec;
            clipAnim.currentTime = Math.min(INK_PARAMS.duration * 1000, tSec * 1000);
            drawOverlayFrame();
          },
          onComplete: () => {
            if (this.transitionGen === gen) {
              this.overlayRenderer?.clear();
              this.overlayCanvas.classList.remove("is-active");
              clipAnim.finish();
            }
          },
        });
        this.activeTween.timeScale(INK_PARAMS.timeScale);
      })
      .catch(() => {
        // Transition skipped by a newer toggle; cleanup handled in finally.
      });

    void vt.finished
      .catch(() => {
        // Ignore AbortError on interrupted transitions.
      })
      .finally(() => {
        if (this.transitionGen === gen) {
          this.activeTween?.kill();
          this.activeTween = null;
          this.activeClipAnim?.cancel();
          this.activeClipAnim = null;
          this.activeTransition = null;
          this.overlayRenderer?.clear();
          this.overlayCanvas.classList.remove("is-active");
          root.classList.remove("rs-vt-active", "rs-vt-instant");
        }
      });
  }

  destroy(): void {
    this.destroyed = true;
    this.transitionGen++;
    window.clearTimeout(this.cssFadeTimer);
    this.cancelActiveViewTransition();
    this.icon?.destroy();
    this.overlayRenderer?.destroy();
    this.overlayCanvas.classList.remove("is-active");
    this.overlayCanvas.remove();
    document.documentElement.classList.remove("theme-fade", "rs-vt-active", "rs-vt-instant");
  }

  private cancelActiveViewTransition(): void {
    this.activeTween?.kill();
    this.activeTween = null;
    this.activeClipAnim?.cancel();
    this.activeClipAnim = null;
    if (this.activeTransition) {
      try {
        this.activeTransition.skipTransition();
      } catch {
        // Ignore if already finished.
      }
      this.activeTransition = null;
    }
    this.overlayRenderer?.clear();
    this.overlayCanvas.classList.remove("is-active");
    document.documentElement.classList.remove("rs-vt-active", "rs-vt-instant");
  }

  private crossFade(to: ResolvedTheme): void {
    const root = document.documentElement;
    const motion = !this.reducedMotion?.matches;
    if (motion) {
      root.classList.add("theme-fade");
      root.style.setProperty("--theme-fade", `${CSS_FADE_S}s`);
    }
    this.onApplyTheme(to);
    if (motion) {
      this.icon?.morphTo(to, {
        duration: CSS_FADE_S * 1.5,
        ease: "power2.inOut",
        timeScale: 1,
      });
    } else {
      this.icon?.set(to);
    }
    window.clearTimeout(this.cssFadeTimer);
    this.cssFadeTimer = window.setTimeout(
      () => {
        root.classList.remove("theme-fade");
      },
      CSS_FADE_S * 1000 + 50,
    );
  }

  private toggleCenter(): Point {
    const r = this.toggleButton?.getBoundingClientRect();
    if (!r) {
      return { x: window.innerWidth / 2, y: window.innerHeight / 2 };
    }
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }
}
