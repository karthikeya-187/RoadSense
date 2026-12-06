import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext, type AuthContextValue } from "@/features/auth/context/authContextStore";
import * as authService from "@/features/auth/services/authService";
import type * as mapService from "@/features/map/services/mapService";
import type { HazardCategoryRow } from "@/features/map/types";
import { ConnectivityStatusBar } from "@/features/offline/components/ConnectivityStatusBar";
import { ConnectivityProvider } from "@/features/offline/context/ConnectivityContext";
import { saveCachedHazardCategories } from "@/features/offline/services/categoryCache";
import {
  DRAFT_TTL_MS,
  getOfflineDraftForUser,
  listOfflineDraftsForUser,
  MAX_DRAFTS_PER_ACCOUNT,
  saveOfflineDraftForUser,
  setIndexedDbFactoryForTesting,
  updateOfflineDraftSyncState,
} from "@/features/offline/services/offlineDraftStore";
import { syncOfflineDraftById } from "@/features/offline/services/offlineSyncService";
import { classifyRequestForSwCache } from "@/features/offline/utils/swCachePolicy";
import * as reportingService from "@/features/reporting/services/reportingService";
import type { CompressedEvidenceImage, ReportingEligibility } from "@/features/reporting/types";
import { ThemeProvider } from "@/features/theme/ThemeContext";
import i18n from "@/i18n";
import { AccountPage } from "@/pages/AccountPage";
import { MyReportsPage } from "@/pages/MyReportsPage";
import { ReportHazardPage } from "@/pages/ReportHazardPage";

vi.mock("@/features/map/services/mapService", async () => {
  const actual = await vi.importActual<typeof mapService>("@/features/map/services/mapService");
  return {
    ...actual,
    fetchHazardCategories: vi.fn(),
  };
});

vi.mock("@/features/reporting/services/reportingService", async () => {
  const actual = await vi.importActual<typeof reportingService>(
    "@/features/reporting/services/reportingService",
  );
  return {
    ...actual,
    fetchReportingEligibility: vi.fn(),
    submitHazardReportWorkflow: vi.fn(),
    fetchMyReports: vi.fn(),
    discardDraftReport: vi.fn(),
  };
});

vi.mock("@/features/repairs/services/repairsService", () => ({
  fetchMyRepairActivity: vi.fn().mockResolvedValue({
    ok: true,
    data: [],
    errorCode: null,
    errorMessage: null,
  }),
  withdrawRepairClaim: vi.fn(),
}));

const mockedMapService = vi.mocked(await import("@/features/map/services/mapService"));
const mockedReportingService = vi.mocked(reportingService);

const SAMPLE_CATEGORIES: HazardCategoryRow[] = [
  {
    id: "11111111-1111-4111-8111-111111111111",
    code: "pothole",
    translation_key: "hazards.categories.pothole",
    name_en: "Pothole",
    name_te: "రహదారి గుంత",
    display_order: 1,
    requires_baseline_evidence: false,
    requires_manual_verification: false,
  },
];

const ELIGIBLE_PILOT: ReportingEligibility = {
  isEligible: true,
  eligibilityReason: "eligible",
  publicReportingEnabled: false,
  pilotAreaId: "4e807895-748d-474a-8c3a-e54e692dab58",
  pilotAreaCode: "india_in",
  coverageMode: "verified_polygon",
  coverageCenterLatitude: 22.5937,
  coverageCenterLongitude: 78.9629,
  coverageRadiusMeters: 0,
  maxReportsPerHour: 3,
  maxReportsPerDay: 8,
  maxActiveDrafts: 3,
  maxImageBytes: 1_048_576,
  reportsLastHour: 0,
  reportsLastDay: 0,
  activeDrafts: 0,
};

function makeFakeImage(sizeBytes = 64_000): CompressedEvidenceImage {
  const bytes = new Uint8Array(Math.min(sizeBytes, 512));
  const blob = new Blob([bytes], { type: "image/webp" });
  Object.defineProperty(blob, "size", { value: sizeBytes });
  return {
    blob,
    mimeType: "image/webp",
    fileExtension: "webp",
    widthPx: 1280,
    heightPx: 960,
    byteSize: sizeBytes,
    originalSizeBytes: sizeBytes * 2,
    sha256Checksum: "a".repeat(64),
    perceptualHash: "f0f0f0f0f0f0f0f0",
    perceptualHashAlgorithm: "dhash_v2",
    previewUrl: "blob:http://localhost:5173/mock-preview",
    captureSource: "camera_capture",
    originalFileName: "hazard.jpg",
  };
}

function createInMemoryIndexedDbFactory(options?: { failPutWithQuota?: boolean }) {
  const databases = new Map<string, Map<string, Map<string, Record<string, unknown>>>>();

  const makeReq = <T,>() => {
    const req = {
      result: undefined as unknown as T,
      error: null as DOMException | null,
      onsuccess: null as ((ev: Event) => void) | null,
      onerror: null as ((ev: Event) => void) | null,
      onupgradeneeded: null as ((ev: IDBVersionChangeEvent) => void) | null,
    };
    return req;
  };

  const factory = {
    open(dbName: string) {
      const openReq = makeReq<IDBDatabase>();
      let dbStores = databases.get(dbName);
      const isNew = !dbStores;
      if (!dbStores) {
        dbStores = new Map();
        databases.set(dbName, dbStores);
      }

      const dbWrapper = {
        get objectStoreNames() {
          const names = Array.from(dbStores.keys());
          return {
            contains: (name: string) => names.includes(name),
            length: names.length,
          } as unknown as DOMStringList;
        },
        createObjectStore(storeName: string) {
          if (!dbStores.has(storeName)) {
            dbStores.set(storeName, new Map());
          }
          return {
            createIndex: () => ({}) as IDBIndex,
          } as unknown as IDBObjectStore;
        },
        transaction(storeName: string) {
          const storeMap = dbStores.get(storeName) ?? new Map<string, Record<string, unknown>>();
          dbStores.set(storeName, storeMap);
          let aborted = false;
          let failed = false;
          let commitTimer: ReturnType<typeof setTimeout> | null = null;

          const scheduleAutoCommit = () => {
            if (commitTimer !== null) {
              clearTimeout(commitTimer);
            }
            commitTimer = setTimeout(() => {
              commitTimer = null;
              if (!aborted && !failed) {
                txWrapper.oncomplete?.(new Event("complete"));
              }
            }, 0);
          };

          const txWrapper = {
            error: null as DOMException | null,
            oncomplete: null as ((ev: Event) => void) | null,
            onerror: null as ((ev: Event) => void) | null,
            onabort: null as ((ev: Event) => void) | null,
            abort() {
              aborted = true;
              if (commitTimer !== null) {
                clearTimeout(commitTimer);
                commitTimer = null;
              }
              queueMicrotask(() => {
                txWrapper.onabort?.(new Event("abort"));
              });
            },
            objectStore() {
              const bumpCommit = () => {
                scheduleAutoCommit();
              };

              return {
                indexNames: {
                  contains: (idx: string) => idx === "ownerUserId",
                },
                index(idxName: string) {
                  return {
                    getAll(range?: IDBKeyRange) {
                      const req = makeReq<unknown[]>();
                      queueMicrotask(() => {
                        const targetOwner =
                          idxName === "ownerUserId" && range
                            ? ((range as unknown as { lower?: unknown }).lower ?? range)
                            : undefined;
                        const values = Array.from(storeMap.values()).filter((rec) =>
                          targetOwner !== undefined ? rec.ownerUserId === targetOwner : true,
                        );
                        req.result = values.map((v) => ({ ...v }));
                        req.onsuccess?.(new Event("success"));
                        bumpCommit();
                      });
                      return req as unknown as IDBRequest<unknown[]>;
                    },
                  } as unknown as IDBIndex;
                },
                get(key: string) {
                  const req = makeReq<unknown>();
                  queueMicrotask(() => {
                    const row = storeMap.get(key);
                    req.result = row ? { ...row } : undefined;
                    req.onsuccess?.(new Event("success"));
                    bumpCommit();
                  });
                  return req as unknown as IDBRequest<unknown>;
                },
                getAll() {
                  const req = makeReq<unknown[]>();
                  queueMicrotask(() => {
                    req.result = Array.from(storeMap.values()).map((v) => ({ ...v }));
                    req.onsuccess?.(new Event("success"));
                    bumpCommit();
                  });
                  return req as unknown as IDBRequest<unknown[]>;
                },
                put(value: Record<string, unknown>) {
                  const req = makeReq<IDBValidKey>();
                  queueMicrotask(() => {
                    if (options?.failPutWithQuota) {
                      failed = true;
                      if (commitTimer !== null) {
                        clearTimeout(commitTimer);
                        commitTimer = null;
                      }
                      const domErr = new DOMException(
                        "Quota exceeded on local device",
                        "QuotaExceededError",
                      );
                      req.error = domErr;
                      txWrapper.error = domErr;
                      req.onerror?.(new Event("error"));
                      txWrapper.onerror?.(new Event("error"));
                      return;
                    }
                    const id = String(value.id);
                    storeMap.set(id, { ...value });
                    req.result = id;
                    req.onsuccess?.(new Event("success"));
                    bumpCommit();
                  });
                  return req as unknown as IDBRequest<IDBValidKey>;
                },
                delete(key: string) {
                  const req = makeReq<undefined>();
                  queueMicrotask(() => {
                    storeMap.delete(key);
                    req.result = undefined;
                    req.onsuccess?.(new Event("success"));
                    bumpCommit();
                  });
                  return req as unknown as IDBRequest<undefined>;
                },
              } as unknown as IDBObjectStore;
            },
          };

          return txWrapper as unknown as IDBTransaction;
        },
        close() {},
      };

      queueMicrotask(() => {
        openReq.result = dbWrapper as unknown as IDBDatabase;
        if (isNew) {
          openReq.onupgradeneeded?.(new Event("upgradeneeded") as unknown as IDBVersionChangeEvent);
        }
        openReq.onsuccess?.(new Event("success"));
      });

      return openReq as unknown as IDBOpenDBRequest;
    },
  } as unknown as IDBFactory;

  return {
    factory,
    seedRawRecord(dbName: string, storeName: string, id: string, record: Record<string, unknown>) {
      let dbStores = databases.get(dbName);
      if (!dbStores) {
        dbStores = new Map();
        databases.set(dbName, dbStores);
      }
      let storeMap = dbStores.get(storeName);
      if (!storeMap) {
        storeMap = new Map();
        dbStores.set(storeName, storeMap);
      }
      storeMap.set(id, { ...record });
    },
  };
}

function makeAuthContextValue(userId: string | null, signOutSpy = vi.fn()): AuthContextValue {
  return {
    status: userId ? "authenticated" : "unauthenticated",
    session: null,
    user: userId
      ? ({
          id: userId,
          email: `${userId}@example.com`,
          email_confirmed_at: "2026-12-01T00:00:00Z",
          created_at: "2026-11-20T00:00:00Z",
        } as AuthContextValue["user"])
      : null,
    profile: userId
      ? {
          id: userId,
          displayName: `Citizen ${userId}`,
          preferredLanguage: "en",
          createdAt: "2026-11-20T00:00:00Z",
          updatedAt: "2026-11-20T00:00:00Z",
        }
      : null,
    roles: userId ? [{ role: "citizen", assignedAt: "2026-11-20T00:00:00Z" }] : [],
    pendingVerificationEmail: "",
    isGoogleOAuthAvailable: true,
    isGoogleOAuthChecking: false,
    isAccountLoading: false,
    errorKey: null,
    isPasswordRecoveryActive: false,
    ensureAuthClientReady: () => Promise.resolve(),
    setPendingVerificationEmail: () => {},
    enterPasswordRecovery: () => {},
    clearPasswordRecovery: () => {},
    refreshAccount: () => Promise.resolve(),
    updateProfile: () => Promise.resolve({ ok: true, errorKey: null }),
    signOut: signOutSpy,
    retryAuthInitialization: () => {},
  };
}

function renderOfflineApp(route: string, authValue: AuthContextValue) {
  return render(
    <I18nextProvider i18n={i18n}>
      <ThemeProvider>
        <AuthContext.Provider value={authValue}>
          <ConnectivityProvider>
            <MemoryRouter initialEntries={[route]}>
              <ConnectivityStatusBar />
              <Routes>
                <Route path="/report" element={<ReportHazardPage />} />
                <Route path="/my-reports" element={<MyReportsPage />} />
                <Route path="/my-reports/:reportId" element={<div data-testid="detail-view" />} />
                <Route path="/account" element={<AccountPage />} />
                <Route path="/login" element={<div data-testid="login-view" />} />
              </Routes>
            </MemoryRouter>
          </ConnectivityProvider>
        </AuthContext.Provider>
      </ThemeProvider>
    </I18nextProvider>,
  );
}

describe("Phase 13 Offline Support, PWA Cache Rules & Account Draft Isolation", () => {
  let idbMock: ReturnType<typeof createInMemoryIndexedDbFactory>;

  beforeAll(() => {
    if (!globalThis.URL.createObjectURL) {
      globalThis.URL.createObjectURL = vi.fn(() => "blob:http://localhost/mock-draft-thumb");
    }
    if (!globalThis.URL.revokeObjectURL) {
      globalThis.URL.revokeObjectURL = vi.fn();
    }
  });

  beforeEach(async () => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    await i18n.changeLanguage("en");
    Object.defineProperty(navigator, "onLine", { configurable: true, value: true });

    idbMock = createInMemoryIndexedDbFactory();
    setIndexedDbFactoryForTesting(idbMock.factory);

    mockedMapService.fetchHazardCategories.mockResolvedValue({
      ok: true,
      categories: SAMPLE_CATEGORIES,
      errorType: null,
    });
    mockedReportingService.fetchReportingEligibility.mockResolvedValue({
      ok: true,
      data: ELIGIBLE_PILOT,
      errorCode: null,
      errorMessage: null,
    });
    mockedReportingService.fetchMyReports.mockResolvedValue({
      ok: true,
      errorCode: null,
      errorMessage: null,
      data: { totalCount: 0, reports: [] },
    });
    mockedReportingService.discardDraftReport.mockResolvedValue(undefined);
  });

  afterEach(() => {
    setIndexedDbFactoryForTesting(null);
    Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
  });

  it("saves, updates, expires, enforces caps, and isolates IndexedDB drafts strictly per account", async () => {
    const img = makeFakeImage(48_000);

    // Save an unfinished draft for user-a (photo + landmark only, no coordinates yet)
    const unfinished = await saveOfflineDraftForUser({
      ownerUserId: "user-a",
      idempotencyKey: "idem-a-1",
      categoryId: SAMPLE_CATEGORIES[0]!.id,
      categoryNameEn: "Pothole",
      categoryNameTe: "రహదారి గుంత",
      latitude: null,
      longitude: null,
      locationSource: null,
      gpsAccuracyMeters: null,
      clientCapturedAt: null,
      description: "",
      landmarkNote: "Near Trunk Road",
      image: img,
      recoveryDraft: null,
    });

    expect(unfinished.ok).toBe(true);
    expect(unfinished.data?.syncStatus).toBe("draft");

    // Account B on same device sees zero drafts and receives ownership_mismatch on direct access
    const listB = await listOfflineDraftsForUser("user-b");
    expect(listB.ok).toBe(true);
    expect(listB.data).toHaveLength(0);

    const getB = await getOfflineDraftForUser(unfinished.data!.id, "user-b");
    expect(getB.ok).toBe(false);
    expect(getB.errorCode).toBe("ownership_mismatch");

    const updateB = await updateOfflineDraftSyncState(unfinished.data!.id, "user-b", {
      syncStatus: "failed",
    });
    expect(updateB.ok).toBe(false);
    expect(updateB.errorCode).toBe("ownership_mismatch");

    // Seed an expired draft for user-a (older than 7-day TTL) and verify auto-purge on list
    idbMock.seedRawRecord("roadsense_offline_v1", "hazard_drafts", "expired-a", {
      ...unfinished.data!,
      id: "expired-a",
      expiresAt: new Date(Date.now() - DRAFT_TTL_MS).toISOString(),
    });

    const listA = await listOfflineDraftsForUser("user-a");
    expect(listA.ok).toBe(true);
    expect(listA.data).toHaveLength(1);
    expect(listA.data![0]?.id).toBe(unfinished.data!.id);

    // Enforces MAX_DRAFTS_PER_ACCOUNT = 10 cleanly
    for (let idx = 2; idx <= MAX_DRAFTS_PER_ACCOUNT; idx += 1) {
      const res = await saveOfflineDraftForUser({
        ownerUserId: "user-a",
        idempotencyKey: `idem-a-${idx}`,
        categoryId: SAMPLE_CATEGORIES[0]!.id,
        categoryNameEn: "Pothole",
        categoryNameTe: "రహదారి గుంత",
        latitude: 14.44937,
        longitude: 79.98737,
        locationSource: "manual_pin",
        gpsAccuracyMeters: null,
        clientCapturedAt: "2026-12-05T10:00:00Z",
        description: "Test crack",
        landmarkNote: "Junction",
        image: makeFakeImage(12_000),
        recoveryDraft: null,
      });
      expect(res.ok).toBe(true);
    }

    const overflow = await saveOfflineDraftForUser({
      ownerUserId: "user-a",
      idempotencyKey: "idem-a-overflow",
      categoryId: SAMPLE_CATEGORIES[0]!.id,
      categoryNameEn: "Pothole",
      categoryNameTe: "రహదారి గుంత",
      latitude: 14.44937,
      longitude: 79.98737,
      locationSource: "manual_pin",
      gpsAccuracyMeters: null,
      clientCapturedAt: "2026-12-05T10:00:00Z",
      description: "",
      landmarkNote: "11th draft",
      image: makeFakeImage(10_000),
      recoveryDraft: null,
    });
    expect(overflow.ok).toBe(false);
    expect(overflow.errorCode).toBe("draft_limit_reached");
  });

  it("handles browser QuotaExceededError without crashing", async () => {
    const quotaFactory = createInMemoryIndexedDbFactory({ failPutWithQuota: true }).factory;
    setIndexedDbFactoryForTesting(quotaFactory);

    const res = await saveOfflineDraftForUser({
      ownerUserId: "user-a",
      idempotencyKey: "idem-quota",
      categoryId: SAMPLE_CATEGORIES[0]!.id,
      categoryNameEn: "Pothole",
      categoryNameTe: "రహదారి గుంత",
      latitude: 14.44937,
      longitude: 79.98737,
      locationSource: "manual_pin",
      gpsAccuracyMeters: null,
      clientCapturedAt: null,
      description: "",
      landmarkNote: "Near circle",
      image: makeFakeImage(20_000),
      recoveryDraft: null,
    });

    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe("quota_exceeded");
  });

  it("revalidates auth/quotas on sync, preserves recoveryDraft and idempotencyKey across failures, and removes local blob only on confirmed success", async () => {
    const saved = await saveOfflineDraftForUser({
      ownerUserId: "user-a",
      idempotencyKey: "idem-sync-123",
      categoryId: SAMPLE_CATEGORIES[0]!.id,
      categoryNameEn: "Pothole",
      categoryNameTe: "రహదారి గుంత",
      latitude: 14.44937,
      longitude: 79.98737,
      locationSource: "browser_gps",
      gpsAccuracyMeters: 10,
      clientCapturedAt: "2026-12-05T09:00:00Z",
      description: "Deep pothole",
      landmarkNote: "Pogathota",
      image: makeFakeImage(32_000),
      recoveryDraft: null,
    });
    expect(saved.ok).toBe(true);
    const draftId = saved.data!.id;

    // 1. Offline guard preserves draft
    Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
    const offlineAttempt = await syncOfflineDraftById({
      draftId,
      expectedUserId: "user-a",
    });
    expect(offlineAttempt.ok).toBe(false);
    expect(offlineAttempt.errorCode).toBe("offline");

    // 2. Online, expired auth session preserves draft cleanly
    Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
    vi.spyOn(authService, "getLazySupabaseClient").mockResolvedValue({
      auth: {
        getUser: vi.fn().mockResolvedValue({
          data: { user: null },
          error: { message: "JWT expired" },
        }),
      },
    } as never);

    const expiredAttempt = await syncOfflineDraftById({
      draftId,
      expectedUserId: "user-a",
    });
    expect(expiredAttempt.ok).toBe(false);
    expect(expiredAttempt.errorCode).toBe("auth_expired");
    expect((await getOfflineDraftForUser(draftId, "user-a")).data?.imageBlob).not.toBeNull();

    // 3. Valid session, server quota reached preserves draft
    vi.spyOn(authService, "getLazySupabaseClient").mockResolvedValue({
      auth: {
        getUser: vi.fn().mockResolvedValue({
          data: { user: { id: "user-a" } },
          error: null,
        }),
      },
    } as never);
    mockedReportingService.fetchReportingEligibility.mockResolvedValueOnce({
      ok: true,
      data: { ...ELIGIBLE_PILOT, reportsLastHour: ELIGIBLE_PILOT.maxReportsPerHour },
      errorCode: null,
      errorMessage: null,
    });
    const quotaAttempt = await syncOfflineDraftById({
      draftId,
      expectedUserId: "user-a",
    });
    expect(quotaAttempt.ok).toBe(false);
    expect(quotaAttempt.errorCode).toBe("rate_limit_hour");
    expect(mockedReportingService.submitHazardReportWorkflow).not.toHaveBeenCalled();

    // 4. Interrupted upload preserves partial recoveryDraft + identical idempotencyKey
    const partialRecovery = {
      idempotencyKey: "idem-sync-123",
      reportId: "99999999-9999-4999-8999-999999999999",
      storageBucket: "private-evidence-originals",
      objectPath: "user-a/99999999-9999-4999-8999-999999999999/hazard.webp",
      uploadedToStorage: true,
    };
    mockedReportingService.fetchReportingEligibility.mockResolvedValue({
      ok: true,
      data: ELIGIBLE_PILOT,
      errorCode: null,
      errorMessage: null,
    });
    mockedReportingService.submitHazardReportWorkflow.mockResolvedValueOnce({
      ok: false,
      data: null,
      errorCode: "network",
      errorMessage: "Connection dropped during finalize",
      recoveryDraft: partialRecovery,
    });

    const partialAttempt = await syncOfflineDraftById({
      draftId,
      expectedUserId: "user-a",
    });
    expect(partialAttempt.ok).toBe(false);
    expect(partialAttempt.errorCode).toBe("network");
    const afterFailure = await getOfflineDraftForUser(draftId, "user-a");
    expect(afterFailure.data?.recoveryDraft).toEqual(partialRecovery);
    expect(afterFailure.data?.syncStatus).toBe("failed");

    // 5. Retry reuses identical idempotencyKey + recoveryDraft and deletes local blob only on confirmed success
    mockedReportingService.submitHazardReportWorkflow.mockResolvedValueOnce({
      ok: true,
      errorCode: null,
      errorMessage: null,
      data: {
        reportId: partialRecovery.reportId,
        submissionState: "submitted",
        moderationState: "pending_review",
        submittedAt: "2026-12-05T10:15:00Z",
        imageId: "88888888-8888-4888-8888-888888888888",
        fileSizeBytes: 32000,
        alreadySubmitted: false,
        matchingStatus: "candidate_created",
      },
    });

    const successAttempt = await syncOfflineDraftById({
      draftId,
      expectedUserId: "user-a",
    });
    expect(successAttempt.ok).toBe(true);
    expect(mockedReportingService.submitHazardReportWorkflow).toHaveBeenLastCalledWith(
      expect.objectContaining({ idempotencyKey: "idem-sync-123" }),
      partialRecovery,
      undefined,
    );
    expect((await listOfflineDraftsForUser("user-a")).data).toHaveLength(0);
  });

  it("supports offline reporting UI with cached categories, coordinate inputs, reconnect notice, and manual submission without silent auto-submit", async () => {
    const user = userEvent.setup();
    saveCachedHazardCategories(SAMPLE_CATEGORIES);

    Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
    mockedMapService.fetchHazardCategories.mockResolvedValue({
      ok: false,
      categories: [],
      errorType: "network",
    });
    mockedReportingService.fetchReportingEligibility.mockResolvedValue({
      ok: false,
      data: null,
      errorCode: "network",
      errorMessage: "Failed to fetch",
    });

    renderOfflineApp("/report", makeAuthContextValue("user-a"));

    expect(
      await screen.findByText(
        /Offline draft mode: account eligibility, India coverage boundaries/i,
        {},
        { timeout: 4000 },
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(/Showing cached hazard categories/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Submit Hazard Report" })).toBeDisabled();

    await user.type(screen.getByLabelText(/Nearest junction or landmark/i), "Near Magunta Layout");
    await user.click(screen.getByRole("button", { name: "Save Draft Locally" }));

    expect(
      await screen.findByText(/Draft saved locally for your signed-in account/i),
    ).toBeInTheDocument();
    expect(await screen.findByText(/Saved Offline Drafts \(1 \/ 10\)/i)).toBeInTheDocument();

    // Simulate returning online: shows reconnect banner, NEVER silently calls submitHazardReportWorkflow
    mockedMapService.fetchHazardCategories.mockResolvedValue({
      ok: true,
      categories: SAMPLE_CATEGORIES,
      errorType: null,
    });
    mockedReportingService.fetchReportingEligibility.mockResolvedValue({
      ok: true,
      data: ELIGIBLE_PILOT,
      errorCode: null,
      errorMessage: null,
    });
    act(() => {
      Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
      window.dispatchEvent(new Event("online"));
    });

    expect(
      await screen.findByText(/Back online\. 1 saved local hazard draft\(s\) available/i),
    ).toBeInTheDocument();
    expect(mockedReportingService.submitHazardReportWorkflow).not.toHaveBeenCalled();

    // Telugu localization check for offline UI chrome
    await act(async () => {
      await i18n.changeLanguage("te");
    });
    expect(await screen.findByText(/ఇంటర్నెట్ కనెక్షన్ తిరిగి వచ్చింది/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /సేవ్ చేసిన డ్రాఫ్ట్‌ను నవీకరించండి/i })).toBeInTheDocument();
  });

  it("warns users with unsent local drafts before signing out and hides drafts across account switch", async () => {
    const user = userEvent.setup();
    const signOutMock = vi.fn().mockResolvedValue({ ok: true, errorKey: null });

    await saveOfflineDraftForUser({
      ownerUserId: "user-a",
      idempotencyKey: "idem-logout-1",
      categoryId: SAMPLE_CATEGORIES[0]!.id,
      categoryNameEn: "Pothole",
      categoryNameTe: "రహదారి గుంత",
      latitude: 14.44937,
      longitude: 79.98737,
      locationSource: "manual_pin",
      gpsAccuracyMeters: null,
      clientCapturedAt: null,
      description: "",
      landmarkNote: "Mini Bypass",
      image: makeFakeImage(24_000),
      recoveryDraft: null,
    });

    const firstRender = renderOfflineApp("/account", makeAuthContextValue("user-a", signOutMock));
    expect(await screen.findByText(/1 of 10 used/i, {}, { timeout: 4000 })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Sign out/i }));
    expect(
      await screen.findByText(/Unsent local drafts on this device \(1\)/i, {}, { timeout: 4000 }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Delete local drafts and sign out" }));
    await waitFor(() => {
      expect(signOutMock).toHaveBeenCalledTimes(1);
    });
    expect((await listOfflineDraftsForUser("user-a")).data).toHaveLength(0);

    firstRender.unmount();

    // Verify User A draft seeded on device is hidden on Account B MyReportsPage
    await saveOfflineDraftForUser({
      ownerUserId: "user-a",
      idempotencyKey: "idem-isolation-2",
      categoryId: SAMPLE_CATEGORIES[0]!.id,
      categoryNameEn: "Pothole",
      categoryNameTe: "రహదారి గుంత",
      latitude: 14.44937,
      longitude: 79.98737,
      locationSource: "manual_pin",
      gpsAccuracyMeters: null,
      clientCapturedAt: null,
      description: "",
      landmarkNote: "Secret User A Note",
      image: makeFakeImage(24_000),
      recoveryDraft: null,
    });

    renderOfflineApp("/my-reports", makeAuthContextValue("user-b"));
    expect(
      await screen.findByText(/No hazard reports submitted yet/i, {}, { timeout: 4000 }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Secret User A Note/i)).not.toBeInTheDocument();
  });

  it("enforces privacy-strict Service Worker cache boundaries excluding Supabase APIs, tokens, signed URLs, and OpenFreeMap tiles", () => {
    const appOrigin = "https://roadsense.pages.dev";

    expect(
      classifyRequestForSwCache({
        requestUrl: "https://roadsense.pages.dev/report",
        appOrigin,
        mode: "navigate",
      }),
    ).toBe("navigation_shell");

    expect(
      classifyRequestForSwCache({
        requestUrl: "https://roadsense.pages.dev/assets/index-abc123.js",
        appOrigin,
      }),
    ).toBe("static_asset");

    expect(
      classifyRequestForSwCache({
        requestUrl: "https://roadsense.pages.dev/icons/icon-192.png",
        appOrigin,
      }),
    ).toBe("static_asset");

    expect(
      classifyRequestForSwCache({
        requestUrl: "https://faquosrouhllgxumhxlz.supabase.co/rest/v1/hazard_reports",
        appOrigin,
      }),
    ).toBe("ignore_cross_origin");

    expect(
      classifyRequestForSwCache({
        requestUrl:
          "https://faquosrouhllgxumhxlz.supabase.co/storage/v1/object/sign/private-evidence-originals/x.webp?token=secret",
        appOrigin,
      }),
    ).toBe("ignore_cross_origin");

    expect(
      classifyRequestForSwCache({
        requestUrl: "https://tiles.openfreemap.org/planet/14/11834/7512.pbf",
        appOrigin,
      }),
    ).toBe("ignore_cross_origin");

    expect(
      classifyRequestForSwCache({
        requestUrl: "https://roadsense.pages.dev/auth/callback?code=pkce-123",
        appOrigin,
        mode: "navigate",
      }),
    ).toBe("ignore_private_api");

    expect(
      classifyRequestForSwCache({
        requestUrl: "https://roadsense.pages.dev/assets/chunk.js",
        appOrigin,
        hasAuthorizationHeader: true,
      }),
    ).toBe("ignore_auth_header");

    expect(
      classifyRequestForSwCache({
        requestUrl: "https://roadsense.pages.dev/report",
        appOrigin,
        method: "POST",
      }),
    ).toBe("ignore_non_get");
  });
});
