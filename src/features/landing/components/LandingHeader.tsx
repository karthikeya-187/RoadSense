import { Menu, X } from "lucide-react";
import { Dialog } from "radix-ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { RoadSenseMark } from "@/assets/RoadSenseMark";
import { ROUTE_PATHS } from "@/config/routes";
import { LANDING_CHAPTER_ANCHORS } from "@/features/landing/config/landingConfig";
import {
  canTrackLiquidGlassPointer,
  resetLiquidGlassPointerLight,
  syncLiquidGlassPointerLight,
} from "@/features/landing/utils/liquidGlassPointer";
import { LanguageSwitcher } from "@/features/language/LanguageSwitcher";

export type LandingActiveChapter =
  "intro" | "about" | "howItWorks" | "community" | "mapPreview" | null;

interface LandingHeaderProps {
  onNavigateChapter?: (chapterId: string) => void;
  activeChapter?: LandingActiveChapter;
}

export function LandingHeader({ onNavigateChapter, activeChapter = null }: LandingHeaderProps) {
  const { t } = useTranslation("common");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const headerRef = useRef<HTMLElement | null>(null);
  const cursorRafRef = useRef(0);

  useEffect(() => {
    const handleResize = () => {
      if (window.innerWidth >= 1024) {
        setMobileMenuOpen(false);
      }
    };
    window.addEventListener("resize", handleResize);
    return () => {
      window.removeEventListener("resize", handleResize);
    };
  }, []);

  useEffect(() => {
    return () => {
      if (cursorRafRef.current) {
        window.cancelAnimationFrame(cursorRafRef.current);
      }
    };
  }, []);

  const handleHeaderPointerMove = useCallback((event: React.PointerEvent<HTMLElement>) => {
    if (!canTrackLiquidGlassPointer() || event.pointerType === "touch") {
      return;
    }
    const { clientX, clientY } = event;
    if (cursorRafRef.current) {
      window.cancelAnimationFrame(cursorRafRef.current);
    }
    cursorRafRef.current = window.requestAnimationFrame(() => {
      cursorRafRef.current = 0;
      syncLiquidGlassPointerLight(headerRef.current, clientX, clientY);
    });
  }, []);

  const handleHeaderPointerLeave = useCallback(() => {
    if (cursorRafRef.current) {
      window.cancelAnimationFrame(cursorRafRef.current);
      cursorRafRef.current = 0;
    }
    resetLiquidGlassPointerLight(headerRef.current);
  }, []);

  const handleAnchorClick = (event: React.MouseEvent<HTMLAnchorElement>, chapterId: string) => {
    event.preventDefault();
    setMobileMenuOpen(false);
    if (onNavigateChapter) {
      onNavigateChapter(chapterId);
      return;
    }
    const target = document.getElementById(chapterId);
    target?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const isAboutActive = activeChapter === "about";
  const isHowActive = activeChapter === "howItWorks" || activeChapter === "community";
  const isMapActive = activeChapter === "mapPreview";

  return (
    <header
      ref={headerRef}
      onPointerMove={handleHeaderPointerMove}
      onPointerLeave={handleHeaderPointerLeave}
      className="rs-landing-header"
    >
      <div className="rs-landing-header-inner mx-auto flex h-16 w-full max-w-screen-2xl items-center justify-between gap-2 px-3 sm:gap-3 sm:px-5 lg:px-8">
        <Link
          to={ROUTE_PATHS.home}
          onClick={() => {
            if (typeof window !== "undefined") {
              window.scrollTo({ top: 0, behavior: "smooth" });
            }
          }}
          className="rs-landing-brand-link inline-flex min-w-0 items-center gap-1.5 text-[#F2EFE8] transition-opacity hover:opacity-90 sm:gap-2.5 lg:shrink-0"
        >
          <RoadSenseMark className="rs-landing-brand-mark h-6 w-6 shrink-0 sm:h-7 sm:w-7" />
          <span className="rs-landing-wordmark truncate">{t("app.brand")}</span>
        </Link>

        {/* Dark Velvet Crystal Liquid Glass cluster + language capsule outside video stage */}
        <div className="hidden items-center gap-2.5 lg:flex xl:gap-3.5">
          <nav
            aria-label={t("nav.primaryAriaLabel")}
            className="rs-lg-surface rs-lg-surface--cluster rs-nav-glass-cluster"
          >
            <a
              href={`#${LANDING_CHAPTER_ANCHORS.about}`}
              onClick={(e) => handleAnchorClick(e, LANDING_CHAPTER_ANCHORS.about)}
              aria-current={isAboutActive ? "location" : undefined}
              className={`rs-nav-glass-item ${isAboutActive ? "is-active" : ""}`}
            >
              <span>{t("landing.nav.about")}</span>
            </a>
            <a
              href={`#${LANDING_CHAPTER_ANCHORS.howItWorks}`}
              onClick={(e) => handleAnchorClick(e, LANDING_CHAPTER_ANCHORS.howItWorks)}
              aria-current={isHowActive ? "location" : undefined}
              className={`rs-nav-glass-item ${isHowActive ? "is-active" : ""}`}
            >
              <span>{t("landing.nav.howItWorks")}</span>
            </a>
            <a
              href={`#${LANDING_CHAPTER_ANCHORS.mapPreview}`}
              onClick={(e) => handleAnchorClick(e, LANDING_CHAPTER_ANCHORS.mapPreview)}
              aria-current={isMapActive ? "location" : undefined}
              className={`rs-nav-glass-item ${isMapActive ? "is-active" : ""}`}
            >
              <span>{t("landing.nav.map")}</span>
            </a>
          </nav>

          <div className="rs-lg-surface rs-nav-glass-lang">
            <LanguageSwitcher />
          </div>
        </div>

        {/* Dark Sign In + Ignite Orange Create Account liquid glass buttons */}
        <div className="rs-landing-header-actions flex shrink-0 items-center gap-1.5 sm:gap-2">
          <nav
            aria-label={t("nav.accountAriaLabel")}
            className="rs-landing-header-account-nav flex items-center gap-1.5 sm:gap-2.5"
          >
            <Link
              to={ROUTE_PATHS.login}
              className="rs-lg-surface rs-lg-surface--interactive rs-nav-glass-btn whitespace-nowrap"
            >
              <span>{t("routes.login.label")}</span>
            </Link>
            <Link
              to={ROUTE_PATHS.register}
              className="rs-lg-surface rs-lg-surface--interactive rs-lg-surface--orange rs-nav-glass-btn rs-nav-glass-btn--primary whitespace-nowrap"
            >
              <span>{t("routes.register.label")}</span>
            </Link>
          </nav>

          <Dialog.Root open={mobileMenuOpen} onOpenChange={setMobileMenuOpen}>
            <Dialog.Trigger asChild>
              <button
                type="button"
                className="rs-lg-surface rs-lg-surface--interactive rs-nav-glass-icon-btn lg:hidden"
                aria-label={t("nav.openMenuAria")}
              >
                <Menu className="h-4 w-4" aria-hidden="true" />
              </button>
            </Dialog.Trigger>

            <Dialog.Portal>
              <Dialog.Overlay className="fixed inset-0 z-50 bg-[#0B0B0F]/85" />
              <Dialog.Content className="rs-landing-drawer fixed inset-y-0 right-0 z-50 flex w-full max-w-xs flex-col border-l border-[#26262E] bg-[#0B0B0F] p-5 text-[#F2EFE8] focus:outline-none">
                <div className="flex items-center justify-between border-b border-[#26262E] pb-4">
                  <Dialog.Title className="text-sm font-semibold tracking-wide text-[#F2EFE8] uppercase">
                    {t("app.brand")}
                  </Dialog.Title>
                  <Dialog.Close asChild>
                    <button
                      type="button"
                      className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-full border border-[#26262E] bg-[#121218] text-[#F2EFE8]"
                      aria-label={t("nav.closeMenuAria")}
                    >
                      <X className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </Dialog.Close>
                </div>

                <Dialog.Description className="sr-only">
                  {t("landing.nav.mobileDrawerDescription")}
                </Dialog.Description>

                <nav aria-label={t("nav.mobileAriaLabel")} className="flex flex-col gap-1 py-5">
                  <a
                    href={`#${LANDING_CHAPTER_ANCHORS.about}`}
                    onClick={(e) => handleAnchorClick(e, LANDING_CHAPTER_ANCHORS.about)}
                    className="border-b border-[#26262E] py-3 text-base font-medium text-[#F2EFE8]"
                  >
                    {t("landing.nav.about")}
                  </a>
                  <a
                    href={`#${LANDING_CHAPTER_ANCHORS.howItWorks}`}
                    onClick={(e) => handleAnchorClick(e, LANDING_CHAPTER_ANCHORS.howItWorks)}
                    className="border-b border-[#26262E] py-3 text-base font-medium text-[#F2EFE8]"
                  >
                    {t("landing.nav.howItWorks")}
                  </a>
                  <a
                    href={`#${LANDING_CHAPTER_ANCHORS.mapPreview}`}
                    onClick={(e) => handleAnchorClick(e, LANDING_CHAPTER_ANCHORS.mapPreview)}
                    className="border-b border-[#26262E] py-3 text-base font-medium text-[#F2EFE8]"
                  >
                    {t("landing.nav.map")}
                  </a>
                </nav>

                <div className="mt-2 border-b border-[#26262E] pb-5">
                  <LanguageSwitcher />
                </div>

                <div className="mt-auto flex flex-col gap-2.5 pt-5">
                  <Link
                    to={ROUTE_PATHS.login}
                    onClick={() => setMobileMenuOpen(false)}
                    className="rs-lg-surface rs-lg-surface--interactive rs-nav-glass-btn w-full justify-center text-center"
                  >
                    <span>{t("routes.login.label")}</span>
                  </Link>
                  <Link
                    to={ROUTE_PATHS.register}
                    onClick={() => setMobileMenuOpen(false)}
                    className="rs-lg-surface rs-lg-surface--interactive rs-lg-surface--orange rs-nav-glass-btn rs-nav-glass-btn--primary w-full justify-center text-center"
                  >
                    <span>{t("routes.register.label")}</span>
                  </Link>
                </div>
              </Dialog.Content>
            </Dialog.Portal>
          </Dialog.Root>
        </div>
      </div>
    </header>
  );
}
