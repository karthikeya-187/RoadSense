import { Menu, X } from "lucide-react";
import { Dialog } from "radix-ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { RoadSenseMark } from "@/assets/RoadSenseMark";
import { ROUTE_PATHS } from "@/config/routes";
import {
  LANDING_CHAPTER_ANCHORS,
  VELVET_GLASS_CONFIG,
} from "@/features/landing/config/landingConfig";
import { LanguageSwitcher } from "@/features/language/LanguageSwitcher";

export type LandingActiveChapter = "intro" | "about" | "howItWorks" | "community" | null;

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
    if (!VELVET_GLASS_CONFIG.followCursorLight || event.pointerType === "touch") {
      return;
    }
    const header = headerRef.current;
    if (!header) {
      return;
    }
    const { clientX, clientY } = event;
    if (cursorRafRef.current) {
      window.cancelAnimationFrame(cursorRafRef.current);
    }
    cursorRafRef.current = window.requestAnimationFrame(() => {
      cursorRafRef.current = 0;
      const surfaces = header.querySelectorAll<HTMLElement>(".rs-nav-glass-surface");
      surfaces.forEach((surface) => {
        const rect = surface.getBoundingClientRect();
        if (rect.width < 2 || rect.height < 2) {
          return;
        }
        const lx = Math.max(-24, Math.min(rect.width + 24, clientX - rect.left));
        const ly = Math.max(-16, Math.min(rect.height + 16, clientY - rect.top));
        surface.style.setProperty("--lg-lx", `${lx.toFixed(1)}px`);
        surface.style.setProperty("--lg-ly", `${ly.toFixed(1)}px`);
      });
    });
  }, []);

  const handleHeaderPointerLeave = useCallback(() => {
    const header = headerRef.current;
    if (!header) {
      return;
    }
    if (cursorRafRef.current) {
      window.cancelAnimationFrame(cursorRafRef.current);
      cursorRafRef.current = 0;
    }
    const surfaces = header.querySelectorAll<HTMLElement>(".rs-nav-glass-surface");
    surfaces.forEach((surface) => {
      surface.style.removeProperty("--lg-lx");
      surface.style.removeProperty("--lg-ly");
    });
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

  return (
    <header
      ref={headerRef}
      onPointerMove={handleHeaderPointerMove}
      onPointerLeave={handleHeaderPointerLeave}
      className="rs-landing-header"
    >
      <div className="mx-auto flex h-16 w-full max-w-screen-2xl items-center justify-between gap-2 px-3 sm:gap-3 sm:px-5 lg:px-8">
        <Link
          to={ROUTE_PATHS.home}
          onClick={() => {
            if (typeof window !== "undefined") {
              window.scrollTo({ top: 0, behavior: "smooth" });
            }
          }}
          className="inline-flex shrink-0 items-center gap-1.5 text-[#F2EFE8] transition-opacity hover:opacity-90 sm:gap-2.5"
        >
          <RoadSenseMark className="h-6 w-6 shrink-0 sm:h-7 sm:w-7" />
          <span className="rs-landing-wordmark">{t("app.brand")}</span>
        </Link>

        {/* Blue Liquid Glass navigation cluster + language capsule outside video stage */}
        <div className="hidden items-center gap-2.5 lg:flex xl:gap-3.5">
          <nav
            aria-label={t("nav.primaryAriaLabel")}
            className="rs-nav-glass-surface rs-nav-glass-cluster"
          >
            <a
              href={`#${LANDING_CHAPTER_ANCHORS.about}`}
              onClick={(e) => handleAnchorClick(e, LANDING_CHAPTER_ANCHORS.about)}
              aria-current={isAboutActive ? "location" : undefined}
              className={`rs-nav-glass-item ${isAboutActive ? "is-active" : ""}`}
            >
              {t("landing.nav.about")}
            </a>
            <a
              href={`#${LANDING_CHAPTER_ANCHORS.howItWorks}`}
              onClick={(e) => handleAnchorClick(e, LANDING_CHAPTER_ANCHORS.howItWorks)}
              aria-current={isHowActive ? "location" : undefined}
              className={`rs-nav-glass-item ${isHowActive ? "is-active" : ""}`}
            >
              {t("landing.nav.howItWorks")}
            </a>
            <Link to={ROUTE_PATHS.map} className="rs-nav-glass-item">
              {t("landing.nav.map")}
            </Link>
          </nav>

          <div className="rs-nav-glass-surface rs-nav-glass-lang">
            <LanguageSwitcher />
          </div>
        </div>

        {/* Blue Liquid Glass Sign In / Create Account buttons + circular mobile trigger */}
        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
          <nav
            aria-label={t("nav.accountAriaLabel")}
            className="flex items-center gap-1.5 sm:gap-2.5"
          >
            <Link
              to={ROUTE_PATHS.login}
              className="rs-nav-glass-surface rs-nav-glass-btn whitespace-nowrap"
            >
              {t("routes.login.label")}
            </Link>
            <Link
              to={ROUTE_PATHS.register}
              className="rs-nav-glass-surface rs-nav-glass-btn rs-nav-glass-btn--primary whitespace-nowrap"
            >
              {t("routes.register.label")}
            </Link>
          </nav>

          <Dialog.Root open={mobileMenuOpen} onOpenChange={setMobileMenuOpen}>
            <Dialog.Trigger asChild>
              <button
                type="button"
                className="rs-nav-glass-surface rs-nav-glass-icon-btn lg:hidden"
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
                      className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-full border border-[#3B82F6]/30 bg-[#0A1842] text-[#F2EFE8]"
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
                  <Link
                    to={ROUTE_PATHS.map}
                    onClick={() => setMobileMenuOpen(false)}
                    className="border-b border-[#26262E] py-3 text-base font-medium text-[#F2EFE8]"
                  >
                    {t("landing.nav.map")}
                  </Link>
                </nav>

                <div className="mt-2 border-b border-[#26262E] pb-5">
                  <LanguageSwitcher />
                </div>

                <div className="mt-auto flex flex-col gap-2.5 pt-5">
                  <Link
                    to={ROUTE_PATHS.login}
                    onClick={() => setMobileMenuOpen(false)}
                    className="rs-nav-glass-surface rs-nav-glass-btn w-full justify-center text-center"
                  >
                    {t("routes.login.label")}
                  </Link>
                  <Link
                    to={ROUTE_PATHS.register}
                    onClick={() => setMobileMenuOpen(false)}
                    className="rs-nav-glass-surface rs-nav-glass-btn rs-nav-glass-btn--primary w-full justify-center text-center"
                  >
                    {t("routes.register.label")}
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
