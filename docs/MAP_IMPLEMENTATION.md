# RoadSense Phase 5 Interactive Hazard Map Implementation

This guide documents the architecture, geospatial query path, privacy safeguards, and operational boundaries of the public `/map` interface implemented in Phase 5.

## 1. Map Architecture

- **Route & Lazy Isolation:** [HazardMapPage.tsx](file:///C:/RoadSense/src/pages/HazardMapPage.tsx) mounts on `/map` via `React.lazy` in [router.tsx](file:///C:/RoadSense/src/app/router.tsx), and [vite.config.ts](file:///C:/RoadSense/vite.config.ts) isolates `maplibre-gl` (`v6.20.0`) into the `vendor-maplibre` chunk alongside its explicit module worker (`maplibre-gl-worker.mjs?url`) so `/` and authentication routes never download map dependencies.
- **Core Modules (`src/features/map/`):**
  - [mapConfig.ts](file:///C:/RoadSense/src/features/map/config/mapConfig.ts): Initial Nellore camera and application-defined pilot test coverage center (`[79.9873763, 14.4493717]`, `10,000 m` radius, zoom `13`), OpenFreeMap style URLs (`liberty` Light / `fiord` Dark), 7 public status visuals (`PUBLIC_HAZARD_STATUSES`), and fallback category keys.
  - [geo.ts](file:///C:/RoadSense/src/features/map/utils/geo.ts): `[longitude, latitude]` GeoJSON builders, WGS 84 accuracy circle polygon generator, safe bounding-box span clamping (`<= 14.5` degrees), Haversine helper, and WebGL capability detection.
  - [mapService.ts](file:///C:/RoadSense/src/features/map/services/mapService.ts): Calls Supabase via the lazy singleton client (`find_published_hazards_in_bbox`, `hazard_categories`, `pilot_areas`) with `AbortSignal` support and a single transient retry on fetch/5xx failure.
  - [useHazardMapData.ts](file:///C:/RoadSense/src/features/map/hooks/useHazardMapData.ts): Manages debounced (`350ms`) bounded queries, monotonic request cancellation, category/status filters, truncation metadata, and selected hazard state.
  - [useBrowserGeolocation.ts](file:///C:/RoadSense/src/features/map/hooks/useBrowserGeolocation.ts): One-time user-triggered `navigator.geolocation.getCurrentPosition` handler.
  - [HazardMapCanvas.tsx](file:///C:/RoadSense/src/features/map/components/HazardMapCanvas.tsx): WebGL MapLibre GL JS canvas managing Light/Dark style transitions via `style.load` without destroying camera state or duplicating event listeners.

## 2. Map Provider & Attribution

- **Vector Tiles & Styles:** Public OpenFreeMap endpoints (`https://tiles.openfreemap.org/styles/liberty` for Light mode; `https://tiles.openfreemap.org/styles/fiord` for crisp navy-slate legibility in Dark mode) with zero API keys or billing cards.
- **Attribution Preservation:** MapLibre `AttributionControl` (`compact: true`) displays upstream OpenFreeMap / OpenMapTiles / OpenStreetMap attribution unobstructed in the bottom-right corner alongside supplementary notices in [MapLegendPanel.tsx](file:///C:/RoadSense/src/features/map/components/MapLegendPanel.tsx).
- **Resilience:** Unsupported WebGL environments render an accessible non-WebGL fallback while preserving filter controls and the accessible loaded-hazards list; tile/style failures surface a manual retry banner without disguising failures as empty roads.

## 3. Geographical Data Retrieval

- **Database Function:** Additive migration `20261203140001_phase5_map_bbox_query_function.sql` defines `public.find_published_hazards_in_bbox(...)` with `SECURITY INVOKER`, PostGIS `ST_Intersects(ph.location, ST_MakeEnvelope(...)::extensions.geography)`, explicit WGS 84 / non-NaN bounds validation (`span <= 15.0` degrees), `p_limit` cap (`<= 500`), `p_offset` cap (`<= 10000`), rejection of `'rejected'` status filters, and `COUNT(*) OVER () AS total_matching`.
- **Sanitized Exposure:** Queries execute strictly against `public.published_hazards` (`moderation_status = 'published'`, `lifecycle_status <> 'rejected'`, `hc.is_active = true`), withholding reporter identities, private profiles, raw media paths, and internal moderation records for both anonymous and authenticated callers.

## 4. Nellore Pilot Boundary Status

- Investigation against OpenStreetMap Nominatim resolved Nellore city to point node `node/1598973198` (`14.4493717° N, 79.9873763° E`) rather than a verified, machine-readable Nellore Municipal Corporation polygon.
- In accordance with Phase 5–6 requirements, RoadSense does **not** substitute the entire Nellore District or trace an unofficial municipal polygon. `public.pilot_areas` (`nellore_ap_in`) retains `boundary = NULL`, `boundary_enforcement_active = false`, and `reporting_enabled = false`, while Phase 6 adds application-defined `coverage_mode = 'radius'`, `coverage_center = (14.4493717, 79.9873763)`, and `coverage_radius_meters = 10000` rendered visually on `/map` and `/report` as the dashed **"RoadSense pilot coverage area"** circle.

## 5. Browser Location Privacy

- **Explicit Action Only:** Location is never requested on mount or polled continuously. `navigator.geolocation.getCurrentPosition` runs only when the user clicks **Locate Me**.
- **Session-Only Memory:** Device coordinates, accuracy circles (> 150m low-accuracy warning), and approximate distance from the Nellore reference node (> 15km informational notice) stay purely in React component state and are never stored in `localStorage`, `sessionStorage`, or Supabase.

## 6. Filters, Clustering & Status Semantics

- **Filters:** Dynamically loads active categories from `hazard_categories` (all 6 categories) and all 7 public `hazard_lifecycle_status` values (`reported`, `verified_active`, `repair_reported`, `awaiting_verification`, `repair_verified`, `stale`, `reopened`) plus **Clear filters**, **Refresh results**, and viewport counts distinguishing matching/truncated limits from citywide statistics.
- **Clustering:** MapLibre GeoJSON clustering (`clusterMaxZoom: 15`, `clusterRadius: 48`) groups loaded points cleanly and expands smoothly on click. Legend and UI labels explicitly clarify that cluster badges count grouped reports in view, **not** independent community confirmations.
- **Honest Empty & Error States:** Distinguishes active-filter zero results, empty unfiltered streets (_"No published hazards found in this area. Unreported hazards may still exist. The absence of reports does not mean a road is safe."_), and database query errors (never faking zero hazards on failure).

## 7. Known Limitations

- OpenStreetMap upstream place labels follow upstream tagging and are not fully translated into Telugu inside vector tiles.
- Hosted `hazards` currently holds `0` rows by design until Phase 6 hazard reporting workflows launch; marker/filter/cluster logic is verified via isolated local test fixtures in [map.test.tsx](file:///C:/RoadSense/src/tests/map.test.tsx).
- Community tile services (`OpenFreeMap`) operate without commercial SLA guarantees.
