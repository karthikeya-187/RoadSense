import { Menu, X } from "lucide-react";
import { Dialog } from "radix-ui";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { RoadSenseMark } from "@/assets/RoadSenseMark";
import { ROUTE_PATHS } from "@/config/routes";
import { LANDING_CHAPTER_ANCHORS } from "@/features/landing/config/landingConfig";
import { LanguageSwitcher } from "@/features/language/LanguageSwitcher";

interface LandingHeaderProps {
  onNavigateChapter?: (chapterId: string) => void;
}

export function LandingHeader({ onNavigateChapter }: LandingHeaderProps) {
  const { t } = useTranslation("common");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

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

  return (
    <header className="rs-landing-header">
      <div className="mx-auto flex h-16 w-full max-w-screen-2xl items-center justify-between gap-2 px-3 sm:gap-3 sm:px-6 lg:px-10">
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

        {/* Desktop navigation links outside liquid glass container */}
        <div className="hidden items-center gap-6 lg:flex">
          <nav aria-label={t("nav.primaryAriaLabel")} className="flex items-center gap-6">
            <a
              href={`#${LANDING_CHAPTER_ANCHORS.about}`}
              onClick={(e) => handleAnchorClick(e, LANDING_CHAPTER_ANCHORS.about)}
              className="rs-landing-nav-link"
            >
              {t("landing.nav.about")}
            </a>
            <a
              href={`#${LANDING_CHAPTER_ANCHORS.howItWorks}`}
              onClick={(e) => handleAnchorClick(e, LANDING_CHAPTER_ANCHORS.howItWorks)}
              className="rs-landing-nav-link"
            >
              {t("landing.nav.howItWorks")}
            </a>
            <Link to={ROUTE_PATHS.map} className="rs-landing-nav-link">
              {t("landing.nav.map")}
            </Link>
          </nav>

          <div className="h-4 w-px bg-[#26262E]" aria-hidden="true" />

          <LanguageSwitcher />
        </div>

        {/* Persistent account actions across all breakpoints + responsive mobile drawer */}
        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
          <nav
            aria-label={t("nav.accountAriaLabel")}
            className="flex items-center gap-1.5 sm:gap-2.5"
          >
            <Link to={ROUTE_PATHS.login} className="rs-landing-btn-ghost whitespace-nowrap">
              {t("routes.login.label")}
            </Link>
            <Link to={ROUTE_PATHS.register} className="rs-landing-btn-primary whitespace-nowrap">
              {t("routes.register.label")}
            </Link>
          </nav>

          <Dialog.Root open={mobileMenuOpen} onOpenChange={setMobileMenuOpen}>
            <Dialog.Trigger asChild>
              <button
                type="button"
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[4px] border border-[#26262E] bg-[#0B0B0F] text-[#F2EFE8] hover:border-[#A1A1AA] sm:min-h-9 sm:min-w-9 lg:hidden"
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
                      className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-[4px] border border-[#26262E] bg-[#121218] text-[#F2EFE8]"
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
                    className="rs-landing-btn-ghost w-full justify-center text-center"
                  >
                    {t("routes.login.label")}
                  </Link>
                  <Link
                    to={ROUTE_PATHS.register}
                    onClick={() => setMobileMenuOpen(false)}
                    className="rs-landing-btn-primary w-full justify-center text-center"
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
