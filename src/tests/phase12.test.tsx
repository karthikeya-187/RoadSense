import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { MemoryRouter } from "react-router";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AppRoutes } from "@/app/router";
import * as analyticsService from "@/features/analytics/services/analyticsService";
import type { AnalyticsDashboardData } from "@/features/analytics/types";
import type * as mapService from "@/features/map/services/mapService";
import type { HazardCategoryRow } from "@/features/map/types";
import { ThemeProvider } from "@/features/theme/ThemeContext";
import i18n from "@/i18n";

const CAT_POTHOLE_ID = "11111111-1111-4111-8111-111111111111";
const CAT_CRACK_ID = "22222222-2222-4222-8222-222222222222";
const HAZARD_REC_ID = "33333333-3333-4333-8333-333333333333";
const HAZARD_HOTSPOT_ID = "44444444-4444-4444-8444-444444444444";

const TEST_CATEGORIES: HazardCategoryRow[] = [
  {
    id: CAT_POTHOLE_ID,
    code: "pothole",
    translation_key: "hazards.categories.pothole",
    name_en: "Pothole",
    name_te: "రహదారి గుంత",
    display_order: 1,
    requires_baseline_evidence: false,
    requires_manual_verification: false,
  },
  {
    id: CAT_CRACK_ID,
    code: "road_crack",
    translation_key: "hazards.categories.road_crack",
    name_en: "Road Crack",
    name_te: "రహదారి పగులు",
    display_order: 2,
    requires_baseline_evidence: false,
    requires_manual_verification: false,
  },
];

const POPULATED_DASHBOARD: AnalyticsDashboardData = {
  categories: TEST_CATEGORIES,
  overview: {
    totalPublishedHazards: 12,
    communityConfirmedHazards: 4,
    activeOpenHazards: 6,
    disputedHazards: 1,
    activeAndDisputedHazards: 7,
    repairReportedHazards: 1,
    repairClaimsAwaitingVerification: 2,
    communityResolvedHazards: 3,
    staleHazards: 1,
    recurringHazards: 2,
    medianHoursToCommunityResolution: 36.5,
    resolvedSampleCount: 4,
    submittedPublishedReports: 19,
  },
  categoryBreakdown: [
    {
      categoryId: CAT_POTHOLE_ID,
      categoryCode: "pothole",
      categoryTranslationKey: "hazards.categories.pothole",
      categoryNameEn: "Pothole",
      categoryNameTe: "రహదారి గుంత",
      displayOrder: 1,
      totalHazards: 8,
      activeHazards: 4,
      disputedHazards: 1,
      repairReportedHazards: 1,
      resolvedHazards: 2,
      staleHazards: 0,
      recurringHazards: 2,
      totalReopenEpisodes: 3,
    },
    {
      categoryId: CAT_CRACK_ID,
      categoryCode: "road_crack",
      categoryTranslationKey: "hazards.categories.road_crack",
      categoryNameEn: "Road Crack",
      categoryNameTe: "రహదారి పగులు",
      displayOrder: 2,
      totalHazards: 4,
      activeHazards: 2,
      disputedHazards: 0,
      repairReportedHazards: 0,
      resolvedHazards: 1,
      staleHazards: 1,
      recurringHazards: 0,
      totalReopenEpisodes: 0,
    },
  ],
  trends: [
    {
      bucketDate: "2026-12-01",
      bucketGranularity: "day",
      publishedHazardsCount: 5,
      publishedReportsCount: 8,
      repairClaimsSubmittedCount: 1,
      communityResolvedCount: 1,
    },
    {
      bucketDate: "2026-12-03",
      bucketGranularity: "day",
      publishedHazardsCount: 7,
      publishedReportsCount: 11,
      repairClaimsSubmittedCount: 2,
      communityResolvedCount: 2,
    },
  ],
  hotspots: [
    {
      cellKey: "14.4500,79.9875",
      centerLatitude: 14.4498,
      centerLongitude: 79.9874,
      hazardCount: 5,
      activeCount: 3,
      disputedCount: 1,
      repairPendingCount: 0,
      resolvedCount: 1,
      staleCount: 0,
      recurringCount: 2,
      topCategoryCode: "pothole",
      topCategoryNameEn: "Pothole",
      topCategoryNameTe: "రహదారి గుంత",
      representativeHazardId: HAZARD_HOTSPOT_ID,
      latestObservedAt: "2026-12-04T10:30:00Z",
    },
  ],
  recurringHazards: [
    {
      hazardId: HAZARD_REC_ID,
      categoryId: CAT_POTHOLE_ID,
      categoryCode: "pothole",
      categoryNameEn: "Pothole",
      categoryNameTe: "రహదారి గుంత",
      latitude: 14.4494,
      longitude: 79.9874,
      locationAccuracyMeters: 12,
      reopenCount: 2,
      currentLifecycleEpisode: 3,
      previousResolutionDates: ["2026-10-15T09:00:00Z", "2026-11-20T11:30:00Z"],
      latestReopenedAt: "2026-12-02T08:15:00Z",
      lifecycleStatus: "reopened",
      lastObservedAt: "2026-12-02T08:15:00Z",
      totalCount: 1,
    },
  ],
  totalRecurringCount: 1,
};

const EMPTY_DASHBOARD: AnalyticsDashboardData = {
  categories: TEST_CATEGORIES,
  overview: {
    totalPublishedHazards: 0,
    communityConfirmedHazards: 0,
    activeOpenHazards: 0,
    disputedHazards: 0,
    activeAndDisputedHazards: 0,
    repairReportedHazards: 0,
    repairClaimsAwaitingVerification: 0,
    communityResolvedHazards: 0,
    staleHazards: 0,
    recurringHazards: 0,
    medianHoursToCommunityResolution: null,
    resolvedSampleCount: 0,
    submittedPublishedReports: 0,
  },
  categoryBreakdown: TEST_CATEGORIES.map((c) => ({
    categoryId: c.id,
    categoryCode: c.code,
    categoryTranslationKey: c.translation_key,
    categoryNameEn: c.name_en,
    categoryNameTe: c.name_te,
    displayOrder: c.display_order,
    totalHazards: 0,
    activeHazards: 0,
    disputedHazards: 0,
    repairReportedHazards: 0,
    resolvedHazards: 0,
    staleHazards: 0,
    recurringHazards: 0,
    totalReopenEpisodes: 0,
  })),
  trends: [],
  hotspots: [],
  recurringHazards: [],
  totalRecurringCount: 0,
};

const mockFetchAnalyticsDashboard = vi.fn<typeof analyticsService.fetchAnalyticsDashboard>();
vi.mock("@/features/analytics/services/analyticsService", async (importOriginal) => {
  const actual = await importOriginal<typeof analyticsService>();
  return {
    ...actual,
    fetchAnalyticsDashboard: (
      ...args: Parameters<typeof analyticsService.fetchAnalyticsDashboard>
    ) => mockFetchAnalyticsDashboard(...args),
  };
});

const mockFetchPilotCoverageMetadata = vi.fn<typeof mapService.fetchPilotCoverageMetadata>();
vi.mock("@/features/map/services/mapService", async (importOriginal) => {
  const actual = await importOriginal<typeof mapService>();
  return {
    ...actual,
    fetchPilotCoverageMetadata: (
      ...args: Parameters<typeof mapService.fetchPilotCoverageMetadata>
    ) => mockFetchPilotCoverageMetadata(...args),
  };
});

function renderAnalyticsRoute() {
  return render(
    <I18nextProvider i18n={i18n}>
      <ThemeProvider>
        <MemoryRouter initialEntries={["/analytics"]}>
          <AppRoutes />
        </MemoryRouter>
      </ThemeProvider>
    </I18nextProvider>,
  );
}

describe("Phase 12 Analytics Dashboard and Recurring Hazard Insights", () => {
  beforeAll(async () => {
    await import("@/pages/AnalyticsPage");
  }, 20_000);

  beforeEach(async () => {
    window.localStorage.clear();
    document.documentElement.classList.remove("dark");
    await i18n.changeLanguage("en");
    mockFetchAnalyticsDashboard.mockReset();
    mockFetchPilotCoverageMetadata.mockReset();
    mockFetchPilotCoverageMetadata.mockResolvedValue({
      ok: true,
      pilot: {
        id: "p1",
        code: "india_in",
        nameEn: "India",
        nameTe: "భారతదేశం",
        isActive: true,
        reportingEnabled: false,
        boundaryEnforcementActive: true,
        coverageMode: "verified_polygon",
        coverageCenterLat: 22.5937,
        coverageCenterLng: 78.9629,
        coverageRadiusMeters: 0,
      },
    });
  });

  it("renders real KPI cards, Recharts visualizations, hotspots, and recurring hazard links cleanly", async () => {
    mockFetchAnalyticsDashboard.mockResolvedValue({
      ok: true,
      data: POPULATED_DASHBOARD,
      errorType: null,
    });

    const { container } = renderAnalyticsRoute();

    expect(
      await screen.findByRole(
        "heading",
        { level: 1, name: "Road Hazard & Repair Analytics" },
        { timeout: 10_000 },
      ),
    ).toBeInTheDocument();
    expect(
      await screen.findByText("Key Civic Metrics", {}, { timeout: 5_000 }),
    ).toBeInTheDocument();

    const kpiSection = screen.getByRole("region", { name: "Key Civic Metrics" });
    expect(within(kpiSection).getByText("12")).toBeInTheDocument();
    expect(within(kpiSection).getByText("1d 13h")).toBeInTheDocument();
    expect(screen.getByText(/Derived from 19 submitted published reports/i)).toBeInTheDocument();
    expect(
      screen.getByText(
        /Community resolution duration tracks time to citizen consensus and does not measure official government repair duration/i,
      ),
    ).toBeInTheDocument();

    // Verify all 5 Recharts wrappers mounted cleanly without empty stubs
    await waitFor(() => {
      expect(container.querySelectorAll(".recharts-responsive-container").length).toBe(5);
    });

    // Verify PostGIS hotspot cell & navigation link to representative hazard
    expect(screen.getByText("14.44980, 79.98740")).toBeInTheDocument();
    expect(screen.getByText("5 hazards")).toBeInTheDocument();

    // Verify canonical recurring hazard row & all required fields + detail route navigation
    const recurringSection = screen.getByRole("region", { name: "Recurring Hazard Insights" });
    expect(within(recurringSection).getByText("Pothole")).toBeInTheDocument();
    expect(within(recurringSection).getByText("14.44940, 79.98740")).toBeInTheDocument();
    expect(
      within(recurringSection).getByText("2 recurrence episodes (Episode 3)"),
    ).toBeInTheDocument();
    expect(within(recurringSection).getByText("Reopened")).toBeInTheDocument();

    const detailLinks = within(recurringSection).getAllByRole("link", {
      name: "View hazard details",
    });
    expect(detailLinks[0]).toHaveAttribute("href", `/hazards/${HAZARD_REC_ID}`);

    const hotspotLinks = screen.getAllByRole("link", { name: "View hazard details" });
    expect(
      hotspotLinks.some((el) => el.getAttribute("href") === `/hazards/${HAZARD_HOTSPOT_ID}`),
    ).toBe(true);
  }, 15_000);

  it("renders honest empty states across metrics, charts, hotspots, and recurrence when 0 published hazards exist", async () => {
    mockFetchAnalyticsDashboard.mockResolvedValue({
      ok: true,
      data: EMPTY_DASHBOARD,
      errorType: null,
    });

    const { container } = renderAnalyticsRoute();

    expect(
      await screen.findByRole(
        "heading",
        { level: 1, name: "Road Hazard & Repair Analytics" },
        { timeout: 10_000 },
      ),
    ).toBeInTheDocument();
    expect(await screen.findByText("Not enough data", {}, { timeout: 5_000 })).toBeInTheDocument();
    expect(screen.getByText("No published category data")).toBeInTheDocument();
    expect(screen.getByText("No reporting trend data")).toBeInTheDocument();
    expect(screen.getByText("No active or resolved hazards")).toBeInTheDocument();
    expect(screen.getByText("No repair resolution trend data")).toBeInTheDocument();
    expect(screen.getByText("No recurring categories recorded")).toBeInTheDocument();
    expect(screen.getByText("No geographic hotspots match these filters")).toBeInTheDocument();
    expect(screen.getByText("No recurring hazards detected")).toBeInTheDocument();
    expect(container.querySelectorAll(".recharts-responsive-container").length).toBe(0);
  });

  it("applies date range & category filters and validates custom inverted dates without spurious fetches", async () => {
    const user = userEvent.setup();
    mockFetchAnalyticsDashboard.mockResolvedValue({
      ok: true,
      data: POPULATED_DASHBOARD,
      errorType: null,
    });

    renderAnalyticsRoute();
    expect(
      await screen.findByText("Key Civic Metrics", {}, { timeout: 5_000 }),
    ).toBeInTheDocument();

    const categorySelect = screen.getByLabelText("Hazard category");
    await waitFor(() => expect(categorySelect).not.toBeDisabled());
    await user.selectOptions(categorySelect, CAT_POTHOLE_ID);

    await waitFor(() => {
      expect(mockFetchAnalyticsDashboard).toHaveBeenLastCalledWith(
        expect.objectContaining({ categoryId: CAT_POTHOLE_ID }),
        0,
      );
    });

    const dateSelect = screen.getByLabelText("Date range (hazard cohort)");
    await user.selectOptions(dateSelect, "30d");

    await waitFor(() => {
      expect(mockFetchAnalyticsDashboard).toHaveBeenLastCalledWith(
        expect.objectContaining({ preset: "30d", categoryId: CAT_POTHOLE_ID }),
        0,
      );
    });

    await user.selectOptions(dateSelect, "custom");
    await user.type(screen.getByLabelText("From date (IST)"), "2026-12-05");
    const callsAfterFrom = mockFetchAnalyticsDashboard.mock.calls.length;
    await user.type(screen.getByLabelText("To date (IST)"), "2026-12-01");

    expect(screen.getByText("Start date cannot be later than end date.")).toBeInTheDocument();
    expect(mockFetchAnalyticsDashboard.mock.calls.length).toBe(callsAfterFrom);
  }, 15_000);

  it("validates resolveDateWindowParams bounds and renders Telugu & Dark mode cleanly", async () => {
    const user = userEvent.setup();
    expect(
      analyticsService.resolveDateWindowParams(
        { preset: "custom", dateFrom: "2020-01-01", dateTo: "2035-01-01", categoryId: "" },
        new Date("2026-12-05T00:00:00Z"),
      ),
    ).toEqual({ valid: false, validationReason: "span_exceeded" });

    mockFetchAnalyticsDashboard.mockResolvedValue({
      ok: true,
      data: POPULATED_DASHBOARD,
      errorType: null,
    });

    renderAnalyticsRoute();
    expect(
      await screen.findByText("Key Civic Metrics", {}, { timeout: 5_000 }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Switch to light mode" }));
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    await user.click(screen.getByRole("button", { name: "Switch to dark mode" }));
    await user.selectOptions(screen.getByLabelText("Language"), "te");

    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.documentElement.lang).toBe("te");
    expect(
      screen.getByRole("heading", { level: 1, name: "రహదారి ప్రమాదాలు & మరమ్మతుల విశ్లేషణలు" }),
    ).toBeInTheDocument();
    expect(screen.getByText("సమాజ పరిష్కారానికి సగటు మధ్యమ సమయం")).toBeInTheDocument();
    expect(screen.getByText("పునరావృత ప్రమాద వివరాలు")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/\{\{.+?\}\}/);
    expect(document.body.textContent).not.toContain("—");
  }, 15_000);

  it("renders accessible ErrorState with retry when backend aggregate query fails", async () => {
    mockFetchAnalyticsDashboard.mockResolvedValue({
      ok: false,
      data: null,
      errorType: "database",
    });

    renderAnalyticsRoute();
    expect(
      await screen.findByText(
        "Unable to retrieve published hazard records",
        {},
        { timeout: 5_000 },
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });
});
