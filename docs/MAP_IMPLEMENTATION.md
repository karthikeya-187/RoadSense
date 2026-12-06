# RoadSense Phase 5 Interactive Hazard Map Implementation

This guide documents the architecture, geospatial query path, privacy safeguards, and operational boundaries of the public `/map` interface implemented in Phase 5.

## 1. Map Architecture

- **Route & Lazy Isolation:** [HazardMapPage.tsx](file:///C:/RoadSense/src/pages/HazardMapPage.tsx) mounts on `/map` via `React.lazy` in [router.tsx](file:///C:/RoadSense/src/app/router.tsx), and [vite.config.ts](file:///C:/RoadSense/vite.config.ts) isolates `maplibre-gl` (`v6.20.0`) into the `vendor-maplibre` chunk alongside its explicit module worker (`maplibre-gl-worker.mjs?url`) so `/` and authentication routes never download map dependencies.
- **Core Modules (`src/features/map/`):**
  - [mapConfig.ts](file:///C:/RoadSense/src/features/map/config/mapConfig.ts): Nationwide India overview bounds (`INDIA_OVERVIEW_BOUNDS`, `67.5..98.0° E, 6.2..37.5° N`), initial fallback center `[78.9629, 22.5937]`, zoom range `3.0–19`, `MAX_BBOX_SPAN_DEGREES = 44.0`, OpenFreeMap style URLs (`liberty` Light / `fiord` Dark), 7 public status visuals (`PUBLIC_HAZARD_STATUSES`), and fallback category keys.
  - [indiaCoverage.ts](file:///C:/RoadSense/src/features/map/utils/indiaCoverage.ts) & [indiaBoundaryData.ts](file:///C:/RoadSense/src/features/map/config/indiaBoundaryData.ts): Simplified Survey of India / DataMeet `MultiPolygon` client coverage check (`2.5 km` coastal/island tolerance; rejects foreign points inside India's bounding box).
  - [geo.ts](file:///C:/RoadSense/src/features/map/utils/geo.ts): `[longitude, latitude]` GeoJSON builders, WGS 84 accuracy circle polygon generator, safe bounding-box span clamping (`<= 44.0` degrees), Haversine helper, and WebGL capability detection.
  - [mapService.ts](file:///C:/RoadSense/src/features/map/services/mapService.ts): Calls Supabase via the lazy singleton client (`find_published_hazards_in_bbox`, `hazard_categories`, `pilot_areas` `code = 'india_in'`) with `AbortSignal` support and a single transient retry on fetch/5xx failure.
  - [useHazardMapData.ts](file:///C:/RoadSense/src/features/map/hooks/useHazardMapData.ts): Manages debounced (`350ms`) bounded queries, monotonic request cancellation, category/status filters, truncation metadata, and selected hazard state.
  - [useBrowserGeolocation.ts](file:///C:/RoadSense/src/features/map/hooks/useBrowserGeolocation.ts): One-time user-triggered `navigator.geolocation.getCurrentPosition` handler plus automatic camera centering on page open when geolocation permission is already `granted` (via `navigator.permissions.query`), falling back cleanly to the India overview otherwise.
  - [HazardMapCanvas.tsx](file:///C:/RoadSense/src/features/map/components/HazardMapCanvas.tsx): WebGL MapLibre GL JS canvas managing Light/Dark style transitions via `style.load` without destroying camera state or duplicating event listeners.

## 2. Map Provider & Attribution

- **Vector Tiles & Styles:** Public OpenFreeMap endpoints (`https://tiles.openfreemap.org/styles/liberty` for Light mode; `https://tiles.openfreemap.org/styles/fiord` for crisp navy-slate legibility in Dark mode) with zero API keys or billing cards.
- **Attribution Preservation:** MapLibre `AttributionControl` (`compact: true`) displays upstream OpenFreeMap / OpenMapTiles / OpenStreetMap attribution unobstructed in the bottom-right corner alongside supplementary notices in [MapLegendPanel.tsx](file:///C:/RoadSense/src/features/map/components/MapLegendPanel.tsx).
- **Resilience:** Unsupported WebGL environments render an accessible non-WebGL fallback while preserving filter controls and the accessible loaded-hazards list; tile/style failures surface a manual retry banner without disguising failures as empty roads.

## 3. Geographical Data Retrieval

- **Database Function:** Migrations `20261203140001` & `20261206120001` define `public.find_published_hazards_in_bbox(...)` with `SECURITY INVOKER`, PostGIS `ST_Intersects(ph.location, ST_MakeEnvelope(...)::extensions.geography)`, explicit WGS 84 / non-NaN bounds validation (`span <= 45.0` degrees to support nationwide India overview queries cleanly), `p_limit` cap (`<= 500`), `p_offset` cap (`<= 10000`), rejection of `'rejected'` status filters, and `COUNT(*) OVER () AS total_matching`.
- **Sanitized Exposure:** Queries execute strictly against `public.published_hazards` (`moderation_status = 'published'`, `lifecycle_status <> 'rejected'`, `hc.is_active = true`), withholding reporter identities, private profiles, raw media paths, and internal moderation records for both anonymous and authenticated callers.

## 4. Nationwide India Coverage Boundary

- Migration `20261206120001` retired the temporary 10 km Nellore-only restriction (`nellore_ap_in` marked `is_active = false`, historical Nellore reports preserved) and activated `india_in` (`coverage_mode = 'verified_polygon'`, `boundary_enforcement_active = true`, `reporting_enabled = false`) backed by a simplified Survey of India / DataMeet (`CC-by-sa 2.5 / ODbL`) `MultiPolygon` subdivided into `680` GIST-indexed tiles (`app_internal.coverage_boundary_tiles`) with `1,000 m` coastal tolerance via `app_internal.is_point_in_india_coverage`.
- **No Bounding Rectangle Shortcut:** Foreign cities inside India's bounding box (such as Lahore, Dhaka, Kathmandu, Thimphu, and Colombo) are rejected by both the PostGIS polygon check and client UX check, while all Indian states, union territories, Rameswaram, Lakshadweep, and Andaman & Nicobar Islands are supported cleanly.

## 5. Browser Location Privacy

- **Permission-Respecting Positioning:** If browser `geolocation` permission is already `granted`, `/map` and `/report` (when no draft pin is set) center on the device position once without persisting it; otherwise `/map` fits the full India overview cleanly and waits for explicit **Locate Me** / **Use My Location** interaction.
- **Session-Only Memory:** Device coordinates, accuracy circles (> 150m low-accuracy warning), and India-boundary check flags stay purely in React component state and are never stored in `localStorage`, `sessionStorage`, or Supabase.

## 6. Filters, Clustering & Status Semantics

- **Filters:** Dynamically loads active categories from `hazard_categories` (all 6 categories) and all 7 public `hazard_lifecycle_status` values (`reported`, `verified_active`, `repair_reported`, `awaiting_verification`, `repair_verified`, `stale`, `reopened`) plus **Clear filters**, **Refresh results**, and viewport counts distinguishing matching/truncated limits from citywide statistics.
- **Clustering:** MapLibre GeoJSON clustering (`clusterMaxZoom: 15`, `clusterRadius: 48`) groups loaded points cleanly and expands smoothly on click. Legend and UI labels explicitly clarify that cluster badges count grouped reports in view, **not** independent community confirmations.
- **Honest Empty & Error States:** Distinguishes active-filter zero results, empty unfiltered streets (_"No published hazards found in this area. Unreported hazards may still exist. The absence of reports does not mean a road is safe."_), and database query errors (never faking zero hazards on failure).

## 7. Known Limitations

- OpenStreetMap upstream place labels follow upstream tagging and are not fully translated into Telugu inside vector tiles.
- Hosted `hazards` preserves historical Nellore pilot report(s) alongside unit fixtures verified in [map.test.tsx](file:///C:/RoadSense/src/tests/map.test.tsx); open public reporting remains disabled pending Phase 16 deployment checks.
- Community tile services (`OpenFreeMap`) operate without commercial SLA guarantees.
