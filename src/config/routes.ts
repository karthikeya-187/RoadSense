import {
  AlertTriangle,
  BarChart3,
  BookOpen,
  FileText,
  Home,
  Info,
  KeyRound,
  Lock,
  MailCheck,
  Map,
  ShieldCheck,
  UserCheck,
  UserPlus,
  Wrench,
  type LucideIcon,
} from "lucide-react";

export type RouteId =
  | "home"
  | "about"
  | "guide"
  | "map"
  | "report"
  | "reportAnonymous"
  | "hazardDetail"
  | "repairHazard"
  | "repairs"
  | "analytics"
  | "myReports"
  | "myReportDetail"
  | "login"
  | "register"
  | "verifyEmail"
  | "authCallback"
  | "forgotPassword"
  | "resetPassword"
  | "account"
  | "privacy"
  | "terms"
  | "communityGuidelines";

export type RouteStatus = "available" | "planned";
export type RouteAccessLevel = "public" | "authenticated";
export type RouteNavGroup = "primary" | "upcoming" | "auth_guest" | "auth_user" | "hidden";

export interface AppRouteConfig {
  id: RouteId;
  path: string;
  labelKey: string;
  titleKey: string;
  descriptionKey: string;
  status: RouteStatus;
  plannedPhase: number | null;
  accessLevel: RouteAccessLevel;
  navGroup: RouteNavGroup;
  icon: LucideIcon;
}

export const ROUTE_PATHS = {
  home: "/",
  about: "/about",
  guide: "/guide",
  map: "/map",
  report: "/report",
  reportAnonymous: "/report-anonymous",
  hazardDetail: "/hazards/:hazardId",
  repairHazard: "/hazards/:hazardId/repair",
  repairs: "/repairs",
  analytics: "/analytics",
  myReports: "/my-reports",
  myReportDetail: "/my-reports/:reportId",
  login: "/login",
  register: "/register",
  verifyEmail: "/verify-email",
  authCallback: "/auth/callback",
  forgotPassword: "/forgot-password",
  resetPassword: "/reset-password",
  account: "/account",
  privacy: "/privacy",
  terms: "/terms",
  communityGuidelines: "/community-guidelines",
} as const satisfies Record<RouteId, string>;

export const APP_ROUTES: readonly AppRouteConfig[] = [
  {
    id: "home",
    path: ROUTE_PATHS.home,
    labelKey: "routes.home.label",
    titleKey: "routes.home.title",
    descriptionKey: "routes.home.description",
    status: "available",
    plannedPhase: 2,
    accessLevel: "public",
    navGroup: "primary",
    icon: Home,
  },
  {
    id: "about",
    path: ROUTE_PATHS.about,
    labelKey: "routes.about.label",
    titleKey: "routes.about.title",
    descriptionKey: "routes.about.description",
    status: "available",
    plannedPhase: 2,
    accessLevel: "public",
    navGroup: "primary",
    icon: Info,
  },
  {
    id: "guide",
    path: ROUTE_PATHS.guide,
    labelKey: "routes.guide.label",
    titleKey: "routes.guide.title",
    descriptionKey: "routes.guide.description",
    status: "available",
    plannedPhase: 2,
    accessLevel: "public",
    navGroup: "primary",
    icon: BookOpen,
  },
  {
    id: "map",
    path: ROUTE_PATHS.map,
    labelKey: "routes.map.label",
    titleKey: "routes.map.title",
    descriptionKey: "routes.map.description",
    status: "available",
    plannedPhase: 5,
    accessLevel: "public",
    navGroup: "primary",
    icon: Map,
  },
  {
    id: "report",
    path: ROUTE_PATHS.report,
    labelKey: "routes.report.label",
    titleKey: "routes.report.title",
    descriptionKey: "routes.report.description",
    status: "available",
    plannedPhase: 6,
    accessLevel: "authenticated",
    navGroup: "primary",
    icon: AlertTriangle,
  },
  {
    id: "reportAnonymous",
    path: ROUTE_PATHS.reportAnonymous,
    labelKey: "routes.reportAnonymous.label",
    titleKey: "routes.reportAnonymous.title",
    descriptionKey: "routes.reportAnonymous.description",
    status: "available",
    plannedPhase: 18,
    accessLevel: "public",
    navGroup: "hidden",
    icon: AlertTriangle,
  },
  {
    id: "repairs",
    path: ROUTE_PATHS.repairs,
    labelKey: "routes.repairs.label",
    titleKey: "routes.repairs.title",
    descriptionKey: "routes.repairs.description",
    status: "available",
    plannedPhase: 10,
    accessLevel: "public",
    navGroup: "primary",
    icon: Wrench,
  },
  {
    id: "repairHazard",
    path: ROUTE_PATHS.repairHazard,
    labelKey: "routes.repairHazard.label",
    titleKey: "routes.repairHazard.title",
    descriptionKey: "routes.repairHazard.description",
    status: "available",
    plannedPhase: 10,
    accessLevel: "authenticated",
    navGroup: "hidden",
    icon: Wrench,
  },
  {
    id: "analytics",
    path: ROUTE_PATHS.analytics,
    labelKey: "routes.analytics.label",
    titleKey: "routes.analytics.title",
    descriptionKey: "routes.analytics.description",
    status: "available",
    plannedPhase: 12,
    accessLevel: "public",
    navGroup: "primary",
    icon: BarChart3,
  },
  {
    id: "login",
    path: ROUTE_PATHS.login,
    labelKey: "routes.login.label",
    titleKey: "routes.login.title",
    descriptionKey: "routes.login.description",
    status: "available",
    plannedPhase: 4,
    accessLevel: "public",
    navGroup: "auth_guest",
    icon: Lock,
  },
  {
    id: "register",
    path: ROUTE_PATHS.register,
    labelKey: "routes.register.label",
    titleKey: "routes.register.title",
    descriptionKey: "routes.register.description",
    status: "available",
    plannedPhase: 4,
    accessLevel: "public",
    navGroup: "auth_guest",
    icon: UserPlus,
  },
  {
    id: "account",
    path: ROUTE_PATHS.account,
    labelKey: "routes.account.label",
    titleKey: "routes.account.title",
    descriptionKey: "routes.account.description",
    status: "available",
    plannedPhase: 4,
    accessLevel: "authenticated",
    navGroup: "auth_user",
    icon: UserCheck,
  },
  {
    id: "verifyEmail",
    path: ROUTE_PATHS.verifyEmail,
    labelKey: "routes.verifyEmail.label",
    titleKey: "routes.verifyEmail.title",
    descriptionKey: "routes.verifyEmail.description",
    status: "available",
    plannedPhase: 4,
    accessLevel: "public",
    navGroup: "hidden",
    icon: MailCheck,
  },
  {
    id: "authCallback",
    path: ROUTE_PATHS.authCallback,
    labelKey: "routes.authCallback.label",
    titleKey: "routes.authCallback.title",
    descriptionKey: "routes.authCallback.description",
    status: "available",
    plannedPhase: 4,
    accessLevel: "public",
    navGroup: "hidden",
    icon: ShieldCheck,
  },
  {
    id: "forgotPassword",
    path: ROUTE_PATHS.forgotPassword,
    labelKey: "routes.forgotPassword.label",
    titleKey: "routes.forgotPassword.title",
    descriptionKey: "routes.forgotPassword.description",
    status: "available",
    plannedPhase: 4,
    accessLevel: "public",
    navGroup: "hidden",
    icon: KeyRound,
  },
  {
    id: "resetPassword",
    path: ROUTE_PATHS.resetPassword,
    labelKey: "routes.resetPassword.label",
    titleKey: "routes.resetPassword.title",
    descriptionKey: "routes.resetPassword.description",
    status: "available",
    plannedPhase: 4,
    accessLevel: "public",
    navGroup: "hidden",
    icon: KeyRound,
  },
  {
    id: "hazardDetail",
    path: ROUTE_PATHS.hazardDetail,
    labelKey: "routes.hazardDetail.label",
    titleKey: "routes.hazardDetail.title",
    descriptionKey: "routes.hazardDetail.description",
    status: "available",
    plannedPhase: null,
    accessLevel: "public",
    navGroup: "hidden",
    icon: FileText,
  },
  {
    id: "myReports",
    path: ROUTE_PATHS.myReports,
    labelKey: "routes.myReports.label",
    titleKey: "routes.myReports.title",
    descriptionKey: "routes.myReports.description",
    status: "available",
    plannedPhase: 6,
    accessLevel: "authenticated",
    navGroup: "auth_user",
    icon: FileText,
  },
  {
    id: "myReportDetail",
    path: ROUTE_PATHS.myReportDetail,
    labelKey: "routes.myReportDetail.label",
    titleKey: "routes.myReportDetail.title",
    descriptionKey: "routes.myReportDetail.description",
    status: "available",
    plannedPhase: 6,
    accessLevel: "authenticated",
    navGroup: "hidden",
    icon: FileText,
  },
  {
    id: "privacy",
    path: ROUTE_PATHS.privacy,
    labelKey: "routes.privacy.label",
    titleKey: "routes.privacy.title",
    descriptionKey: "routes.privacy.description",
    status: "available",
    plannedPhase: 14,
    accessLevel: "public",
    navGroup: "hidden",
    icon: FileText,
  },
  {
    id: "terms",
    path: ROUTE_PATHS.terms,
    labelKey: "routes.terms.label",
    titleKey: "routes.terms.title",
    descriptionKey: "routes.terms.description",
    status: "available",
    plannedPhase: 14,
    accessLevel: "public",
    navGroup: "hidden",
    icon: FileText,
  },
  {
    id: "communityGuidelines",
    path: ROUTE_PATHS.communityGuidelines,
    labelKey: "routes.communityGuidelines.label",
    titleKey: "routes.communityGuidelines.title",
    descriptionKey: "routes.communityGuidelines.description",
    status: "available",
    plannedPhase: 14,
    accessLevel: "public",
    navGroup: "hidden",
    icon: ShieldCheck,
  },
] as const;

export const PRIMARY_NAV_ROUTES = APP_ROUTES.filter(
  (route) => route.navGroup === "primary" && route.status === "available",
);

export const UPCOMING_NAV_ROUTES = APP_ROUTES.filter((route) => route.navGroup === "upcoming");

export const AUTH_GUEST_NAV_ROUTES = APP_ROUTES.filter(
  (route) => route.navGroup === "auth_guest" && route.status === "available",
);

export const AUTH_USER_NAV_ROUTES = APP_ROUTES.filter(
  (route) => route.navGroup === "auth_user" && route.status === "available",
);

export const PLANNED_PUBLIC_ROUTES = APP_ROUTES.filter((route) => route.status === "planned");

export function getRouteById(id: RouteId): AppRouteConfig {
  const match = APP_ROUTES.find((route) => route.id === id);
  if (!match) {
    throw new Error(`Route configuration for "${id}" was not found.`);
  }
  return match;
}

export function resolveTitleKeyForPath(pathname: string): string {
  const normalized =
    pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
  const exactMatch = APP_ROUTES.find((route) => route.path === normalized);
  if (exactMatch) {
    return exactMatch.titleKey;
  }
  if (/^\/my-reports\/[^/]+$/.test(normalized)) {
    return getRouteById("myReportDetail").titleKey;
  }
  if (/^\/hazards\/[^/]+\/repair$/.test(normalized)) {
    return getRouteById("repairHazard").titleKey;
  }
  if (/^\/hazards\/[^/]+$/.test(normalized)) {
    return getRouteById("hazardDetail").titleKey;
  }
  return "routes.notFound.title";
}
