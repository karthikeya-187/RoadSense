import type {
  CompressedEvidenceImage,
  DraftRecoveryState,
  ReportLocationSource,
} from "@/features/reporting/types";
import type {
  OfflineDraftPhotoMetadata,
  OfflineDraftSyncStatus,
  OfflineHazardDraftRecord,
  OfflineStoreErrorCode,
  OfflineStoreResult,
  OfflineSyncErrorCode,
} from "@/features/offline/types";

export const OFFLINE_DB_NAME = "roadsense_offline_v1";
export const OFFLINE_DB_VERSION = 1;
export const HAZARD_DRAFTS_STORE = "hazard_drafts";
export const MAX_DRAFTS_PER_ACCOUNT = 10;
export const MAX_TOTAL_DRAFT_BYTES_PER_ACCOUNT = 12 * 1024 * 1024;
export const DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface SaveOfflineDraftInput {
  draftId?: string;
  ownerUserId: string;
  idempotencyKey: string;
  categoryId: string;
  categoryNameEn: string;
  categoryNameTe: string;
  latitude: number | null;
  longitude: number | null;
  locationSource: ReportLocationSource | null;
  gpsAccuracyMeters: number | null;
  clientCapturedAt: string | null;
  description: string;
  landmarkNote: string;
  image: CompressedEvidenceImage | null;
  recoveryDraft: DraftRecoveryState | null;
}

export interface OfflineDraftSyncPatch {
  recoveryDraft?: DraftRecoveryState | null;
  syncStatus?: OfflineDraftSyncStatus;
  lastSyncErrorCode?: OfflineSyncErrorCode | null;
  lastSyncErrorMessage?: string | null;
  lastSyncAttemptAt?: string | null;
}

let customIndexedDbOverride: IDBFactory | null = null;

/**
 * Allows unit tests to inject a deterministic in-memory IndexedDB factory.
 */
export function setIndexedDbFactoryForTesting(factory: IDBFactory | null): void {
  customIndexedDbOverride = factory;
}

function getIndexedDbFactory(): IDBFactory | null {
  if (customIndexedDbOverride) {
    return customIndexedDbOverride;
  }
  if (typeof window !== "undefined" && typeof window.indexedDB !== "undefined") {
    return window.indexedDB;
  }
  if (typeof globalThis !== "undefined" && typeof globalThis.indexedDB !== "undefined") {
    return globalThis.indexedDB;
  }
  return null;
}

export function isOfflineDraftStorageAvailable(): boolean {
  return getIndexedDbFactory() !== null;
}

function createDraftUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function classifyStorageError(error: unknown): {
  code: OfflineStoreErrorCode;
  message: string;
} {
  const errObj = error as { name?: string; message?: string } | null;
  const name = (errObj?.name ?? "").toLowerCase();
  const message = errObj?.message?.trim() ?? "";
  const lower = message.toLowerCase();

  if (
    name === "quotaexceedederror" ||
    lower.includes("quotaexceeded") ||
    lower.includes("quota exceeded") ||
    lower.includes("storage full")
  ) {
    return {
      code: "quota_exceeded",
      message: message || "Device browser storage quota exceeded.",
    };
  }

  return {
    code: "storage_error",
    message: message || "Local draft storage operation failed.",
  };
}

function openOfflineDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const factory = getIndexedDbFactory();
    if (!factory) {
      reject(new Error("IndexedDB is not available in this browser."));
      return;
    }

    const request = factory.open(OFFLINE_DB_NAME, OFFLINE_DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(HAZARD_DRAFTS_STORE)) {
        const store = db.createObjectStore(HAZARD_DRAFTS_STORE, { keyPath: "id" });
        store.createIndex("ownerUserId", "ownerUserId", { unique: false });
        store.createIndex("updatedAt", "updatedAt", { unique: false });
      }
    };

    request.onsuccess = () => {
      resolve(request.result);
    };

    request.onerror = () => {
      reject(request.error ?? new Error("Failed to open local draft database."));
    };
  });
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed."));
  });
}

function transactionDonePromise(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction error."));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted."));
  });
}

function isExpiredRecord(record: OfflineHazardDraftRecord, nowMs = Date.now()): boolean {
  const expiresMs = Date.parse(record.expiresAt);
  return Number.isFinite(expiresMs) && expiresMs <= nowMs;
}

export function isDraftCompleteForSubmission(draft: OfflineHazardDraftRecord): boolean {
  return (
    draft.categoryId.trim().length > 0 &&
    draft.latitude !== null &&
    Number.isFinite(draft.latitude) &&
    draft.longitude !== null &&
    Number.isFinite(draft.longitude) &&
    draft.locationSource !== null &&
    draft.imageBlob !== null &&
    draft.photoMeta !== null
  );
}

/**
 * Reconstructs a `CompressedEvidenceImage` (with fresh Blob ObjectURL) from an IndexedDB draft.
 * Callers must revoke `previewUrl` via `URL.revokeObjectURL` when discarded or unmounted.
 */
export function toCompressedEvidenceImage(
  draft: OfflineHazardDraftRecord,
): CompressedEvidenceImage | null {
  if (!draft.imageBlob || !draft.photoMeta) {
    return null;
  }

  return {
    blob: draft.imageBlob,
    mimeType: draft.photoMeta.mimeType,
    fileExtension: draft.photoMeta.fileExtension,
    widthPx: draft.photoMeta.widthPx,
    heightPx: draft.photoMeta.heightPx,
    byteSize: draft.photoMeta.byteSize,
    originalSizeBytes: draft.photoMeta.originalSizeBytes,
    sha256Checksum: draft.photoMeta.sha256Checksum,
    perceptualHash: draft.photoMeta.perceptualHash,
    perceptualHashAlgorithm: draft.photoMeta.perceptualHashAlgorithm,
    previewUrl: URL.createObjectURL(draft.imageBlob),
    captureSource: draft.photoMeta.captureSource,
    originalFileName: draft.photoMeta.originalFileName,
  };
}

function extractPhotoMetadata(
  image: CompressedEvidenceImage | null,
): OfflineDraftPhotoMetadata | null {
  if (!image) {
    return null;
  }
  return {
    mimeType: image.mimeType,
    fileExtension: image.fileExtension,
    widthPx: image.widthPx,
    heightPx: image.heightPx,
    byteSize: image.byteSize,
    originalSizeBytes: image.originalSizeBytes,
    sha256Checksum: image.sha256Checksum,
    perceptualHash: image.perceptualHash,
    perceptualHashAlgorithm: image.perceptualHashAlgorithm,
    captureSource: image.captureSource,
    originalFileName: image.originalFileName,
  };
}

async function readRawRecordsForUser(
  store: IDBObjectStore,
  ownerUserId: string,
): Promise<OfflineHazardDraftRecord[]> {
  if (typeof IDBKeyRange !== "undefined" && store.indexNames.contains("ownerUserId")) {
    const idx = store.index("ownerUserId");
    const rows = (await requestToPromise(
      idx.getAll(IDBKeyRange.only(ownerUserId)),
    )) as OfflineHazardDraftRecord[];
    return Array.isArray(rows) ? rows.filter((r) => r.ownerUserId === ownerUserId) : [];
  }

  const all = (await requestToPromise(store.getAll())) as OfflineHazardDraftRecord[];
  return Array.isArray(all) ? all.filter((r) => r.ownerUserId === ownerUserId) : [];
}

/**
 * Removes expired local drafts belonging strictly to `ownerUserId`.
 */
export async function purgeExpiredDraftsForUser(ownerUserId: string): Promise<number> {
  if (!ownerUserId || !isOfflineDraftStorageAvailable()) {
    return 0;
  }

  const db = await openOfflineDatabase();
  try {
    const tx = db.transaction(HAZARD_DRAFTS_STORE, "readwrite");
    const store = tx.objectStore(HAZARD_DRAFTS_STORE);
    const records = await readRawRecordsForUser(store, ownerUserId);
    const nowMs = Date.now();
    let purged = 0;

    for (const record of records) {
      if (isExpiredRecord(record, nowMs)) {
        store.delete(record.id);
        purged += 1;
      }
    }

    await transactionDonePromise(tx);
    return purged;
  } finally {
    db.close();
  }
}

export async function listOfflineDraftsForUser(
  ownerUserId: string,
): Promise<OfflineStoreResult<OfflineHazardDraftRecord[]>> {
  if (!ownerUserId) {
    return {
      ok: false,
      data: null,
      errorCode: "ownership_mismatch",
      errorMessage: "Authenticated user ID is required.",
    };
  }
  if (!isOfflineDraftStorageAvailable()) {
    return {
      ok: false,
      data: null,
      errorCode: "indexeddb_unavailable",
      errorMessage: "Browser IndexedDB storage is unavailable.",
    };
  }

  let db: IDBDatabase | null = null;
  try {
    db = await openOfflineDatabase();
    const tx = db.transaction(HAZARD_DRAFTS_STORE, "readwrite");
    const store = tx.objectStore(HAZARD_DRAFTS_STORE);
    const records = await readRawRecordsForUser(store, ownerUserId);
    const nowMs = Date.now();
    const active: OfflineHazardDraftRecord[] = [];

    for (const record of records) {
      if (isExpiredRecord(record, nowMs)) {
        store.delete(record.id);
      } else {
        active.push(record);
      }
    }

    await transactionDonePromise(tx);
    active.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
    return { ok: true, data: active, errorCode: null, errorMessage: null };
  } catch (error) {
    const classified = classifyStorageError(error);
    return {
      ok: false,
      data: null,
      errorCode: classified.code,
      errorMessage: classified.message,
    };
  } finally {
    db?.close();
  }
}

export async function countOfflineDraftsForUser(ownerUserId: string): Promise<number> {
  if (!ownerUserId || !isOfflineDraftStorageAvailable()) {
    return 0;
  }
  const result = await listOfflineDraftsForUser(ownerUserId);
  return result.ok && result.data ? result.data.length : 0;
}

export async function getOfflineDraftForUser(
  draftId: string,
  ownerUserId: string,
): Promise<OfflineStoreResult<OfflineHazardDraftRecord>> {
  if (!ownerUserId) {
    return {
      ok: false,
      data: null,
      errorCode: "ownership_mismatch",
      errorMessage: "Authenticated user ID is required.",
    };
  }
  if (!isOfflineDraftStorageAvailable()) {
    return {
      ok: false,
      data: null,
      errorCode: "indexeddb_unavailable",
      errorMessage: "Browser IndexedDB storage is unavailable.",
    };
  }

  let db: IDBDatabase | null = null;
  try {
    db = await openOfflineDatabase();
    const tx = db.transaction(HAZARD_DRAFTS_STORE, "readonly");
    const store = tx.objectStore(HAZARD_DRAFTS_STORE);
    const existing = (await requestToPromise(store.get(draftId))) as
      OfflineHazardDraftRecord | undefined;
    await transactionDonePromise(tx);

    if (!existing) {
      return {
        ok: false,
        data: null,
        errorCode: "not_found",
        errorMessage: "Offline draft not found.",
      };
    }

    if (existing.ownerUserId !== ownerUserId) {
      return {
        ok: false,
        data: null,
        errorCode: "ownership_mismatch",
        errorMessage: "This offline draft belongs to another account.",
      };
    }

    if (isExpiredRecord(existing)) {
      await deleteOfflineDraftForUser(draftId, ownerUserId);
      return {
        ok: false,
        data: null,
        errorCode: "not_found",
        errorMessage: "Offline draft expired and was removed.",
      };
    }

    return { ok: true, data: existing, errorCode: null, errorMessage: null };
  } catch (error) {
    const classified = classifyStorageError(error);
    return {
      ok: false,
      data: null,
      errorCode: classified.code,
      errorMessage: classified.message,
    };
  } finally {
    db?.close();
  }
}

export async function saveOfflineDraftForUser(
  input: SaveOfflineDraftInput,
): Promise<OfflineStoreResult<OfflineHazardDraftRecord>> {
  if (!input.ownerUserId) {
    return {
      ok: false,
      data: null,
      errorCode: "ownership_mismatch",
      errorMessage: "Authenticated user ID is required to save drafts.",
    };
  }
  if (!isOfflineDraftStorageAvailable()) {
    return {
      ok: false,
      data: null,
      errorCode: "indexeddb_unavailable",
      errorMessage: "Browser IndexedDB storage is unavailable.",
    };
  }

  let db: IDBDatabase | null = null;
  try {
    db = await openOfflineDatabase();
    const tx = db.transaction(HAZARD_DRAFTS_STORE, "readwrite");
    const store = tx.objectStore(HAZARD_DRAFTS_STORE);
    const now = new Date();
    const nowIso = now.toISOString();
    const expiresIso = new Date(now.getTime() + DRAFT_TTL_MS).toISOString();

    const targetId = input.draftId?.trim() || createDraftUuid();
    const existingTarget = (await requestToPromise(store.get(targetId))) as
      OfflineHazardDraftRecord | undefined;

    if (existingTarget && existingTarget.ownerUserId !== input.ownerUserId) {
      tx.abort();
      return {
        ok: false,
        data: null,
        errorCode: "ownership_mismatch",
        errorMessage: "Cannot overwrite a local draft belonging to another account.",
      };
    }

    const userRecords = await readRawRecordsForUser(store, input.ownerUserId);
    const nowMs = now.getTime();
    const activeOtherRecords: OfflineHazardDraftRecord[] = [];
    for (const row of userRecords) {
      if (isExpiredRecord(row, nowMs)) {
        store.delete(row.id);
      } else if (row.id !== targetId) {
        activeOtherRecords.push(row);
      }
    }

    if (activeOtherRecords.length >= MAX_DRAFTS_PER_ACCOUNT) {
      tx.abort();
      return {
        ok: false,
        data: null,
        errorCode: "draft_limit_reached",
        errorMessage: `Maximum of ${MAX_DRAFTS_PER_ACCOUNT} saved drafts reached on this device.`,
      };
    }

    const incomingBlobBytes = input.image?.byteSize ?? 0;
    const otherBytes = activeOtherRecords.reduce(
      (sum, row) => sum + (row.photoMeta?.byteSize ?? 0),
      0,
    );
    if (otherBytes + incomingBlobBytes > MAX_TOTAL_DRAFT_BYTES_PER_ACCOUNT) {
      tx.abort();
      return {
        ok: false,
        data: null,
        errorCode: "quota_exceeded",
        errorMessage: "Local draft storage limit reached. Delete or sync an older draft first.",
      };
    }

    const photoMeta = extractPhotoMetadata(input.image);
    const isComplete =
      input.categoryId.trim().length > 0 &&
      input.latitude !== null &&
      Number.isFinite(input.latitude) &&
      input.longitude !== null &&
      Number.isFinite(input.longitude) &&
      input.locationSource !== null &&
      input.image !== null;

    const record: OfflineHazardDraftRecord = {
      id: targetId,
      ownerUserId: input.ownerUserId,
      idempotencyKey: input.idempotencyKey,
      categoryId: input.categoryId,
      categoryNameEn: input.categoryNameEn,
      categoryNameTe: input.categoryNameTe,
      latitude: input.latitude,
      longitude: input.longitude,
      locationSource: input.locationSource,
      gpsAccuracyMeters: input.gpsAccuracyMeters,
      clientCapturedAt: input.clientCapturedAt,
      description: input.description,
      landmarkNote: input.landmarkNote,
      imageBlob: input.image ? input.image.blob : null,
      photoMeta,
      recoveryDraft: input.recoveryDraft,
      syncStatus: isComplete ? "ready" : "draft",
      lastSyncErrorCode: null,
      lastSyncErrorMessage: null,
      lastSyncAttemptAt: existingTarget?.lastSyncAttemptAt ?? null,
      createdAt: existingTarget?.createdAt ?? nowIso,
      updatedAt: nowIso,
      expiresAt: expiresIso,
    };

    store.put(record);
    await transactionDonePromise(tx);
    return { ok: true, data: record, errorCode: null, errorMessage: null };
  } catch (error) {
    const classified = classifyStorageError(error);
    return {
      ok: false,
      data: null,
      errorCode: classified.code,
      errorMessage: classified.message,
    };
  } finally {
    db?.close();
  }
}

export async function updateOfflineDraftSyncState(
  draftId: string,
  ownerUserId: string,
  patch: OfflineDraftSyncPatch,
): Promise<OfflineStoreResult<OfflineHazardDraftRecord>> {
  if (!ownerUserId) {
    return {
      ok: false,
      data: null,
      errorCode: "ownership_mismatch",
      errorMessage: "Authenticated user ID is required.",
    };
  }
  if (!isOfflineDraftStorageAvailable()) {
    return {
      ok: false,
      data: null,
      errorCode: "indexeddb_unavailable",
      errorMessage: "Browser IndexedDB storage is unavailable.",
    };
  }

  let db: IDBDatabase | null = null;
  try {
    db = await openOfflineDatabase();
    const tx = db.transaction(HAZARD_DRAFTS_STORE, "readwrite");
    const store = tx.objectStore(HAZARD_DRAFTS_STORE);
    const existing = (await requestToPromise(store.get(draftId))) as
      OfflineHazardDraftRecord | undefined;

    if (!existing) {
      tx.abort();
      return {
        ok: false,
        data: null,
        errorCode: "not_found",
        errorMessage: "Offline draft not found.",
      };
    }

    if (existing.ownerUserId !== ownerUserId) {
      tx.abort();
      return {
        ok: false,
        data: null,
        errorCode: "ownership_mismatch",
        errorMessage: "Cannot modify a local draft belonging to another account.",
      };
    }

    const updated: OfflineHazardDraftRecord = {
      ...existing,
      recoveryDraft:
        patch.recoveryDraft !== undefined ? patch.recoveryDraft : existing.recoveryDraft,
      syncStatus: patch.syncStatus ?? existing.syncStatus,
      lastSyncErrorCode:
        patch.lastSyncErrorCode !== undefined
          ? patch.lastSyncErrorCode
          : existing.lastSyncErrorCode,
      lastSyncErrorMessage:
        patch.lastSyncErrorMessage !== undefined
          ? patch.lastSyncErrorMessage
          : existing.lastSyncErrorMessage,
      lastSyncAttemptAt:
        patch.lastSyncAttemptAt !== undefined
          ? patch.lastSyncAttemptAt
          : existing.lastSyncAttemptAt,
      updatedAt: new Date().toISOString(),
    };

    store.put(updated);
    await transactionDonePromise(tx);
    return { ok: true, data: updated, errorCode: null, errorMessage: null };
  } catch (error) {
    const classified = classifyStorageError(error);
    return {
      ok: false,
      data: null,
      errorCode: classified.code,
      errorMessage: classified.message,
    };
  } finally {
    db?.close();
  }
}

export async function deleteOfflineDraftForUser(
  draftId: string,
  ownerUserId: string,
): Promise<OfflineStoreResult<void>> {
  if (!ownerUserId) {
    return {
      ok: false,
      data: null,
      errorCode: "ownership_mismatch",
      errorMessage: "Authenticated user ID is required.",
    };
  }
  if (!isOfflineDraftStorageAvailable()) {
    return {
      ok: false,
      data: null,
      errorCode: "indexeddb_unavailable",
      errorMessage: "Browser IndexedDB storage is unavailable.",
    };
  }

  let db: IDBDatabase | null = null;
  try {
    db = await openOfflineDatabase();
    const tx = db.transaction(HAZARD_DRAFTS_STORE, "readwrite");
    const store = tx.objectStore(HAZARD_DRAFTS_STORE);
    const existing = (await requestToPromise(store.get(draftId))) as
      OfflineHazardDraftRecord | undefined;

    if (!existing) {
      await transactionDonePromise(tx);
      return { ok: true, data: null, errorCode: null, errorMessage: null };
    }

    if (existing.ownerUserId !== ownerUserId) {
      tx.abort();
      return {
        ok: false,
        data: null,
        errorCode: "ownership_mismatch",
        errorMessage: "Cannot delete a local draft belonging to another account.",
      };
    }

    store.delete(draftId);
    await transactionDonePromise(tx);
    return { ok: true, data: null, errorCode: null, errorMessage: null };
  } catch (error) {
    const classified = classifyStorageError(error);
    return {
      ok: false,
      data: null,
      errorCode: classified.code,
      errorMessage: classified.message,
    };
  } finally {
    db?.close();
  }
}

export async function clearOfflineDraftsForUser(
  ownerUserId: string,
): Promise<OfflineStoreResult<number>> {
  if (!ownerUserId || !isOfflineDraftStorageAvailable()) {
    return { ok: true, data: 0, errorCode: null, errorMessage: null };
  }

  let db: IDBDatabase | null = null;
  try {
    db = await openOfflineDatabase();
    const tx = db.transaction(HAZARD_DRAFTS_STORE, "readwrite");
    const store = tx.objectStore(HAZARD_DRAFTS_STORE);
    const rows = await readRawRecordsForUser(store, ownerUserId);

    for (const row of rows) {
      store.delete(row.id);
    }

    await transactionDonePromise(tx);
    return { ok: true, data: rows.length, errorCode: null, errorMessage: null };
  } catch (error) {
    const classified = classifyStorageError(error);
    return {
      ok: false,
      data: null,
      errorCode: classified.code,
      errorMessage: classified.message,
    };
  } finally {
    db?.close();
  }
}
