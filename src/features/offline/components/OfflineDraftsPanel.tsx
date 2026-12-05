import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  FileEdit,
  Image as ImageIcon,
  Info,
  MapPin,
  RotateCcw,
  Send,
  Trash2,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { Button } from "@/components/ui/Button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/Card";
import { StatusIndicator } from "@/components/ui/StatusIndicator";
import { ROUTE_PATHS } from "@/config/routes";
import { formatCoordinates } from "@/features/map/utils/geo";
import {
  isDraftCompleteForSubmission,
  MAX_DRAFTS_PER_ACCOUNT,
} from "@/features/offline/services/offlineDraftStore";
import type { OfflineHazardDraftRecord } from "@/features/offline/types";

interface OfflineDraftsPanelProps {
  drafts: OfflineHazardDraftRecord[];
  isOnline: boolean;
  storageAvailable: boolean;
  loadError: string | null;
  syncingDraftIds: Record<string, boolean>;
  activeDraftId?: string | null;
  syncNotice?: { tone: "success" | "warning" | "error"; text: string } | null;
  mode: "editor" | "list";
  onResumeDraft?: (draft: OfflineHazardDraftRecord) => void;
  onSyncDraft: (draftId: string) => Promise<void>;
  onDeleteDraft: (draftId: string) => Promise<void>;
}

function DraftBlobThumbnail({ blob, alt }: { blob: Blob; alt: string }) {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
      return;
    }
    let cancelled = false;
    const createdUrl = URL.createObjectURL(blob);
    void Promise.resolve().then(() => {
      if (!cancelled) {
        setUrl(createdUrl);
      }
    });
    return () => {
      cancelled = true;
      URL.revokeObjectURL(createdUrl);
    };
  }, [blob]);

  if (!url) {
    return null;
  }

  return (
    <img
      src={url}
      alt={alt}
      className="h-16 w-20 shrink-0 rounded-[6px] border border-border object-cover"
    />
  );
}

function getDraftBadgeVariant(
  draft: OfflineHazardDraftRecord,
  isComplete: boolean,
): "neutral" | "info" | "pending_verification" | "hazard" {
  if (draft.syncStatus === "syncing") {
    return "pending_verification";
  }
  if (draft.syncStatus === "failed") {
    return "hazard";
  }
  if (isComplete) {
    return "info";
  }
  return "neutral";
}

function getDraftBadgeLabelKey(draft: OfflineHazardDraftRecord, isComplete: boolean): string {
  if (draft.syncStatus === "syncing") {
    return "offline.drafts.statusSyncing";
  }
  if (draft.syncStatus === "failed") {
    return "offline.drafts.statusFailed";
  }
  if (isComplete) {
    return "offline.drafts.statusReady";
  }
  return "offline.drafts.statusDraft";
}

export function OfflineDraftsPanel({
  drafts,
  isOnline,
  storageAvailable,
  loadError,
  syncingDraftIds,
  activeDraftId = null,
  syncNotice = null,
  mode,
  onResumeDraft,
  onSyncDraft,
  onDeleteDraft,
}: OfflineDraftsPanelProps) {
  const { t, i18n } = useTranslation("common");
  const isTelugu = i18n.resolvedLanguage === "te";
  const locale = isTelugu ? "te-IN" : "en-IN";

  if (!storageAvailable) {
    return (
      <Card>
        <CardContent className="py-4">
          <div className="flex items-start gap-2.5 text-xs leading-relaxed text-muted">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-pending-text" aria-hidden="true" />
            <span>{t("offline.drafts.storageUnavailable")}</span>
          </div>
        </CardContent>
      </Card>
    );
  }

  if (loadError) {
    return (
      <Card>
        <CardContent className="py-4">
          <div
            role="alert"
            className="flex items-start gap-2.5 text-xs leading-relaxed text-hazard-text"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <div className="flex flex-col gap-0.5">
              <span className="font-semibold">{t("offline.drafts.loadErrorTitle")}</span>
              <span>{loadError}</span>
            </div>
          </div>
        </CardContent>
      </Card>
    );
  }

  if (drafts.length === 0 && !syncNotice) {
    return null;
  }

  return (
    <Card
      aria-label={t("offline.drafts.sectionTitle", {
        count: drafts.length,
        max: MAX_DRAFTS_PER_ACCOUNT,
      })}
    >
      <CardHeader>
        <CardTitle>
          {t("offline.drafts.sectionTitle", {
            count: drafts.length,
            max: MAX_DRAFTS_PER_ACCOUNT,
          })}
        </CardTitle>
        <CardDescription>{t("offline.drafts.sectionDescription")}</CardDescription>
      </CardHeader>

      <CardContent className="flex flex-col gap-4">
        <p className="rounded-[6px] border border-border bg-subtle/40 px-3 py-2 text-xs leading-relaxed text-muted">
          {t("offline.drafts.persistenceWarning")}
        </p>

        {syncNotice ? (
          <div
            role={syncNotice.tone === "error" ? "alert" : "status"}
            className={
              syncNotice.tone === "success"
                ? "flex items-start gap-2 rounded-[6px] border border-verified-border bg-verified-bg px-3 py-2 text-xs text-verified-text"
                : syncNotice.tone === "warning"
                  ? "flex items-start gap-2 rounded-[6px] border border-pending-border bg-pending-bg px-3 py-2 text-xs text-pending-text"
                  : "flex items-start gap-2 rounded-[6px] border border-hazard-border bg-hazard-bg px-3 py-2 text-xs text-hazard-text"
            }
          >
            {syncNotice.tone === "success" ? (
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            ) : (
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            )}
            <span>{syncNotice.text}</span>
          </div>
        ) : null}

        {drafts.length > 0 ? (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {drafts.map((draft) => {
              const isComplete = isDraftCompleteForSubmission(draft);
              const isSyncing =
                Boolean(syncingDraftIds[draft.id]) || draft.syncStatus === "syncing";
              const isOpenInEditor = activeDraftId === draft.id;
              const categoryTitle = draft.categoryId
                ? isTelugu
                  ? draft.categoryNameTe || draft.categoryNameEn
                  : draft.categoryNameEn || draft.categoryNameTe
                : t("offline.drafts.categoryMissing");

              const formattedUpdated = new Intl.DateTimeFormat(locale, {
                dateStyle: "medium",
                timeStyle: "short",
              }).format(new Date(draft.updatedAt));

              const formattedExpires = new Intl.DateTimeFormat(locale, {
                dateStyle: "medium",
              }).format(new Date(draft.expiresAt));

              const lastErrorText = draft.lastSyncErrorCode
                ? t(`offline.errors.${draft.lastSyncErrorCode}`, {
                    defaultValue: draft.lastSyncErrorMessage ?? t("offline.errors.unknown"),
                  })
                : draft.lastSyncErrorMessage;

              return (
                <article
                  key={draft.id}
                  className="flex flex-col justify-between gap-3 rounded-[6px] border border-border bg-card p-3.5 text-xs"
                >
                  <div className="flex flex-col gap-2.5">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <h3 className="text-sm font-semibold text-foreground">{categoryTitle}</h3>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <StatusIndicator
                          variant={getDraftBadgeVariant(draft, isComplete)}
                          label={t(getDraftBadgeLabelKey(draft, isComplete))}
                        />
                        {isOpenInEditor ? (
                          <StatusIndicator
                            variant="verified_repair"
                            label={t("offline.drafts.currentlyOpenBadge")}
                          />
                        ) : null}
                      </div>
                    </div>

                    <div className="flex items-start gap-3">
                      {draft.imageBlob ? (
                        <DraftBlobThumbnail
                          blob={draft.imageBlob}
                          alt={t("report.photo.previewAlt")}
                        />
                      ) : (
                        <div className="flex h-16 w-20 shrink-0 items-center justify-center rounded-[6px] border border-dashed border-border bg-subtle/40 text-muted">
                          <ImageIcon className="h-5 w-5" aria-hidden="true" />
                        </div>
                      )}

                      <div className="flex min-w-0 flex-1 flex-col gap-1 text-muted">
                        <span className="font-medium text-foreground">
                          {draft.photoMeta
                            ? t("offline.drafts.photoAttached", {
                                kb: Math.max(1, Math.round(draft.photoMeta.byteSize / 1024)),
                              })
                            : t("offline.drafts.photoMissing")}
                        </span>

                        <span className="flex items-center gap-1 font-mono tabular-nums">
                          <MapPin className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
                          <span className="truncate">
                            {draft.latitude !== null && draft.longitude !== null
                              ? formatCoordinates(draft.latitude, draft.longitude)
                              : t("offline.drafts.locationMissing")}
                          </span>
                        </span>

                        {draft.landmarkNote.trim() ? (
                          <span className="truncate text-foreground">{draft.landmarkNote}</span>
                        ) : null}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-muted">
                      <span className="inline-flex items-center gap-1">
                        <Clock className="h-3 w-3 shrink-0" aria-hidden="true" />
                        {t("offline.drafts.updatedLabel", { date: formattedUpdated })}
                      </span>
                      <span>{t("offline.drafts.expiresLabel", { date: formattedExpires })}</span>
                    </div>

                    {lastErrorText ? (
                      <div
                        role="alert"
                        className="flex items-start gap-1.5 rounded-[6px] border border-hazard-border bg-hazard-bg px-2.5 py-2 text-xs text-hazard-text"
                      >
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>{lastErrorText}</span>
                      </div>
                    ) : null}

                    {!isComplete ? (
                      <p className="text-muted">{t("offline.drafts.completeToSync")}</p>
                    ) : !isOnline ? (
                      <p className="font-medium text-pending-text">
                        {t("offline.drafts.needOnlineToSync")}
                      </p>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 border-t border-border pt-2.5">
                    {mode === "editor" && onResumeDraft ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={isSyncing}
                        onClick={() => onResumeDraft(draft)}
                      >
                        <FileEdit className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{t("offline.drafts.resumeButton")}</span>
                      </Button>
                    ) : (
                      <Button asChild variant="outline" size="sm">
                        <Link to={`${ROUTE_PATHS.report}?draftId=${encodeURIComponent(draft.id)}`}>
                          <FileEdit className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{t("offline.drafts.resumeButton")}</span>
                        </Link>
                      </Button>
                    )}

                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      disabled={!isOnline || !isComplete || isSyncing}
                      onClick={() => void onSyncDraft(draft.id)}
                    >
                      {draft.syncStatus === "failed" || draft.recoveryDraft ? (
                        <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        <Send className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      <span>
                        {isSyncing
                          ? t("offline.drafts.statusSyncing")
                          : draft.syncStatus === "failed" || draft.recoveryDraft
                            ? t("offline.drafts.retrySyncButton")
                            : t("offline.drafts.syncNowButton")}
                      </span>
                    </Button>

                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={isSyncing}
                      onClick={() => void onDeleteDraft(draft.id)}
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{t("offline.drafts.deleteButton")}</span>
                    </Button>
                  </div>
                </article>
              );
            })}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
