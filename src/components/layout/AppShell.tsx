import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useLocation } from "react-router";
import { Footer } from "@/components/layout/Footer";
import { Header } from "@/components/layout/Header";
import { Sidebar } from "@/components/layout/Sidebar";
import { resolveTitleKeyForPath } from "@/config/routes";
import { ConnectivityStatusBar } from "@/features/offline/components/ConnectivityStatusBar";

interface AppShellProps {
  children: ReactNode;
}

export function AppShell({ children }: AppShellProps) {
  const { t, i18n } = useTranslation("common");
  const location = useLocation();
  const mainRef = useRef<HTMLElement>(null);
  const previousPathnameRef = useRef<string>(location.pathname);
  const [routeAnnouncement, setRouteAnnouncement] = useState("");

  const pageTitle = t(resolveTitleKeyForPath(location.pathname));

  useLayoutEffect(() => {
    document.title = pageTitle;
  }, [i18n.resolvedLanguage, pageTitle]);

  useEffect(() => {
    if (previousPathnameRef.current !== location.pathname) {
      previousPathnameRef.current = location.pathname;
      setRouteAnnouncement(pageTitle);
      if (mainRef.current && typeof mainRef.current.focus === "function") {
        mainRef.current.focus({ preventScroll: true });
      }
      if (
        typeof window !== "undefined" &&
        typeof window.scrollTo === "function" &&
        !navigator.userAgent.toLowerCase().includes("jsdom")
      ) {
        window.scrollTo({ top: 0, left: 0 });
      }
    }
  }, [location.pathname, pageTitle]);

  return (
    <div className="flex min-h-screen flex-col bg-page text-foreground">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-[6px] focus:bg-primary focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-primary-foreground"
      >
        {t("app.skipToContent")}
      </a>

      <div aria-live="polite" className="sr-only">
        {routeAnnouncement}
      </div>

      <Header />
      <ConnectivityStatusBar />

      <div className="flex flex-1">
        <Sidebar />
        <div className="flex min-w-0 flex-1 flex-col">
          <main id="main-content" ref={mainRef} tabIndex={-1} className="flex-1 focus:outline-none">
            {children}
          </main>
          <Footer />
        </div>
      </div>
    </div>
  );
}
