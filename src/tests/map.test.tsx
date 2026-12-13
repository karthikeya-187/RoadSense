import { act, render, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppRoutes } from "@/app/router";
import {
  INDIA_CAMERA_CENTER,
  MAX_BBOX_SPAN_DEGREES,
  OPENFREEMAP_STYLES,
} from "@/features/map/config/mapConfig";
import { useBrowserGeolocation } from "@/features/map/hooks/useBrowserGeolocation";
import { useHazardMapData } from "@/features/map/hooks/useHazardMapData";
import type {
  HazardCategoryRow,
  PilotCoverageMetadata,
  PublishedHazardMapRecord,
} from "@/features/map/types";
import {
  buildAccuracyCircleFeatureCollection,
  buildHazardsFeatureCollection,
  clampBoundsToSafeSpan,
} from "@/features/map/utils/geo";
import {
  attachMapReadinessLifecycle,
  invalidateOpenFreeMapStyleCache,
  resolveOpenFreeMapStyle,
} from "@/features/map/utils/openFreeMapStyle";
import type {
  fetchHazardCategories,
  fetchHazardVerificationSummary,
  fetchPilotCoverageMetadata,
  fetchPublishedHazardDetail,
  fetchPublishedHazardsInBbox,
  submitHazardVerification,
} from "@/features/map/services/mapService";
import { ThemeProvider } from "@/features/theme/ThemeContext";
import i18n from "@/i18n";

const mockFetchHazardCategories = vi.fn<typeof fetchHazardCategories>();
const mockFetchPilotCoverageMetadata = vi.fn<typeof fetchPilotCoverageMetadata>();
const mockFetchPublishedHazardsInBbox = vi.fn<typeof fetchPublishedHazardsInBbox>();
const mockFetchPublishedHazardDetail = vi.fn<typeof fetchPublishedHazardDetail>();
const mockFetchHazardVerificationSummary = vi.fn<typeof fetchHazardVerificationSummary>();
const mockSubmitHazardVerification = vi.fn<typeof submitHazardVerification>();

vi.mock("@/features/map/services/mapService", () => ({
  fetchHazardCategories: (...args: Parameters<typeof fetchHazardCategories>) =>
    mockFetchHazardCategories(...args),
  fetchPilotCoverageMetadata: (...args: Parameters<typeof fetchPilotCoverageMetadata>) =>
    mockFetchPilotCoverageMetadata(...args),
  fetchPublishedHazardsInBbox: (...args: Parameters<typeof fetchPublishedHazardsInBbox>) =>
    mockFetchPublishedHazardsInBbox(...args),
  fetchPublishedHazardDetail: (...args: Parameters<typeof fetchPublishedHazardDetail>) =>
    mockFetchPublishedHazardDetail(...args),
  fetchHazardVerificationSummary: (...args: Parameters<typeof fetchHazardVerificationSummary>) =>
    mockFetchHazardVerificationSummary(...args),
  submitHazardVerification: (...args: Parameters<typeof submitHazardVerification>) =>
    mockSubmitHazardVerification(...args),
}));

const ISOLATED_TEST_CATEGORIES: HazardCategoryRow[] = [
  {
    id: "11111111-1111-1111-1111-111111111111",
    code: "pothole",
    translation_key: "hazards.categories.pothole",
    name_en: "Pothole",
    name_te: "రహదారి గుంత",
    display_order: 1,
    requires_baseline_evidence: false,
    requires_manual_verification: false,
  },
  {
    id: "22222222-2222-2222-2222-222222222222",
    code: "road_crack",
    translation_key: "hazards.categories.road_crack",
    name_en: "Road crack",
    name_te: "రహదారి పగులు",
    display_order: 2,
    requires_baseline_evidence: false,
    requires_manual_verification: false,
  },
];

const ISOLATED_PILOT_META: PilotCoverageMetadata = {
  id: "33333333-3333-3333-3333-333333333333",
  code: "india_in",
  nameEn: "India",
  nameTe: "భారతదేశం",
  isActive: true,
  reportingEnabled: false,
  boundaryEnforcementActive: true,
  coverageMode: "verified_polygon",
  coverageCenterLat: INDIA_CAMERA_CENTER[1],
  coverageCenterLng: INDIA_CAMERA_CENTER[0],
  coverageRadiusMeters: 0,
};

const ISOLATED_HAZARD_FIXTURES: PublishedHazardMapRecord[] = [
  {
    id: "aaaa1111-1111-1111-1111-111111111111",
    categoryId: ISOLATED_TEST_CATEGORIES[0]!.id,
    categoryCode: "pothole",
    categoryTranslationKey: "hazards.categories.pothole",
    pilotAreaId: ISOLATED_PILOT_META.id,
    latitude: 14.4494,
    longitude: 79.9874,
    locationAccuracyMeters: 6,
    lifecycleStatus: "verified_active",
    estimatedSeverity: 4,
    severityUncertainty: "preliminary",
    evidenceConfidence: 0.85,
    confidenceStatus: "preliminary",
    independentConfirmationCount: 3,
    reportCount: 4,
    firstObservedAt: "2026-12-01T08:00:00Z",
    lastObservedAt: "2026-12-02T10:00:00Z",
    updatedAt: "2026-12-02T10:00:00Z",
  },
  {
    id: "bbbb2222-2222-2222-2222-222222222222",
    categoryId: ISOLATED_TEST_CATEGORIES[1]!.id,
    categoryCode: "road_crack",
    categoryTranslationKey: "hazards.categories.road_crack",
    pilotAreaId: ISOLATED_PILOT_META.id,
    latitude: 14.451,
    longitude: 79.989,
    locationAccuracyMeters: null,
    lifecycleStatus: "stale",
    estimatedSeverity: null,
    severityUncertainty: "unassessed",
    evidenceConfidence: null,
    confidenceStatus: "unassessed",
    independentConfirmationCount: 0,
    reportCount: 1,
    firstObservedAt: "2026-11-15T06:00:00Z",
    lastObservedAt: "2026-11-15T06:00:00Z",
    updatedAt: "2026-11-16T06:00:00Z",
  },
  {
    id: "cccc3333-3333-3333-3333-333333333333",
    categoryId: ISOLATED_TEST_CATEGORIES[0]!.id,
    categoryCode: "pothole",
    categoryTranslationKey: "hazards.categories.pothole",
    pilotAreaId: ISOLATED_PILOT_META.id,
    latitude: 14.4525,
    longitude: 79.991,
    locationAccuracyMeters: 10,
    lifecycleStatus: "repair_verified",
    estimatedSeverity: 2,
    severityUncertainty: "moderated",
    evidenceConfidence: 0.92,
    confidenceStatus: "verified",
    independentConfirmationCount: 2,
    reportCount: 2,
    firstObservedAt: "2026-11-10T06:00:00Z",
    lastObservedAt: "2026-12-01T06:00:00Z",
    updatedAt: "2026-12-01T06:00:00Z",
  },
];

function renderMapRoute() {
  return render(
    <I18nextProvider i18n={i18n}>
      <ThemeProvider>
        <MemoryRouter initialEntries={["/map"]}>
          <AppRoutes />
        </MemoryRouter>
      </ThemeProvider>
    </I18nextProvider>,
  );
}

describe("Phase 5 Interactive Hazard Map", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    window.localStorage.clear();
    await i18n.changeLanguage("en");
    mockFetchHazardCategories.mockResolvedValue({
      ok: true,
      categories: ISOLATED_TEST_CATEGORIES,
      errorType: null,
    });
    mockFetchPilotCoverageMetadata.mockResolvedValue({
      ok: true,
      pilot: ISOLATED_PILOT_META,
    });
    mockFetchHazardVerificationSummary.mockResolvedValue({
      ok: true,
      errorCode: null,
      summary: {
        hazardId: "aaaa1111-1111-1111-1111-111111111111",
        stillExistsCount: 1,
        incorrectInfoCount: 0,
        independentConfirmationCount: 3,
        myStance: null,
        myNote: null,
        myUpdatedAt: null,
        isOriginalReporter: false,
        canVerify: false,
        eligibilityReason: "sign_in_required",
        hasOpenConflict: false,
      },
    });
  });

  it("enforces [longitude, latitude] ordering, safe bbox clamping, and GeoJSON fixture serialization", () => {
    expect(INDIA_CAMERA_CENTER[0]).toBeGreaterThan(78);
    expect(INDIA_CAMERA_CENTER[1]).toBeGreaterThan(20);
    expect(OPENFREEMAP_STYLES.light).toBe("https://tiles.openfreemap.org/styles/liberty");
    expect(OPENFREEMAP_STYLES.dark).toBe("https://tiles.openfreemap.org/styles/fiord");

    const clamped = clampBoundsToSafeSpan({
      minLng: 50,
      minLat: -10,
      maxLng: 110,
      maxLat: 40,
    });
    expect(clamped.maxLng - clamped.minLng).toBeLessThanOrEqual(MAX_BBOX_SPAN_DEGREES + 0.01);
    expect(clamped.maxLat - clamped.minLat).toBeLessThanOrEqual(MAX_BBOX_SPAN_DEGREES + 0.01);

    const collection = buildHazardsFeatureCollection(ISOLATED_HAZARD_FIXTURES);
    expect(collection.features).toHaveLength(3);
    expect(collection.features[0]?.geometry.coordinates).toEqual([79.9874, 14.4494]);

    const accuracyPoly = buildAccuracyCircleFeatureCollection({
      longitude: 79.9874,
      latitude: 14.4494,
      accuracyMeters: 120,
      capturedAt: "2026-12-03T07:00:00Z",
      isLowAccuracy: false,
      withinIndiaCoverage: true,
    });
    expect(accuracyPoly.features).toHaveLength(1);
    expect(accuracyPoly.features[0]?.geometry.coordinates[0]?.length).toBeGreaterThan(10);
  });

  it("displays an honest empty map state across India coverage when no published hazards match", async () => {
    mockFetchPublishedHazardsInBbox.mockResolvedValue({
      ok: true,
      data: { hazards: [], totalMatching: 0, isTruncated: false },
      errorType: null,
    });

    renderMapRoute();

    expect(
      await screen.findByRole("heading", { level: 1, name: "Hazard Map" }, { timeout: 5000 }),
    ).toBeInTheDocument();
    expect(await screen.findByText("No published hazards found in this area.")).toBeInTheDocument();
    expect(
      screen.getAllByText(
        "Unreported hazards may still exist. The absence of reports does not mean a road is safe.",
      ).length,
    ).toBeGreaterThanOrEqual(1);
    expect(
      screen.getByText(/Nationwide India coverage is active using a verified national boundary/i),
    ).toBeInTheDocument();
  });

  it("displays an explicit error banner instead of 0 hazards when database retrieval fails", async () => {
    mockFetchPublishedHazardsInBbox.mockResolvedValue({
      ok: false,
      data: null,
      errorType: "database",
    });

    renderMapRoute();

    expect(
      await screen.findByText("Unable to retrieve published hazard records"),
    ).toBeInTheDocument();
    expect(screen.queryByText("No published hazards found in this area.")).not.toBeInTheDocument();
  });

  it("renders isolated local fixtures, handles category/status filters, truncation notices, and detail selection cleanly", async () => {
    const user = userEvent.setup();
    mockFetchPublishedHazardsInBbox.mockImplementation((params) => {
      const filtered = ISOLATED_HAZARD_FIXTURES.filter((item) => {
        if (params.categoryId && item.categoryId !== params.categoryId) {
          return false;
        }
        if (params.lifecycleStatus !== "all" && item.lifecycleStatus !== params.lifecycleStatus) {
          return false;
        }
        return true;
      });
      return Promise.resolve({
        ok: true,
        data: {
          hazards: filtered,
          totalMatching:
            params.categoryId === null && params.lifecycleStatus === "all" ? 510 : filtered.length,
          isTruncated: params.categoryId === null && params.lifecycleStatus === "all",
        },
        errorType: null,
      });
    });

    renderMapRoute();

    expect(
      await screen.findByText(/Result limit reached: displaying 3 of 510 matching records/i),
    ).toBeInTheDocument();

    // Select a stale fixture item and verify omitted null metrics, no advisory score, stale notice, and visible disabled verification controls
    await user.click(screen.getByRole("button", { name: /Road crack/i }));
    expect(
      screen.getByText(
        "Marked stale due to age or inactivity. Do not treat stale records as currently confirmed active hazards.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText("Unavailable")).not.toBeInTheDocument();
    expect(screen.queryByText(/Advisory evidence score/i)).not.toBeInTheDocument();
    expect(screen.getAllByText("3 of 2 confirmations").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByRole("button", { name: "Hazard still exists" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Report incorrect information" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Report a Repair" })).toBeDisabled();

    // Filter to Pothole category and repair_verified status
    await user.selectOptions(
      screen.getByLabelText("Hazard category"),
      ISOLATED_TEST_CATEGORIES[0]!.id,
    );
    await user.selectOptions(screen.getByLabelText("Hazard lifecycle status"), "repair_verified");

    await waitFor(() => {
      expect(
        screen.getByText("Showing 1 loaded reports in current map area (1 matching)."),
      ).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    await waitFor(() => {
      expect(
        screen.getByText("Showing 3 loaded reports in current map area (510 matching)."),
      ).toBeInTheDocument();
    });
  });

  it("requests browser location only on user action and handles permission denial, low accuracy, and privacy", () => {
    window.localStorage.clear();
    const getCurrentPosition = vi.fn<Geolocation["getCurrentPosition"]>();
    Object.defineProperty(window.navigator, "geolocation", {
      configurable: true,
      value: { getCurrentPosition },
    });

    const { result } = renderHook(() => useBrowserGeolocation());
    expect(result.current.locationState.status).toBe("idle");
    expect(getCurrentPosition).not.toHaveBeenCalled();

    // Test permission denial
    getCurrentPosition.mockImplementationOnce((_success, err) => {
      err?.({
        code: 1,
        message: "Permission denied",
        PERMISSION_DENIED: 1,
        POSITION_UNAVAILABLE: 2,
        TIMEOUT: 3,
      });
    });
    act(() => {
      result.current.requestLocation();
    });
    expect(result.current.locationState).toEqual({
      status: "error",
      reason: "permission_denied",
    });

    // Test granted low-accuracy reading in Hyderabad (inside India coverage) without persisting anything
    getCurrentPosition.mockImplementationOnce((success) => {
      success({
        coords: {
          latitude: 17.385,
          longitude: 78.4867,
          accuracy: 260,
          altitude: null,
          altitudeAccuracy: null,
          heading: null,
          speed: null,
          toJSON: () => ({}),
        },
        timestamp: 1796280000000,
        toJSON: () => ({}),
      });
    });
    act(() => {
      result.current.requestLocation();
    });
    expect(result.current.locationState.status).toBe("granted");
    if (result.current.locationState.status === "granted") {
      expect(result.current.locationState.reading.isLowAccuracy).toBe(true);
      expect(result.current.locationState.reading.withinIndiaCoverage).toBe(true);
    }
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
  });

  it("switches smoothly between English and Telugu labels on /map", async () => {
    const user = userEvent.setup();
    mockFetchPublishedHazardsInBbox.mockResolvedValue({
      ok: true,
      data: { hazards: [], totalMatching: 0, isTruncated: false },
      errorType: null,
    });

    renderMapRoute();
    expect(
      await screen.findByRole("heading", { level: 1, name: "Hazard Map" }),
    ).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText("Language"), "te");
    expect(await screen.findByRole("heading", { level: 1, name: "ప్రమాదాల మ్యాప్" })).toBeInTheDocument();
    expect(screen.getByText("ఈ ప్రాంతంలో ప్రచురించిన ప్రమాదాలు కనుగొనబడలేదు.")).toBeInTheDocument();
  });

  it("caches OpenFreeMap styles with parallel planet TileJSON inlining and enforces timeout readiness", async () => {
    invalidateOpenFreeMapStyleCache();
    const fetchSpy = vi.spyOn(window, "fetch").mockImplementation((input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : "";
      if (url === "https://tiles.openfreemap.org/styles/fiord") {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              version: 8,
              sources: {
                openmaptiles: {
                  type: "vector",
                  url: "https://tiles.openfreemap.org/planet",
                },
              },
              layers: [{ id: "background", type: "background" }],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );
      }
      if (url === "https://tiles.openfreemap.org/planet") {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              tiles: ["https://tiles.openfreemap.org/planet/test/{z}/{x}/{y}.pbf"],
              minzoom: 0,
              maxzoom: 14,
              bounds: [-180, -85, 180, 85],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );
      }
      return Promise.resolve(new Response("{}", { status: 404 }));
    });

    const firstStyle = await resolveOpenFreeMapStyle("dark");
    expect(typeof firstStyle).toBe("object");
    if (typeof firstStyle === "object") {
      const vec = firstStyle.sources.openmaptiles as { url?: string; tiles?: string[] };
      expect(vec.url).toBeUndefined();
      expect(vec.tiles).toEqual(["https://tiles.openfreemap.org/planet/test/{z}/{x}/{y}.pbf"]);
    }
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    // Second call uses in-memory cache without network fetches until invalidated on Retry Map
    await resolveOpenFreeMapStyle("dark");
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    invalidateOpenFreeMapStyleCache("dark");
    await resolveOpenFreeMapStyle("dark");
    expect(fetchSpy).toHaveBeenCalledTimes(4);
    fetchSpy.mockRestore();

    // Readiness watchdog separates style.load -> content sourcedata and fails on stall timeout
    vi.useFakeTimers();
    const listeners = new Map<string, Set<(arg?: unknown) => void>>();
    const fakeMap = {
      on: (evt: string, fn: (arg?: unknown) => void) => {
        if (!listeners.has(evt)) listeners.set(evt, new Set());
        listeners.get(evt)!.add(fn);
      },
      off: (evt: string, fn: (arg?: unknown) => void) => {
        listeners.get(evt)?.delete(fn);
      },
      isSourceLoaded: () => true,
      areTilesLoaded: () => false,
    };

    const onStyleReady = vi.fn();
    const onBaseTilesReady = vi.fn();
    const onFailure = vi.fn();
    const cleanup = attachMapReadinessLifecycle({
      map: fakeMap as never,
      timeoutMs: 5000,
      onStyleReady,
      onBaseTilesReady,
      onFailure,
    });

    for (const fn of listeners.get("style.load") ?? []) fn();
    expect(onStyleReady).toHaveBeenCalledTimes(1);
    expect(onBaseTilesReady).not.toHaveBeenCalled();

    // Metadata sourcedata event alone must not dismiss loading overlay before actual content tiles
    for (const fn of listeners.get("sourcedata") ?? []) {
      fn({ sourceId: "openmaptiles", sourceDataType: "metadata", isSourceLoaded: true });
    }
    expect(onBaseTilesReady).not.toHaveBeenCalled();

    for (const fn of listeners.get("sourcedata") ?? []) {
      fn({ sourceId: "openmaptiles", sourceDataType: "content", isSourceLoaded: true });
    }
    expect(onBaseTilesReady).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(6000);
    expect(onFailure).not.toHaveBeenCalled();
    cleanup();

    // Stall without base tiles triggers failure callback at timeout
    const onTimeoutFailure = vi.fn();
    const cleanup2 = attachMapReadinessLifecycle({
      map: fakeMap as never,
      timeoutMs: 5000,
      onStyleReady: vi.fn(),
      onBaseTilesReady: vi.fn(),
      onFailure: onTimeoutFailure,
    });
    vi.advanceTimersByTime(5100);
    expect(onTimeoutFailure).toHaveBeenCalledTimes(1);
    cleanup2();

    // Two decoded openmaptiles vector tiles clear loading cleanly even before edge glyph sets finish
    const onDecodedBaseReady = vi.fn();
    const onDecodedFailure = vi.fn();
    const cleanup3 = attachMapReadinessLifecycle({
      map: fakeMap as never,
      timeoutMs: 5000,
      onStyleReady: vi.fn(),
      onBaseTilesReady: onDecodedBaseReady,
      onFailure: onDecodedFailure,
    });
    for (const fn of listeners.get("style.load") ?? []) fn();
    for (const fn of listeners.get("sourcedata") ?? []) {
      fn({ sourceId: "openmaptiles", sourceDataType: "content", isSourceLoaded: false, tile: {} });
    }
    expect(onDecodedBaseReady).not.toHaveBeenCalled();
    for (const fn of listeners.get("sourcedata") ?? []) {
      fn({ sourceId: "openmaptiles", sourceDataType: "content", isSourceLoaded: false, tile: {} });
    }
    vi.advanceTimersByTime(50);
    expect(onDecodedBaseReady).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(5100);
    expect(onDecodedFailure).not.toHaveBeenCalled();
    cleanup3();
    vi.useRealTimers();
  });

  it("avoids redundant national hazard queries while still querying on sub-region zoom", async () => {
    mockFetchPublishedHazardsInBbox.mockResolvedValue({
      ok: true,
      data: { hazards: ISOLATED_HAZARD_FIXTURES, totalMatching: 3, isTruncated: false },
      errorType: null,
    });

    const { result } = renderHook(() => useHazardMapData());
    await waitFor(() => {
      expect(result.current.dataStatus).toBe("ready");
    });
    expect(mockFetchPublishedHazardsInBbox).toHaveBeenCalledTimes(1);

    // Wide aspect ratio still enclosing all India overview bounds must not re-query DB
    act(() => {
      result.current.handleViewportBoundsChange({
        minLng: 58.0,
        minLat: 4.5,
        maxLng: 102.0,
        maxLat: 39.0,
      });
    });
    await new Promise((r) => setTimeout(r, 420));
    expect(mockFetchPublishedHazardsInBbox).toHaveBeenCalledTimes(1);

    // Zooming cleanly into Bengaluru corridor triggers a fresh bounded query
    act(() => {
      result.current.handleViewportBoundsChange({
        minLng: 77.4,
        minLat: 12.8,
        maxLng: 77.8,
        maxLat: 13.1,
      });
    });
    await waitFor(() => {
      expect(mockFetchPublishedHazardsInBbox).toHaveBeenCalledTimes(2);
    });
  });
});
