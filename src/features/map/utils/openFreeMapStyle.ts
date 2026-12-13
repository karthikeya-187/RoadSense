import type * as maplibregl from "maplibre-gl";
import { OPENFREEMAP_STYLES } from "@/features/map/config/mapConfig";
import type { MapThemeMode } from "@/features/map/types";

export const OPENFREEMAP_PLANET_TILEJSON_URL = "https://tiles.openfreemap.org/planet";
export const MAP_STYLE_TIMEOUT_MS = 12_000;
const STYLE_FETCH_TIMEOUT_MS = 9_500;
const CACHE_TTL_MS = 15 * 60 * 1000;

interface CachedEntry<T> {
  value: T;
  expiresAt: number;
}

interface PlanetTileJson {
  tiles?: string[];
  minzoom?: number;
  maxzoom?: number;
  bounds?: [number, number, number, number];
  attribution?: string;
}

const styleCache = new Map<MapThemeMode, CachedEntry<maplibregl.StyleSpecification>>();
const pendingStyleRequests = new Map<MapThemeMode, Promise<maplibregl.StyleSpecification>>();
let cachedPlanetTileJson: CachedEntry<PlanetTileJson> | null = null;
let pendingPlanetRequest: Promise<PlanetTileJson | null> | null = null;

function cloneStyleSpec(style: maplibregl.StyleSpecification): maplibregl.StyleSpecification {
  if (typeof structuredClone === "function") {
    return structuredClone(style);
  }
  return JSON.parse(JSON.stringify(style)) as maplibregl.StyleSpecification;
}

async function fetchJsonWithTimeout<T>(url: string, forceFresh: boolean): Promise<T> {
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => {
    controller.abort();
  }, STYLE_FETCH_TIMEOUT_MS);

  try {
    const response = await fetch(url, {
      method: "GET",
      cache: forceFresh ? "reload" : "default",
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} while loading ${url}`);
    }
    return (await response.json()) as T;
  } finally {
    window.clearTimeout(timeoutId);
  }
}

async function fetchPlanetTileJson(forceFresh: boolean): Promise<PlanetTileJson | null> {
  const now = Date.now();
  if (!forceFresh && cachedPlanetTileJson && cachedPlanetTileJson.expiresAt > now) {
    return cachedPlanetTileJson.value;
  }
  if (!forceFresh && pendingPlanetRequest) {
    return pendingPlanetRequest;
  }

  const request = (async () => {
    try {
      const json = await fetchJsonWithTimeout<PlanetTileJson>(
        OPENFREEMAP_PLANET_TILEJSON_URL,
        forceFresh,
      );
      if (Array.isArray(json.tiles) && json.tiles.length > 0) {
        cachedPlanetTileJson = {
          value: json,
          expiresAt: Date.now() + CACHE_TTL_MS,
        };
        return json;
      }
      return null;
    } catch {
      return null;
    } finally {
      pendingPlanetRequest = null;
    }
  })();

  pendingPlanetRequest = request;
  return request;
}

function inlinePlanetTileJson(
  style: maplibregl.StyleSpecification,
  planet: PlanetTileJson | null,
): maplibregl.StyleSpecification {
  if (!planet || !Array.isArray(planet.tiles) || planet.tiles.length === 0) {
    return style;
  }
  const openMapTiles = style.sources?.openmaptiles;
  if (!openMapTiles || openMapTiles.type !== "vector") {
    return style;
  }
  if (openMapTiles.url && openMapTiles.url !== OPENFREEMAP_PLANET_TILEJSON_URL) {
    return style;
  }

  const next = cloneStyleSpec(style);
  const vectorSource = next.sources.openmaptiles as maplibregl.VectorSourceSpecification;
  delete vectorSource.url;
  vectorSource.tiles = [...planet.tiles];
  if (typeof planet.minzoom === "number") {
    vectorSource.minzoom = planet.minzoom;
  }
  if (typeof planet.maxzoom === "number") {
    vectorSource.maxzoom = planet.maxzoom;
  }
  if (Array.isArray(planet.bounds) && planet.bounds.length === 4) {
    vectorSource.bounds = planet.bounds;
  }
  if (typeof planet.attribution === "string") {
    vectorSource.attribution = planet.attribution;
  }
  return next;
}

/**
 * Resolves and caches the OpenFreeMap style JSON while pre-fetching the vector TileJSON
 * in parallel so MapLibre skips the sequential style -> /planet waterfall and preserves
 * reusable browser-cached style objects across remounts and theme changes.
 */
export async function resolveOpenFreeMapStyle(
  themeMode: MapThemeMode,
  options?: { forceFresh?: boolean },
): Promise<maplibregl.StyleSpecification | string> {
  const forceFresh = Boolean(options?.forceFresh);
  const styleUrl = OPENFREEMAP_STYLES[themeMode];

  if (typeof fetch !== "function") {
    return styleUrl;
  }

  const now = Date.now();
  if (!forceFresh) {
    const cached = styleCache.get(themeMode);
    if (cached && cached.expiresAt > now) {
      return cloneStyleSpec(cached.value);
    }
    const pending = pendingStyleRequests.get(themeMode);
    if (pending) {
      return cloneStyleSpec(await pending);
    }
  }

  const request = (async () => {
    const [rawStyle, planet] = await Promise.all([
      fetchJsonWithTimeout<maplibregl.StyleSpecification>(styleUrl, forceFresh),
      fetchPlanetTileJson(forceFresh),
    ]);

    if (!rawStyle || rawStyle.version !== 8 || !Array.isArray(rawStyle.layers)) {
      throw new Error(`Invalid MapLibre style returned from ${styleUrl}`);
    }

    const optimized = inlinePlanetTileJson(rawStyle, planet);
    styleCache.set(themeMode, {
      value: optimized,
      expiresAt: Date.now() + CACHE_TTL_MS,
    });
    return optimized;
  })();

  pendingStyleRequests.set(themeMode, request);
  try {
    return cloneStyleSpec(await request);
  } catch (err) {
    styleCache.delete(themeMode);
    throw err;
  } finally {
    if (pendingStyleRequests.get(themeMode) === request) {
      pendingStyleRequests.delete(themeMode);
    }
  }
}

export function invalidateOpenFreeMapStyleCache(themeMode?: MapThemeMode): void {
  if (themeMode) {
    styleCache.delete(themeMode);
    pendingStyleRequests.delete(themeMode);
  } else {
    styleCache.clear();
    pendingStyleRequests.clear();
  }
  cachedPlanetTileJson = null;
  pendingPlanetRequest = null;
}

export function getOptimizedMapLibreOptions(): {
  pixelRatio: number;
  fadeDuration: number;
  refreshExpiredTiles: false;
  cancelPendingTileRequestsWhileZooming: true;
  localIdeographFontFamily: string;
  validateStyle: false;
  attributionControl: false;
} {
  const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
  return {
    pixelRatio: Math.min(Math.max(dpr, 1), 2),
    fadeDuration: 0,
    refreshExpiredTiles: false,
    cancelPendingTileRequestsWhileZooming: true,
    localIdeographFontFamily: "'Noto Sans Telugu', 'Inter', system-ui, sans-serif",
    validateStyle: false,
    attributionControl: false,
  };
}

interface MapReadinessHandlers {
  map: maplibregl.Map;
  timeoutMs?: number;
  onStyleReady: () => void;
  onBaseTilesReady: () => void;
  onFailure: () => void;
}

/**
 * Separates interactive GeoJSON style setup (fires cleanly at `style.load`) from
 * tile loading completion (`sourcedata` on `openmaptiles`, `load`, or `idle`) and enforces
 * a hard loading timeout so stalled tile providers reveal the Retry Map fallback cleanly.
 */
export function attachMapReadinessLifecycle({
  map,
  timeoutMs = MAP_STYLE_TIMEOUT_MS,
  onStyleReady,
  onBaseTilesReady,
  onFailure,
}: MapReadinessHandlers): () => void {
  let disposed = false;
  let styleReady = false;
  let baseReady = false;
  let failed = false;
  let decodedTileEvents = 0;
  let tileSettleTimerId: number | null = null;
  let paintRafId: number | null = null;

  const clearTimers = () => {
    if (timeoutId !== null) {
      window.clearTimeout(timeoutId);
      timeoutId = null;
    }
    if (tileSettleTimerId !== null) {
      window.clearTimeout(tileSettleTimerId);
      tileSettleTimerId = null;
    }
    if (paintRafId !== null) {
      window.cancelAnimationFrame(paintRafId);
      paintRafId = null;
    }
  };

  let timeoutId: number | null = window.setTimeout(() => {
    if (disposed || baseReady || failed) {
      return;
    }
    failed = true;
    clearTimers();
    onFailure();
  }, timeoutMs);

  const completeBaseReady = () => {
    if (disposed || baseReady || failed || !styleReady) {
      return;
    }
    baseReady = true;
    clearTimers();
    onBaseTilesReady();
  };

  const schedulePaintedReady = () => {
    if (disposed || baseReady || failed || !styleReady || paintRafId !== null) {
      return;
    }
    if (typeof window.requestAnimationFrame === "function") {
      paintRafId = window.requestAnimationFrame(() => {
        paintRafId = null;
        completeBaseReady();
      });
      return;
    }
    completeBaseReady();
  };

  const handleStyleLoad = () => {
    if (disposed || failed) {
      return;
    }
    if (!styleReady) {
      styleReady = true;
      onStyleReady();
    }
    try {
      if (map.isSourceLoaded("openmaptiles") && map.areTilesLoaded()) {
        completeBaseReady();
        return;
      }
    } catch {
      // Ignore transient style lookup states
    }
    if (decodedTileEvents >= 2) {
      schedulePaintedReady();
    }
  };

  const handleSourceData = (event: maplibregl.MapSourceDataEvent) => {
    if (disposed || baseReady || failed || !styleReady) {
      return;
    }
    if (event.sourceId !== "openmaptiles" || event.sourceDataType === "metadata") {
      return;
    }
    if (event.isSourceLoaded) {
      try {
        if (map.isSourceLoaded("openmaptiles")) {
          completeBaseReady();
          return;
        }
      } catch {
        completeBaseReady();
        return;
      }
    }
    // Dismiss initial loading once vector tiles are decoded & painted rather than waiting for all edge script glyphs.
    if ("tile" in event && event.tile) {
      decodedTileEvents += 1;
      if (decodedTileEvents >= 2) {
        schedulePaintedReady();
      } else if (tileSettleTimerId === null) {
        tileSettleTimerId = window.setTimeout(() => {
          tileSettleTimerId = null;
          schedulePaintedReady();
        }, 550);
      }
    }
  };

  const handleLoadOrIdle = () => {
    if (!styleReady && !disposed && !failed) {
      styleReady = true;
      onStyleReady();
    }
    completeBaseReady();
  };

  const handleError = (event: maplibregl.ErrorEvent & { sourceId?: string }) => {
    if (disposed || baseReady || failed) {
      return;
    }
    // Fatal style or vector source errors prior to base readiness trigger retry fallback immediately
    if (!styleReady || event.sourceId === "openmaptiles") {
      failed = true;
      clearTimers();
      onFailure();
    }
  };

  map.on("style.load", handleStyleLoad);
  map.on("sourcedata", handleSourceData);
  map.on("load", handleLoadOrIdle);
  map.on("idle", handleLoadOrIdle);
  map.on("error", handleError);

  return () => {
    disposed = true;
    clearTimers();
    map.off("style.load", handleStyleLoad);
    map.off("sourcedata", handleSourceData);
    map.off("load", handleLoadOrIdle);
    map.off("idle", handleLoadOrIdle);
    map.off("error", handleError);
  };
}
