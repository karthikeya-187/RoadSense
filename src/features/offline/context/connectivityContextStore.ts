import { createContext } from "react";
import type { SubmissionStage } from "@/features/reporting/types";
import type { SaveOfflineDraftInput } from "@/features/offline/services/offlineDraftStore";
import type {
  OfflineHazardDraftRecord,
  OfflineStoreResult,
  OfflineSyncResult,
} from "@/features/offline/types";

export interface BeforeInstallPromptEvent extends Event {
  readonly platforms?: string[];
  prompt: () => Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

export interface ConnectivityContextValue {
  isOnline: boolean;
  wasRecentlyReconnected: boolean;
  dismissReconnectedNotice: () => void;
  drafts: OfflineHazardDraftRecord[];
  draftCount: number;
  readyDraftCount: number;
  draftsLoading: boolean;
  draftsError: string | null;
  storageAvailable: boolean;
  activeDraftOwnerId: string | null;
  refreshDrafts: () => Promise<void>;
  saveDraft: (
    input: Omit<SaveOfflineDraftInput, "ownerUserId">,
  ) => Promise<OfflineStoreResult<OfflineHazardDraftRecord>>;
  removeDraft: (draftId: string) => Promise<OfflineStoreResult<void>>;
  clearAccountDrafts: () => Promise<OfflineStoreResult<number>>;
  syncDraft: (
    draftId: string,
    onStageChange?: (stage: SubmissionStage) => void,
  ) => Promise<OfflineSyncResult>;
  syncingDraftIds: Record<string, boolean>;
  canInstallApp: boolean;
  isStandalonePwa: boolean;
  swUpdateWaiting: boolean;
  promptInstallApp: () => Promise<"accepted" | "dismissed" | "unavailable">;
  applySwUpdate: () => Promise<void>;
}

const DEFAULT_CONNECTIVITY_CONTEXT: ConnectivityContextValue = {
  isOnline: typeof navigator !== "undefined" ? navigator.onLine : true,
  wasRecentlyReconnected: false,
  dismissReconnectedNotice: () => {},
  drafts: [],
  draftCount: 0,
  readyDraftCount: 0,
  draftsLoading: false,
  draftsError: null,
  storageAvailable: false,
  activeDraftOwnerId: null,
  refreshDrafts: () => Promise.resolve(),
  saveDraft: () =>
    Promise.resolve({
      ok: false,
      data: null,
      errorCode: "indexeddb_unavailable",
      errorMessage: "Offline draft provider is not initialized.",
    }),
  removeDraft: () =>
    Promise.resolve({
      ok: false,
      data: null,
      errorCode: "indexeddb_unavailable",
      errorMessage: "Offline draft provider is not initialized.",
    }),
  clearAccountDrafts: () =>
    Promise.resolve({
      ok: true,
      data: 0,
      errorCode: null,
      errorMessage: null,
    }),
  syncDraft: (draftId) =>
    Promise.resolve({
      ok: false,
      draftId,
      submittedResult: null,
      errorCode: "draft_missing",
      errorMessage: "Offline draft provider is not initialized.",
      localCleanupWarning: null,
    }),
  syncingDraftIds: {},
  canInstallApp: false,
  isStandalonePwa: false,
  swUpdateWaiting: false,
  promptInstallApp: () => Promise.resolve("unavailable"),
  applySwUpdate: () => Promise.resolve(),
};

export const ConnectivityContext = createContext<ConnectivityContextValue>(
  DEFAULT_CONNECTIVITY_CONTEXT,
);
