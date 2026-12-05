import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useOptionalAuth } from "@/features/auth/hooks/useAuth";
import {
  ConnectivityContext,
  type BeforeInstallPromptEvent,
  type ConnectivityContextValue,
} from "@/features/offline/context/connectivityContextStore";
import {
  clearOfflineDraftsForUser,
  deleteOfflineDraftForUser,
  isDraftCompleteForSubmission,
  isOfflineDraftStorageAvailable,
  listOfflineDraftsForUser,
  saveOfflineDraftForUser,
  type SaveOfflineDraftInput,
} from "@/features/offline/services/offlineDraftStore";
import { syncOfflineDraftById } from "@/features/offline/services/offlineSyncService";
import type {
  OfflineHazardDraftRecord,
  OfflineStoreResult,
  OfflineSyncResult,
} from "@/features/offline/types";
import type { SubmissionStage } from "@/features/reporting/types";

interface ConnectivityProviderProps {
  children: ReactNode;
}

function readNavigatorOnline(): boolean {
  if (typeof navigator === "undefined") {
    return true;
  }
  return navigator.onLine !== false;
}

function detectStandaloneDisplayMode(): boolean {
  if (typeof window === "undefined") {
    return false;
  }
  const nav = navigator as Navigator & { standalone?: boolean };
  if (nav.standalone === true) {
    return true;
  }
  if (typeof window.matchMedia === "function") {
    return window.matchMedia("(display-mode: standalone)").matches;
  }
  return false;
}

export function ConnectivityProvider({ children }: ConnectivityProviderProps) {
  const auth = useOptionalAuth();
  const activeUserId = auth?.status === "authenticated" ? (auth.user?.id ?? null) : null;

  const [isOnline, setIsOnline] = useState<boolean>(() => readNavigatorOnline());
  const [wasRecentlyReconnected, setWasRecentlyReconnected] = useState(false);
  const [draftState, setDraftState] = useState<{
    ownerId: string | null;
    drafts: OfflineHazardDraftRecord[];
    loading: boolean;
    error: string | null;
  }>({
    ownerId: null,
    drafts: [],
    loading: false,
    error: null,
  });
  const [syncingDraftIds, setSyncingDraftIds] = useState<Record<string, boolean>>({});
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isStandalonePwa, setIsStandalonePwa] = useState<boolean>(() =>
    detectStandaloneDisplayMode(),
  );
  const [swRegistration, setSwRegistration] = useState<ServiceWorkerRegistration | null>(null);
  const [swUpdateWaiting, setSwUpdateWaiting] = useState(false);

  const prevOnlineRef = useRef<boolean>(isOnline);
  const draftCountRef = useRef<number>(0);

  const storageAvailable = useMemo(() => isOfflineDraftStorageAvailable(), []);

  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      if (!prevOnlineRef.current && draftCountRef.current > 0) {
        setWasRecentlyReconnected(true);
      }
      prevOnlineRef.current = true;
    };
    const handleOffline = () => {
      setIsOnline(false);
      setWasRecentlyReconnected(false);
      prevOnlineRef.current = false;
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  useEffect(() => {
    const handleBeforeInstall = (event: Event) => {
      event.preventDefault();
      setDeferredPrompt(event as BeforeInstallPromptEvent);
    };
    const handleAppInstalled = () => {
      setDeferredPrompt(null);
      setIsStandalonePwa(true);
    };

    window.addEventListener("beforeinstallprompt", handleBeforeInstall);
    window.addEventListener("appinstalled", handleAppInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", handleBeforeInstall);
      window.removeEventListener("appinstalled", handleAppInstalled);
    };
  }, []);

  useEffect(() => {
    if (
      !import.meta.env.PROD ||
      typeof window === "undefined" ||
      !("serviceWorker" in navigator) ||
      navigator.userAgent.toLowerCase().includes("jsdom")
    ) {
      return;
    }

    let isCancelled = false;
    let refreshing = false;

    const handleControllerChange = () => {
      if (refreshing) {
        return;
      }
      refreshing = true;
      window.location.reload();
    };

    navigator.serviceWorker.addEventListener("controllerchange", handleControllerChange);

    void navigator.serviceWorker
      .register("/sw.js", { scope: "/" })
      .then((registration) => {
        if (isCancelled) {
          return;
        }
        setSwRegistration(registration);
        if (registration.waiting) {
          setSwUpdateWaiting(true);
        }

        registration.addEventListener("updatefound", () => {
          const installing = registration.installing;
          if (!installing) {
            return;
          }
          installing.addEventListener("statechange", () => {
            if (
              !isCancelled &&
              installing.state === "installed" &&
              navigator.serviceWorker.controller
            ) {
              setSwUpdateWaiting(true);
            }
          });
        });
      })
      .catch((error: unknown) => {
        console.warn("[RoadSense PWA] Service worker registration failed.", error);
      });

    return () => {
      isCancelled = true;
      navigator.serviceWorker.removeEventListener("controllerchange", handleControllerChange);
    };
  }, []);

  const refreshDrafts = useCallback(async () => {
    if (!activeUserId) {
      setDraftState({
        ownerId: null,
        drafts: [],
        loading: false,
        error: null,
      });
      return;
    }

    setDraftState((prev) => ({
      ownerId: activeUserId,
      drafts: prev.ownerId === activeUserId ? prev.drafts : [],
      loading: true,
      error: null,
    }));

    const result = await listOfflineDraftsForUser(activeUserId);
    setDraftState((current) => {
      if (current.ownerId !== activeUserId && current.ownerId !== null) {
        return current;
      }
      return {
        ownerId: activeUserId,
        drafts: result.ok && result.data ? result.data : [],
        loading: false,
        error: result.ok ? null : (result.errorMessage ?? "Unable to load local drafts."),
      };
    });
  }, [activeUserId]);

  useEffect(() => {
    let cancelled = false;
    if (!activeUserId) {
      return () => {
        cancelled = true;
      };
    }

    void listOfflineDraftsForUser(activeUserId).then((result) => {
      if (cancelled) {
        return;
      }
      setDraftState({
        ownerId: activeUserId,
        drafts: result.ok && result.data ? result.data : [],
        loading: false,
        error: result.ok ? null : (result.errorMessage ?? "Unable to load local drafts."),
      });
    });

    return () => {
      cancelled = true;
    };
  }, [activeUserId]);

  const scopedDrafts = useMemo(
    () => (activeUserId && draftState.ownerId === activeUserId ? draftState.drafts : []),
    [activeUserId, draftState.drafts, draftState.ownerId],
  );

  useEffect(() => {
    draftCountRef.current = scopedDrafts.length;
  }, [scopedDrafts.length]);

  const saveDraft = useCallback(
    async (
      input: Omit<SaveOfflineDraftInput, "ownerUserId">,
    ): Promise<OfflineStoreResult<OfflineHazardDraftRecord>> => {
      if (!activeUserId) {
        return {
          ok: false,
          data: null,
          errorCode: "ownership_mismatch",
          errorMessage: "Sign in to save local drafts for your account.",
        };
      }
      const res = await saveOfflineDraftForUser({
        ...input,
        ownerUserId: activeUserId,
      });
      await refreshDrafts();
      return res;
    },
    [activeUserId, refreshDrafts],
  );

  const removeDraft = useCallback(
    async (draftId: string): Promise<OfflineStoreResult<void>> => {
      if (!activeUserId) {
        return {
          ok: false,
          data: null,
          errorCode: "ownership_mismatch",
          errorMessage: "Sign in to manage drafts.",
        };
      }
      const res = await deleteOfflineDraftForUser(draftId, activeUserId);
      await refreshDrafts();
      return res;
    },
    [activeUserId, refreshDrafts],
  );

  const clearAccountDrafts = useCallback(async (): Promise<OfflineStoreResult<number>> => {
    if (!activeUserId) {
      return { ok: true, data: 0, errorCode: null, errorMessage: null };
    }
    const res = await clearOfflineDraftsForUser(activeUserId);
    await refreshDrafts();
    return res;
  }, [activeUserId, refreshDrafts]);

  const syncDraft = useCallback(
    async (
      draftId: string,
      onStageChange?: (stage: SubmissionStage) => void,
    ): Promise<OfflineSyncResult> => {
      if (!activeUserId) {
        return {
          ok: false,
          draftId,
          submittedResult: null,
          errorCode: "unauthenticated",
          errorMessage: "Sign in to submit saved drafts.",
          localCleanupWarning: null,
        };
      }

      setSyncingDraftIds((prev) => ({ ...prev, [draftId]: true }));
      try {
        const result = await syncOfflineDraftById({
          draftId,
          expectedUserId: activeUserId,
          onStageChange,
        });
        await refreshDrafts();
        return result;
      } finally {
        setSyncingDraftIds((prev) => {
          const next = { ...prev };
          delete next[draftId];
          return next;
        });
      }
    },
    [activeUserId, refreshDrafts],
  );

  const promptInstallApp = useCallback(async () => {
    if (!deferredPrompt) {
      return "unavailable" as const;
    }
    try {
      await deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      if (choice.outcome === "accepted") {
        setDeferredPrompt(null);
      }
      return choice.outcome;
    } catch {
      return "unavailable" as const;
    }
  }, [deferredPrompt]);

  const applySwUpdate = useCallback(() => {
    const waitingWorker = swRegistration?.waiting;
    if (!waitingWorker) {
      setSwUpdateWaiting(false);
      return Promise.resolve();
    }
    waitingWorker.postMessage({ type: "SKIP_WAITING" });
    return Promise.resolve();
  }, [swRegistration]);

  const readyDraftCount = useMemo(
    () => scopedDrafts.filter((draft) => isDraftCompleteForSubmission(draft)).length,
    [scopedDrafts],
  );

  const dismissReconnectedNotice = useCallback(() => {
    setWasRecentlyReconnected(false);
  }, []);

  const value = useMemo<ConnectivityContextValue>(
    () => ({
      isOnline,
      wasRecentlyReconnected: wasRecentlyReconnected && isOnline && scopedDrafts.length > 0,
      dismissReconnectedNotice,
      drafts: scopedDrafts,
      draftCount: scopedDrafts.length,
      readyDraftCount,
      draftsLoading:
        Boolean(activeUserId) && draftState.loading && draftState.ownerId === activeUserId,
      draftsError: activeUserId && draftState.ownerId === activeUserId ? draftState.error : null,
      storageAvailable,
      activeDraftOwnerId: activeUserId,
      refreshDrafts,
      saveDraft,
      removeDraft,
      clearAccountDrafts,
      syncDraft,
      syncingDraftIds,
      canInstallApp: Boolean(deferredPrompt) && !isStandalonePwa,
      isStandalonePwa,
      swUpdateWaiting,
      promptInstallApp,
      applySwUpdate,
    }),
    [
      activeUserId,
      applySwUpdate,
      clearAccountDrafts,
      deferredPrompt,
      dismissReconnectedNotice,
      draftState.error,
      draftState.loading,
      draftState.ownerId,
      isOnline,
      isStandalonePwa,
      promptInstallApp,
      readyDraftCount,
      refreshDrafts,
      removeDraft,
      saveDraft,
      scopedDrafts,
      storageAvailable,
      swUpdateWaiting,
      syncDraft,
      syncingDraftIds,
      wasRecentlyReconnected,
    ],
  );

  return <ConnectivityContext.Provider value={value}>{children}</ConnectivityContext.Provider>;
}
