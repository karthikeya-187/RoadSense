import { lazy, Suspense } from "react";
import { useTranslation } from "react-i18next";
import { Route, Routes, useLocation } from "react-router";
import { AppShell } from "@/components/layout/AppShell";
import { RouteErrorBoundary } from "@/components/layout/RouteErrorBoundary";
import { LoadingIndicator } from "@/components/ui/LoadingIndicator";
import { PLANNED_PUBLIC_ROUTES, ROUTE_PATHS } from "@/config/routes";
import { ProtectedRoute } from "@/features/auth/components/ProtectedRoute";
import { useOptionalAuth } from "@/features/auth/hooks/useAuth";
import { HomePage } from "@/pages/HomePage";
import { NotFoundPage } from "@/pages/NotFoundPage";

const LandingPage = lazy(() =>
  import("@/pages/LandingPage").then((m) => ({ default: m.LandingPage })),
);
const AboutPage = lazy(() => import("@/pages/AboutPage").then((m) => ({ default: m.AboutPage })));
const GuidePage = lazy(() => import("@/pages/GuidePage").then((m) => ({ default: m.GuidePage })));
const HazardMapPage = lazy(() =>
  import("@/pages/HazardMapPage").then((m) => ({ default: m.HazardMapPage })),
);
const HazardDetailPage = lazy(() =>
  import("@/pages/HazardDetailPage").then((m) => ({ default: m.HazardDetailPage })),
);
const RepairsPage = lazy(() =>
  import("@/pages/RepairsPage").then((m) => ({ default: m.RepairsPage })),
);
const AnalyticsPage = lazy(() =>
  import("@/pages/AnalyticsPage").then((m) => ({ default: m.AnalyticsPage })),
);
const RepairHazardPage = lazy(() =>
  import("@/pages/RepairHazardPage").then((m) => ({ default: m.RepairHazardPage })),
);
const ReportHazardPage = lazy(() =>
  import("@/pages/ReportHazardPage").then((m) => ({ default: m.ReportHazardPage })),
);
const AnonymousReportPage = lazy(() =>
  import("@/pages/AnonymousReportPage").then((m) => ({ default: m.AnonymousReportPage })),
);
const MyReportsPage = lazy(() =>
  import("@/pages/MyReportsPage").then((m) => ({ default: m.MyReportsPage })),
);
const MyReportDetailPage = lazy(() =>
  import("@/pages/MyReportDetailPage").then((m) => ({ default: m.MyReportDetailPage })),
);
const FeatureUnavailablePage = lazy(() =>
  import("@/pages/FeatureUnavailablePage").then((m) => ({ default: m.FeatureUnavailablePage })),
);
const LoginPage = lazy(() => import("@/pages/LoginPage").then((m) => ({ default: m.LoginPage })));
const RegisterPage = lazy(() =>
  import("@/pages/RegisterPage").then((m) => ({ default: m.RegisterPage })),
);
const VerifyEmailPage = lazy(() =>
  import("@/pages/VerifyEmailPage").then((m) => ({ default: m.VerifyEmailPage })),
);
const AuthCallbackPage = lazy(() =>
  import("@/pages/AuthCallbackPage").then((m) => ({ default: m.AuthCallbackPage })),
);
const ForgotPasswordPage = lazy(() =>
  import("@/pages/ForgotPasswordPage").then((m) => ({ default: m.ForgotPasswordPage })),
);
const ResetPasswordPage = lazy(() =>
  import("@/pages/ResetPasswordPage").then((m) => ({ default: m.ResetPasswordPage })),
);
const AccountPage = lazy(() =>
  import("@/pages/AccountPage").then((m) => ({ default: m.AccountPage })),
);
const PrivacyPolicyPage = lazy(() =>
  import("@/pages/PrivacyPolicyPage").then((m) => ({ default: m.PrivacyPolicyPage })),
);
const TermsPage = lazy(() => import("@/pages/TermsPage").then((m) => ({ default: m.TermsPage })));
const CommunityGuidelinesPage = lazy(() =>
  import("@/pages/CommunityGuidelinesPage").then((m) => ({ default: m.CommunityGuidelinesPage })),
);

const DevAuthMatrixPage = import.meta.env.DEV
  ? lazy(() => import("@/dev/DevAuthMatrixPage").then((m) => ({ default: m.DevAuthMatrixPage })))
  : null;
const DevReportingPreviewPage = import.meta.env.DEV
  ? lazy(() =>
      import("@/dev/DevReportingPreviewPage").then((m) => ({ default: m.DevReportingPreviewPage })),
    )
  : null;
const DevMyReportsPreviewPage = import.meta.env.DEV
  ? lazy(() =>
      import("@/dev/DevReportingPreviewPage").then((m) => ({ default: m.DevMyReportsPreviewPage })),
    )
  : null;

export function AppRoutes() {
  const { t } = useTranslation("common");
  const location = useLocation();
  const auth = useOptionalAuth();
  const status = auth?.status ?? "unauthenticated";
  const normalizedPath =
    location.pathname.length > 1 ? location.pathname.replace(/\/+$/, "") : location.pathname;
  const isRootRoute = normalizedPath === ROUTE_PATHS.home;
  const isAuthCinemaRoute =
    normalizedPath === ROUTE_PATHS.login || normalizedPath === ROUTE_PATHS.register;

  if (isRootRoute && status === "initializing") {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#0B0B0F] px-4 text-[#F2EFE8]">
        <LoadingIndicator label={t("common.loading")} />
      </div>
    );
  }

  if (isRootRoute && status !== "authenticated" && status !== "password_recovery") {
    return (
      <RouteErrorBoundary resetKey={location.pathname}>
        <Suspense
          fallback={
            <div className="flex min-h-screen items-center justify-center bg-[#0B0B0F] px-4 text-[#F2EFE8]">
              <LoadingIndicator label={t("common.loading")} />
            </div>
          }
        >
          <LandingPage />
        </Suspense>
      </RouteErrorBoundary>
    );
  }

  if (isAuthCinemaRoute) {
    return (
      <RouteErrorBoundary resetKey={location.pathname}>
        <Suspense
          fallback={
            <div className="flex min-h-screen items-center justify-center bg-[#0B0B0F] px-4 text-[#F2EFE8]">
              <LoadingIndicator label={t("common.loading")} />
            </div>
          }
        >
          <Routes>
            <Route path={ROUTE_PATHS.login} element={<LoginPage />} />
            <Route path={ROUTE_PATHS.register} element={<RegisterPage />} />
          </Routes>
        </Suspense>
      </RouteErrorBoundary>
    );
  }

  return (
    <AppShell>
      <RouteErrorBoundary resetKey={location.pathname}>
        <Suspense
          fallback={
            <div className="mx-auto w-full max-w-6xl px-4 py-12 sm:px-6">
              <LoadingIndicator label={t("common.loading")} />
            </div>
          }
        >
          <Routes>
            <Route path={ROUTE_PATHS.home} element={<HomePage />} />
            <Route path={ROUTE_PATHS.about} element={<AboutPage />} />
            <Route path={ROUTE_PATHS.guide} element={<GuidePage />} />
            <Route path={ROUTE_PATHS.map} element={<HazardMapPage />} />
            <Route path={ROUTE_PATHS.hazardDetail} element={<HazardDetailPage />} />
            <Route path={ROUTE_PATHS.repairs} element={<RepairsPage />} />
            <Route path={ROUTE_PATHS.analytics} element={<AnalyticsPage />} />
            <Route path={ROUTE_PATHS.reportAnonymous} element={<AnonymousReportPage />} />
            <Route
              path={ROUTE_PATHS.repairHazard}
              element={
                <ProtectedRoute>
                  <RepairHazardPage />
                </ProtectedRoute>
              }
            />
            <Route
              path={ROUTE_PATHS.report}
              element={
                <ProtectedRoute>
                  <ReportHazardPage />
                </ProtectedRoute>
              }
            />
            <Route
              path={ROUTE_PATHS.myReports}
              element={
                <ProtectedRoute>
                  <MyReportsPage />
                </ProtectedRoute>
              }
            />
            <Route
              path={ROUTE_PATHS.myReportDetail}
              element={
                <ProtectedRoute>
                  <MyReportDetailPage />
                </ProtectedRoute>
              }
            />
            <Route path={ROUTE_PATHS.login} element={<LoginPage />} />
            <Route path={ROUTE_PATHS.register} element={<RegisterPage />} />
            <Route path={ROUTE_PATHS.verifyEmail} element={<VerifyEmailPage />} />
            <Route path={ROUTE_PATHS.authCallback} element={<AuthCallbackPage />} />
            <Route path={ROUTE_PATHS.forgotPassword} element={<ForgotPasswordPage />} />
            <Route path={ROUTE_PATHS.resetPassword} element={<ResetPasswordPage />} />
            <Route
              path={ROUTE_PATHS.account}
              element={
                <ProtectedRoute>
                  <AccountPage />
                </ProtectedRoute>
              }
            />
            {DevAuthMatrixPage ? (
              <Route path="/dev/auth-matrix" element={<DevAuthMatrixPage />} />
            ) : null}
            {DevReportingPreviewPage ? (
              <Route path="/dev/reporting-preview" element={<DevReportingPreviewPage />} />
            ) : null}
            {DevMyReportsPreviewPage ? (
              <Route path="/dev/my-reports-preview" element={<DevMyReportsPreviewPage />} />
            ) : null}
            <Route path={ROUTE_PATHS.privacy} element={<PrivacyPolicyPage />} />
            <Route path={ROUTE_PATHS.terms} element={<TermsPage />} />
            <Route path={ROUTE_PATHS.communityGuidelines} element={<CommunityGuidelinesPage />} />
            {PLANNED_PUBLIC_ROUTES.map((route) => (
              <Route
                key={route.id}
                path={route.path}
                element={<FeatureUnavailablePage route={route} />}
              />
            ))}
            <Route path="*" element={<NotFoundPage />} />
          </Routes>
        </Suspense>
      </RouteErrorBoundary>
    </AppShell>
  );
}
