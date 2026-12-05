import { useCallback, useEffect, useRef, useState } from "react";
import { MAP_FETCH_DEBOUNCE_MS, NELLORE_CAMERA_CENTER } from "@/features/map/config/mapConfig";
import {
  fetchHazardCategories,
  fetchPilotCoverageMetadata,
  fetchPublishedHazardsInBbox,
  type MapQueryErrorType,
} from "@/features/map/services/mapService";
import type {
  HazardCategoryRow,
  HazardMapDataStatus,
  HazardMapFilters,
  MapBoundingBox,
  PilotCoverageMetadata,
  PublicHazardLifecycleStatus,
  PublishedHazardMapRecord,
} from "@/features/map/types";

const DEFAULT_INITIAL_BOUNDS: MapBoundingBox = {
  minLng: NELLORE_CAMERA_CENTER[0] - 0.08,
  minLat: NELLORE_CAMERA_CENTER[1] - 0.06,
  maxLng: NELLORE_CAMERA_CENTER[0] + 0.08,
  maxLat: NELLORE_CAMERA_CENTER[1] + 0.06,
};

export function useHazardMapData() {
  const [categories, setCategories] = useState<HazardCategoryRow[]>([]);
  const [categoriesLoaded, setCategoriesLoaded] = useState(false);
  const [pilotMetadata, setPilotMetadata] = useState<PilotCoverageMetadata | null>(null);
  const [bounds, setBounds] = useState<MapBoundingBox>(DEFAULT_INITIAL_BOUNDS);
  const [filters, setFilters] = useState<HazardMapFilters>({
    categoryId: "all",
    lifecycleStatus: "all",
  });
  const [hazards, setHazards] = useState<PublishedHazardMapRecord[]>([]);
  const [totalMatching, setTotalMatching] = useState(0);
  const [isTruncated, setIsTruncated] = useState(false);
  const [dataStatus, setDataStatus] = useState<HazardMapDataStatus>("loading");
  const [errorType, setErrorType] = useState<MapQueryErrorType | null>(null);
  const [selectedHazardId, setSelectedHazardId] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);

  const requestCounterRef = useRef(0);
  const debounceTimerRef = useRef<number | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    let active = true;
    void (async () => {
      const [catResult, pilotResult] = await Promise.all([
        fetchHazardCategories(),
        fetchPilotCoverageMetadata(),
      ]);
      if (!active) {
        return;
      }
      if (catResult.ok) {
        setCategories(catResult.categories);
      }
      setCategoriesLoaded(true);
      if (pilotResult.ok) {
        setPilotMetadata(pilotResult.pilot);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const executeHazardQuery = useCallback(
    async (nextBounds: MapBoundingBox, nextFilters: HazardMapFilters) => {
      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;
      const requestId = requestCounterRef.current + 1;
      requestCounterRef.current = requestId;

      setDataStatus("loading");
      setErrorType(null);

      const categoryArg = nextFilters.categoryId === "all" ? null : nextFilters.categoryId;
      const result = await fetchPublishedHazardsInBbox({
        bounds: nextBounds,
        categoryId: categoryArg,
        lifecycleStatus: nextFilters.lifecycleStatus,
        signal: controller.signal,
      });

      if (controller.signal.aborted || requestCounterRef.current !== requestId) {
        return;
      }

      if (!result.ok || !result.data) {
        if (result.errorType === "aborted") {
          return;
        }
        setErrorType(result.errorType ?? "database");
        setDataStatus("error");
        return;
      }

      const loaded = result.data.hazards;
      setHazards(loaded);
      setTotalMatching(result.data.totalMatching);
      setIsTruncated(result.data.isTruncated);
      setDataStatus("ready");
      setSelectedHazardId((prev) =>
        prev && loaded.some((item) => item.id === prev) ? prev : null,
      );
    },
    [],
  );

  useEffect(() => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
    }

    const delay =
      refreshTick === 0 && bounds === DEFAULT_INITIAL_BOUNDS ? 0 : MAP_FETCH_DEBOUNCE_MS;
    debounceTimerRef.current = window.setTimeout(() => {
      void executeHazardQuery(bounds, filters);
    }, delay);

    return () => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
      }
      abortControllerRef.current?.abort();
    };
  }, [bounds, filters, refreshTick, executeHazardQuery]);

  const handleViewportBoundsChange = useCallback((nextBounds: MapBoundingBox) => {
    setBounds(nextBounds);
  }, []);

  const setCategoryFilter = useCallback((categoryId: string) => {
    setFilters((prev) => ({ ...prev, categoryId }));
  }, []);

  const setStatusFilter = useCallback((lifecycleStatus: "all" | PublicHazardLifecycleStatus) => {
    setFilters((prev) => ({ ...prev, lifecycleStatus }));
  }, []);

  const clearFilters = useCallback(() => {
    setFilters({ categoryId: "all", lifecycleStatus: "all" });
  }, []);

  const refreshHazards = useCallback(() => {
    setRefreshTick((prev) => prev + 1);
  }, []);

  const hasActiveFilters = filters.categoryId !== "all" || filters.lifecycleStatus !== "all";
  const selectedHazard = hazards.find((item) => item.id === selectedHazardId) ?? null;

  return {
    categories,
    categoriesLoaded,
    pilotMetadata,
    bounds,
    filters,
    hasActiveFilters,
    hazards,
    totalMatching,
    isTruncated,
    dataStatus,
    errorType,
    selectedHazard,
    selectedHazardId,
    setSelectedHazardId,
    handleViewportBoundsChange,
    setCategoryFilter,
    setStatusFilter,
    clearFilters,
    refreshHazards,
  };
}
