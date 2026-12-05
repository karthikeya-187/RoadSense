import {
  AlertTriangle,
  Download,
  Flag,
  LogOut,
  ShieldCheck,
  Trash2,
  Wifi,
  WifiOff,
} from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate } from "react-router";
import { PageContainer } from "@/components/layout/PageContainer";
import { PageHeader } from "@/components/layout/PageHeader";
import { Button } from "@/components/ui/Button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/Card";
import { Input } from "@/components/ui/Input";
import { LoadingIndicator } from "@/components/ui/LoadingIndicator";
import { Select } from "@/components/ui/Select";
import { StatusIndicator } from "@/components/ui/StatusIndicator";
import { ROUTE_PATHS } from "@/config/routes";
import { AuthStatusBanner } from "@/features/auth/components/AuthStatusBanner";
import { useAuth } from "@/features/auth/hooks/useAuth";
import {
  isSupportedLanguage,
  validateOptionalDisplayName,
} from "@/features/auth/validation/authValidation";
import { useConnectivity } from "@/features/offline/hooks/useConnectivity";
import { MAX_DRAFTS_PER_ACCOUNT } from "@/features/offline/services/offlineDraftStore";
import {
  executeSelfServiceAccountDeletion,
  fetchMyPrivacyAndContentReports,
  updateMyPrivacyPreferences,
} from "@/features/privacy/services/privacyService";
import type { MyPrivacyReportRecord } from "@/features/privacy/types";
import { useLanguage } from "@/hooks/useLanguage";
import type { SupportedLanguage } from "@/types/i18n";

export function AccountPage() {
  const { t, i18n } = useTranslation("common");
  const navigate = useNavigate();
  const { setLanguage } = useLanguage();
  const { user, profile, roles, isAccountLoading, refreshAccount, updateProfile, signOut } =
    useAuth();
  const {
    isOnline,
    draftCount,
    clearAccountDrafts,
    canInstallApp,
    isStandalonePwa,
    promptInstallApp,
  } = useConnectivity();

  const [draftDisplayName, setDraftDisplayName] = useState<string | null>(null);
  const [draftPreferredLanguage, setDraftPreferredLanguage] = useState<SupportedLanguage | null>(
    null,
  );
  const [displayNameErrorKey, setDisplayNameErrorKey] = useState<string | null>(null);
  const [saveFeedback, setSaveFeedback] = useState<{
    tone: "error" | "success";
    text: string;
  } | null>(null);
  const [draftOptionalConsent, setDraftOptionalConsent] = useState<boolean | null>(null);
  const [isSavingConsent, setIsSavingConsent] = useState(false);
  const [consentFeedback, setConsentFeedback] = useState<{
    tone: "error" | "success";
    text: string;
  } | null>(null);
  const [privacyReports, setPrivacyReports] = useState<{
    loadedForUser: string | null;
    items: MyPrivacyReportRecord[];
  }>({ loadedForUser: null, items: [] });

  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState("");
  const [deleteAckChecked, setDeleteAckChecked] = useState(false);
  const [deleteErrorText, setDeleteErrorText] = useState<string | null>(null);
  const [isDeletingAccount, setIsDeletingAccount] = useState(false);

  const [draftClearFeedback, setDraftClearFeedback] = useState<string | null>(null);
  const [showSignOutWarning, setShowSignOutWarning] = useState(false);
  const [isClearingDrafts, setIsClearingDrafts] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isSigningOut, setIsSigningOut] = useState(false);

  const activeUid = user?.id ?? null;
  useEffect(() => {
    if (!activeUid) {
      return;
    }
    let cancelled = false;
    void fetchMyPrivacyAndContentReports().then((res) => {
      if (cancelled) {
        return;
      }
      if (res.ok && res.data) {
        setPrivacyReports({ loadedForUser: activeUid, items: res.data });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [activeUid]);

  const displayName = draftDisplayName ?? profile?.displayName ?? "";
  const preferredLanguage = draftPreferredLanguage ?? profile?.preferredLanguage ?? "en";
  const effectiveOptionalConsent =
    draftOptionalConsent ?? Boolean(profile?.optionalPrivacyUpdatesConsent);

  if (isAccountLoading && !profile && !user) {
    return (
      <PageContainer>
        <LoadingIndicator label={t("auth.account.loading")} />
      </PageContainer>
    );
  }

  const isEmailVerified = Boolean(user?.email_confirmed_at);
  const locale = i18n.resolvedLanguage === "te" ? "te-IN" : "en-IN";
  const createdAtDisplay = user?.created_at
    ? new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(
        new Date(user.created_at),
      )
    : t("auth.account.unavailableValue");

  const handleSaveProfile = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSaving) {
      return;
    }

    const nameErr = validateOptionalDisplayName(displayName);
    setDisplayNameErrorKey(nameErr);
    setSaveFeedback(null);

    if (nameErr) {
      return;
    }

    setIsSaving(true);
    const result = await updateProfile({ displayName, preferredLanguage });
    setIsSaving(false);

    if (!result.ok) {
      setSaveFeedback({
        tone: "error",
        text: t(result.errorKey ?? "auth.errors.profileUpdateFailed"),
      });
      return;
    }

    await setLanguage(preferredLanguage);
    setDraftDisplayName(null);
    setDraftPreferredLanguage(null);
    setSaveFeedback({
      tone: "success",
      text: t("auth.account.profileSaved"),
    });
  };

  const executeSignOut = async (clearLocalDraftsFirst: boolean) => {
    if (isSigningOut) {
      return;
    }
    setIsSigningOut(true);
    if (clearLocalDraftsFirst) {
      await clearAccountDrafts();
    }
    await signOut();
    setIsSigningOut(false);
    setShowSignOutWarning(false);
    void navigate(ROUTE_PATHS.login, { replace: true });
  };

  const handleSignOut = async () => {
    if (isSigningOut) {
      return;
    }
    if (draftCount > 0) {
      setShowSignOutWarning(true);
      return;
    }
    await executeSignOut(false);
  };

  const handleClearAccountDrafts = async () => {
    if (isClearingDrafts || draftCount === 0) {
      return;
    }
    setIsClearingDrafts(true);
    setDraftClearFeedback(null);
    const res = await clearAccountDrafts();
    setIsClearingDrafts(false);
    if (res.ok) {
      setDraftClearFeedback(
        t("offline.account.clearDraftsDone", { count: res.data ?? draftCount }),
      );
    }
  };

  return (
    <PageContainer className="flex flex-col gap-6">
      <PageHeader
        badge={t("auth.account.badge")}
        title={t("auth.account.pageTitle")}
        description={t("auth.account.pageDescription")}
        meta={
          <Button
            type="button"
            variant="outline"
            onClick={() => void handleSignOut()}
            disabled={isSigningOut}
          >
            <LogOut className="h-4 w-4" aria-hidden="true" />
            <span>
              {isSigningOut ? t("auth.account.signingOut") : t("auth.account.signOutButton")}
            </span>
          </Button>
        }
      />

      {showSignOutWarning ? (
        <div
          role="alertdialog"
          aria-labelledby="signout-draft-warning-title"
          className="flex flex-col gap-3 rounded-[6px] border border-pending-border bg-pending-bg p-4 text-sm text-pending-text"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <div className="flex flex-col gap-1">
              <p id="signout-draft-warning-title" className="font-semibold">
                {t("offline.account.signOutWarningTitle", { count: draftCount })}
              </p>
              <p className="text-xs leading-relaxed">{t("offline.account.signOutWarningBody")}</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={isSigningOut}
              onClick={() => void executeSignOut(true)}
            >
              {t("offline.account.signOutDeleteAndExit")}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isSigningOut}
              onClick={() => void executeSignOut(false)}
            >
              {t("offline.account.signOutKeepPrivate")}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={isSigningOut}
              onClick={() => setShowSignOutWarning(false)}
            >
              {t("common.cancel")}
            </Button>
          </div>
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <section aria-labelledby="account-profile-heading" className="lg:col-span-7">
          <Card>
            <CardHeader>
              <CardTitle id="account-profile-heading">{t("auth.account.profileTitle")}</CardTitle>
              <CardDescription>{t("auth.account.profileDescription")}</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-5">
              {saveFeedback ? (
                <AuthStatusBanner tone={saveFeedback.tone} message={saveFeedback.text} />
              ) : null}

              <form
                onSubmit={(e) => void handleSaveProfile(e)}
                noValidate
                className="flex flex-col gap-4"
              >
                <Input
                  label={t("auth.fields.displayNameOptionalLabel")}
                  type="text"
                  name="displayName"
                  autoComplete="name"
                  value={displayName}
                  onChange={(e) => {
                    setDraftDisplayName(e.target.value);
                    if (displayNameErrorKey) {
                      setDisplayNameErrorKey(null);
                    }
                  }}
                  hint={t("auth.fields.displayNameHint")}
                  error={displayNameErrorKey ? t(displayNameErrorKey) : undefined}
                  placeholder={t("auth.fields.displayNamePlaceholder")}
                  disabled={isSaving}
                />

                <Select
                  label={t("auth.account.preferredLanguageLabel")}
                  value={preferredLanguage}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    if (isSupportedLanguage(nextVal)) {
                      setDraftPreferredLanguage(nextVal);
                    }
                  }}
                  options={[
                    { value: "en", label: t("controls.languageEnglish") },
                    { value: "te", label: t("controls.languageTelugu") },
                  ]}
                  hint={t("auth.account.preferredLanguageHint")}
                  disabled={isSaving}
                />

                <Button type="submit" disabled={isSaving}>
                  {isSaving ? t("auth.account.savingProfile") : t("auth.account.saveProfileButton")}
                </Button>
              </form>
            </CardContent>
          </Card>

          <Card className="mt-6">
            <CardHeader>
              <CardTitle className="text-base">{t("legal.account.consentCardTitle")}</CardTitle>
              <CardDescription>{t("legal.account.consentCardDescription")}</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-border bg-subtle/40 px-3 py-2 text-xs">
                <span className="text-muted">
                  {profile?.termsAcceptedAt
                    ? t("legal.account.termsAcceptedRecord", {
                        version: profile.termsAcceptedVersion ?? "recorded",
                        date: new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(
                          new Date(profile.termsAcceptedAt),
                        ),
                      })
                    : t("legal.account.termsNotRecorded")}
                </span>
                <div className="flex flex-wrap gap-3">
                  <Link
                    to={ROUTE_PATHS.privacy}
                    className="font-medium text-accent underline-offset-4 hover:underline"
                  >
                    {t("routes.privacy.label")}
                  </Link>
                  <Link
                    to={ROUTE_PATHS.terms}
                    className="font-medium text-accent underline-offset-4 hover:underline"
                  >
                    {t("routes.terms.label")}
                  </Link>
                  <Link
                    to={ROUTE_PATHS.communityGuidelines}
                    className="font-medium text-accent underline-offset-4 hover:underline"
                  >
                    {t("routes.communityGuidelines.label")}
                  </Link>
                </div>
              </div>

              {consentFeedback ? (
                <AuthStatusBanner tone={consentFeedback.tone} message={consentFeedback.text} />
              ) : null}

              <label className="flex cursor-pointer items-start gap-2.5 rounded-[6px] border border-border bg-card p-3 text-xs leading-relaxed text-muted">
                <input
                  type="checkbox"
                  checked={effectiveOptionalConsent}
                  disabled={isSavingConsent}
                  onChange={(e) => setDraftOptionalConsent(e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--rs-brand-primary)]"
                />
                <span>
                  <span className="font-semibold text-foreground">
                    {t("legal.consent.optionalTag")}{" "}
                  </span>
                  {t("legal.consent.optionalLabel")}
                </span>
              </label>

              <div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={isSavingConsent}
                  onClick={() => {
                    void (async () => {
                      setIsSavingConsent(true);
                      setConsentFeedback(null);
                      const res = await updateMyPrivacyPreferences(effectiveOptionalConsent);
                      setIsSavingConsent(false);
                      if (!res.ok) {
                        setConsentFeedback({
                          tone: "error",
                          text: res.errorMessage ?? t("legal.account.consentSaveFailed"),
                        });
                        return;
                      }
                      setDraftOptionalConsent(null);
                      await refreshAccount();
                      setConsentFeedback({
                        tone: "success",
                        text: t("legal.account.consentSaved"),
                      });
                    })();
                  }}
                >
                  {isSavingConsent
                    ? t("legal.account.savingConsent")
                    : t("legal.account.saveConsentButton")}
                </Button>
              </div>
            </CardContent>
          </Card>

          <Card className="mt-6">
            <CardHeader>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <CardTitle className="flex items-center gap-2 text-base">
                  <Flag className="h-4 w-4 text-accent" aria-hidden="true" />
                  <span>{t("legal.account.complaintsTitle")}</span>
                </CardTitle>
                <Button asChild variant="outline" size="sm">
                  <Link to={ROUTE_PATHS.privacy}>{t("legal.account.openPrivacyComplaintCta")}</Link>
                </Button>
              </div>
              <CardDescription>{t("legal.account.complaintsDescription")}</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-2 text-xs text-muted">
              {privacyReports.loadedForUser === activeUid && privacyReports.items.length > 0 ? (
                <ul className="flex flex-col gap-2">
                  {privacyReports.items.map((rep) => (
                    <li
                      key={rep.reportId}
                      className="flex flex-col gap-1 rounded-[6px] border border-border bg-subtle/30 p-2.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-medium text-foreground">
                          {t(`privacyReport.categories.${rep.reportCategory}`)}
                        </span>
                        <StatusIndicator
                          variant={
                            rep.status === "resolved_action_taken"
                              ? "verified_repair"
                              : rep.status === "dismissed"
                                ? "neutral"
                                : "pending_verification"
                          }
                          label={t(`privacyReport.statuses.${rep.status}`)}
                        />
                      </div>
                      <p className="line-clamp-2 text-muted">{rep.details}</p>
                      {rep.resolutionSummary ? (
                        <p className="text-foreground">{rep.resolutionSummary}</p>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : (
                <p>{t("legal.account.noComplaintsYet")}</p>
              )}
            </CardContent>
          </Card>
        </section>

        <section
          aria-labelledby="account-identity-heading"
          className="flex flex-col gap-6 lg:col-span-5"
        >
          <Card>
            <CardHeader>
              <CardTitle id="account-identity-heading">{t("auth.account.identityTitle")}</CardTitle>
              <CardDescription>{t("auth.account.identityDescription")}</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4 text-sm">
              <div className="flex flex-col gap-1 border-b border-border pb-3">
                <span className="text-xs font-medium text-muted uppercase">
                  {t("auth.account.emailLabel")}
                </span>
                <span className="font-medium break-all text-foreground">
                  {user?.email ?? t("auth.account.unavailableValue")}
                </span>
              </div>

              <div className="flex flex-col gap-1.5 border-b border-border pb-3">
                <span className="text-xs font-medium text-muted uppercase">
                  {t("auth.account.verificationLabel")}
                </span>
                <div>
                  <StatusIndicator
                    variant={isEmailVerified ? "verified_repair" : "pending_verification"}
                    label={
                      isEmailVerified
                        ? t("auth.account.emailVerified")
                        : t("auth.account.emailUnverified")
                    }
                  />
                </div>
              </div>

              <div className="flex flex-col gap-1.5 border-b border-border pb-3">
                <span className="text-xs font-medium text-muted uppercase">
                  {t("auth.account.roleLabel")}
                </span>
                <div className="flex flex-wrap gap-2">
                  {roles.length > 0 ? (
                    roles.map((r) => (
                      <span
                        key={r.role}
                        className="inline-flex items-center gap-1.5 rounded-[6px] border border-border bg-subtle px-2.5 py-1 text-xs font-medium text-foreground"
                      >
                        <ShieldCheck className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                        <span>{t(`auth.roles.${r.role}`)}</span>
                      </span>
                    ))
                  ) : (
                    <span className="text-muted">{t("auth.account.unavailableValue")}</span>
                  )}
                </div>
                <p className="text-xs text-muted">{t("auth.account.roleServerControlledNote")}</p>
              </div>

              <div className="flex flex-col gap-1">
                <span className="text-xs font-medium text-muted uppercase">
                  {t("auth.account.createdLabel")}
                </span>
                <span className="text-foreground">{createdAtDisplay}</span>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">{t("auth.account.privacyRightsTitle")}</CardTitle>
              <CardDescription>{t("legal.account.deletionCardDescription")}</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3 text-sm leading-relaxed text-muted">
              <p className="text-xs leading-relaxed">{t("auth.account.privacyRightsBody")}</p>
              <p className="text-xs">{t("auth.account.sessionExpiryNote")}</p>

              {!showDeleteConfirm ? (
                <div className="pt-1">
                  <Button
                    type="button"
                    variant="destructive"
                    size="sm"
                    onClick={() => {
                      setShowDeleteConfirm(true);
                      setDeleteErrorText(null);
                    }}
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{t("legal.account.openDeleteAccountButton")}</span>
                  </Button>
                </div>
              ) : (
                <div
                  role="region"
                  aria-label={t("legal.account.deleteConfirmRegionAria")}
                  className="flex flex-col gap-3 rounded-[6px] border border-hazard-border bg-hazard-bg p-3.5 text-xs text-hazard-text"
                >
                  <p className="font-semibold">{t("legal.account.deleteConfirmHeading")}</p>
                  <p className="leading-relaxed">{t("legal.account.deleteConfirmImpact")}</p>

                  {deleteErrorText ? (
                    <div role="alert" className="font-medium">
                      {deleteErrorText}
                    </div>
                  ) : null}

                  <label className="flex cursor-pointer items-start gap-2 text-foreground">
                    <input
                      type="checkbox"
                      checked={deleteAckChecked}
                      disabled={isDeletingAccount}
                      onChange={(e) => setDeleteAckChecked(e.target.checked)}
                      className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--rs-destructive-bg)]"
                    />
                    <span>{t("legal.account.deleteAckLabel")}</span>
                  </label>

                  <Input
                    label={t("legal.account.deleteTypePhraseLabel")}
                    value={deleteConfirmText}
                    placeholder="DELETE"
                    disabled={isDeletingAccount}
                    onChange={(e) => setDeleteConfirmText(e.target.value)}
                  />

                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      variant="destructive"
                      size="sm"
                      disabled={isDeletingAccount}
                      onClick={() => {
                        void (async () => {
                          setDeleteErrorText(null);
                          if (
                            !deleteAckChecked ||
                            deleteConfirmText.trim().toUpperCase() !== "DELETE"
                          ) {
                            setDeleteErrorText(t("legal.account.deleteConfirmationError"));
                            return;
                          }
                          setIsDeletingAccount(true);
                          await clearAccountDrafts();
                          const res = await executeSelfServiceAccountDeletion({
                            confirmationText: deleteConfirmText,
                            acknowledged: deleteAckChecked,
                          });
                          if (!res.ok) {
                            setIsDeletingAccount(false);
                            setDeleteErrorText(res.errorMessage ?? t("legal.account.deleteFailed"));
                            return;
                          }
                          await signOut();
                          setIsDeletingAccount(false);
                          void navigate(ROUTE_PATHS.home, { replace: true });
                        })();
                      }}
                    >
                      {isDeletingAccount
                        ? t("legal.account.deletingButton")
                        : t("legal.account.confirmDeleteButton")}
                    </Button>

                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={isDeletingAccount}
                      onClick={() => {
                        setShowDeleteConfirm(false);
                        setDeleteConfirmText("");
                        setDeleteAckChecked(false);
                        setDeleteErrorText(null);
                      }}
                    >
                      {t("common.cancel")}
                    </Button>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">{t("offline.account.deviceTitle")}</CardTitle>
              <CardDescription>{t("offline.account.deviceDescription")}</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3.5 text-sm">
              <div className="flex items-center justify-between gap-2 border-b border-border pb-3">
                <span className="text-xs font-medium text-muted uppercase">
                  {t("offline.account.connectionLabel")}
                </span>
                <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                  {isOnline ? (
                    <Wifi className="h-4 w-4 text-verified-text" aria-hidden="true" />
                  ) : (
                    <WifiOff className="h-4 w-4 text-pending-text" aria-hidden="true" />
                  )}
                  <span>{isOnline ? t("offline.status.online") : t("offline.status.offline")}</span>
                </span>
              </div>

              <div className="flex flex-col gap-2 border-b border-border pb-3">
                <span className="text-xs font-medium text-muted uppercase">
                  {t("offline.account.savedDraftsLabel")}
                </span>
                <span className="text-foreground tabular-nums">
                  {t("offline.account.draftsCountValue", {
                    count: draftCount,
                    max: MAX_DRAFTS_PER_ACCOUNT,
                  })}
                </span>
                {draftClearFeedback ? (
                  <p className="text-xs text-verified-text">{draftClearFeedback}</p>
                ) : null}
                {draftCount > 0 ? (
                  <div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={isClearingDrafts}
                      onClick={() => void handleClearAccountDrafts()}
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{t("offline.account.clearDraftsButton")}</span>
                    </Button>
                  </div>
                ) : null}
              </div>

              <div className="flex flex-col gap-2">
                <span className="text-xs font-medium text-muted uppercase">
                  {t("pwa.installTitle")}
                </span>
                {isStandalonePwa ? (
                  <StatusIndicator variant="verified_repair" label={t("pwa.installedBadge")} />
                ) : canInstallApp ? (
                  <div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void promptInstallApp()}
                    >
                      <Download className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{t("pwa.installButton")}</span>
                    </Button>
                  </div>
                ) : (
                  <p className="text-xs leading-relaxed text-muted">{t("pwa.manualInstallHint")}</p>
                )}
              </div>
            </CardContent>
          </Card>
        </section>
      </div>
    </PageContainer>
  );
}
