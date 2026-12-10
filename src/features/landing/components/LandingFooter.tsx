import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { RoadSenseMark } from "@/assets/RoadSenseMark";
import { ROUTE_PATHS } from "@/config/routes";
import { LANDING_CHAPTER_ANCHORS } from "@/features/landing/config/landingConfig";

interface LandingFooterProps {
  onNavigateChapter?: (chapterId: string) => void;
  isVideoPaused?: boolean;
  onToggleVideo?: () => void;
}

export function LandingFooter({
  onNavigateChapter,
  isVideoPaused = false,
  onToggleVideo,
}: LandingFooterProps) {
  const { t } = useTranslation("common");

  const handleAnchorClick = (event: React.MouseEvent<HTMLAnchorElement>, chapterId: string) => {
    event.preventDefault();
    if (onNavigateChapter) {
      onNavigateChapter(chapterId);
      return;
    }
    const target = document.getElementById(chapterId);
    target?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <footer className="border-t border-[#26262E] bg-[#0B0B0F] py-14 text-sm text-[#A1A1AA]">
      <div className="mx-auto flex w-full max-w-screen-2xl flex-col gap-8 px-4 sm:px-6 lg:flex-row lg:items-start lg:justify-between lg:px-10">
        <div className="space-y-3">
          <div className="inline-flex items-center gap-2.5 text-[#F2EFE8]">
            <RoadSenseMark className="h-6 w-6 shrink-0" />
            <span className="rs-landing-wordmark text-base">{t("app.brand")}</span>
          </div>
          <p className="max-w-xl text-xs leading-relaxed text-[#A1A1AA]">
            {t("landing.footer.disclaimer")}
          </p>
          <p className="max-w-xl text-xs leading-relaxed text-[#A1A1AA]">
            {t("landing.footer.preLaunchStatus")}
          </p>
        </div>

        <nav
          aria-label={t("nav.footerAriaLabel")}
          className="flex flex-wrap items-center gap-x-6 gap-y-3"
        >
          <a
            href={`#${LANDING_CHAPTER_ANCHORS.about}`}
            onClick={(e) => handleAnchorClick(e, LANDING_CHAPTER_ANCHORS.about)}
            className="text-xs text-[#A1A1AA] hover:text-[#F2EFE8]"
          >
            {t("landing.nav.about")}
          </a>
          <a
            href={`#${LANDING_CHAPTER_ANCHORS.howItWorks}`}
            onClick={(e) => handleAnchorClick(e, LANDING_CHAPTER_ANCHORS.howItWorks)}
            className="text-xs text-[#A1A1AA] hover:text-[#F2EFE8]"
          >
            {t("landing.nav.howItWorks")}
          </a>
          <Link to={ROUTE_PATHS.map} className="text-xs text-[#A1A1AA] hover:text-[#F2EFE8]">
            {t("landing.nav.map")}
          </Link>
          <Link to={ROUTE_PATHS.privacy} className="text-xs text-[#A1A1AA] hover:text-[#F2EFE8]">
            {t("routes.privacy.label")}
          </Link>
          <Link to={ROUTE_PATHS.terms} className="text-xs text-[#A1A1AA] hover:text-[#F2EFE8]">
            {t("routes.terms.label")}
          </Link>
          <Link
            to={ROUTE_PATHS.communityGuidelines}
            className="text-xs text-[#A1A1AA] hover:text-[#F2EFE8]"
          >
            {t("routes.communityGuidelines.label")}
          </Link>
          {onToggleVideo ? (
            <button
              type="button"
              onClick={onToggleVideo}
              aria-pressed={isVideoPaused}
              aria-label={
                isVideoPaused ? t("landing.controls.playVideo") : t("landing.controls.pauseVideo")
              }
              className="text-xs text-[#A1A1AA] underline-offset-4 hover:text-[#F2EFE8] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FF681F]"
            >
              {isVideoPaused ? t("landing.controls.playVideo") : t("landing.controls.pauseVideo")}
            </button>
          ) : null}
        </nav>
      </div>
    </footer>
  );
}
