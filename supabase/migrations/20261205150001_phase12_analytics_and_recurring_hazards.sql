-- Migration 32 (Phase 12): Public Analytics and Recurring Hazard Insights
--
-- Implements:
--   1. Minimal partial analytics indexes on canonical published hazards.
--   2. Bounded internal date-window normalizer anchored consistently to Asia/Kolkata.
--   3. Read-only sanitized public analytics RPCs (anon + authenticated):
--      - public.get_public_analytics_overview
--      - public.get_public_analytics_category_breakdown
--      - public.get_public_analytics_trends
--      - public.get_public_analytics_hotspots
--      - public.get_public_recurring_hazards
--
-- Accuracy & Security Invariants:
--   - Excludes ALL unpublished, pending_review, held, archived, rejected,
--     suspicious, and child-merged (canonical_hazard_id IS NOT NULL) hazards.
--   - Excludes ALL draft, withdrawn, private, held, or rejected hazard reports
--     and draft/withdrawn/rejected repair claims.
--   - Never double-counts merged reports or multiple repair cycles in median
--     reporting-to-community-resolution calculations (1 canonical duration per hazard).
--   - Never classifies separate unrelated nearby hazards as recurring damage solely
--     by geographic proximity: recurrence requires post-resolution reopening history
--     on the canonical hazard (reopen_count > 0 after repair_verified resolution).
--   - Exposes zero reporter/verifier identities, private notes, photos, or abuse flags.

-- ---------------------------------------------------------------------------
-- 1. Necessary partial indexes for canonical public analytics & recurrence
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_hazards_published_canonical_analytics
  ON public.hazards (category_id, lifecycle_status, first_observed_at DESC)
  WHERE moderation_status = 'published'::public.moderation_publication_status
    AND lifecycle_status <> 'rejected'::public.hazard_lifecycle_status
    AND canonical_hazard_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_hazards_published_recurring
  ON public.hazards (last_reopened_at DESC, first_observed_at DESC)
  WHERE moderation_status = 'published'::public.moderation_publication_status
    AND lifecycle_status <> 'rejected'::public.hazard_lifecycle_status
    AND canonical_hazard_id IS NULL
    AND reopen_count > 0;

-- ---------------------------------------------------------------------------
-- 2. Shared bounded date-window validator (Asia/Kolkata civic day boundaries)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_internal.normalize_analytics_date_window(
  p_date_from date DEFAULT NULL,
  p_date_to date DEFAULT NULL
)
RETURNS TABLE (
  start_ts timestamptz,
  end_excl_ts timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
BEGIN
  IF p_date_from IS NOT NULL AND p_date_to IS NOT NULL THEN
    IF p_date_from > p_date_to THEN
      RAISE EXCEPTION 'Analytics start date cannot be after end date.'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF (p_date_to - p_date_from) > 3650 THEN
      RAISE EXCEPTION 'Analytics date range cannot exceed 3650 days.'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
  END IF;

  RETURN QUERY
  SELECT
    CASE
      WHEN p_date_from IS NOT NULL THEN (p_date_from::timestamp AT TIME ZONE 'Asia/Kolkata')
      ELSE NULL::timestamptz
    END,
    CASE
      WHEN p_date_to IS NOT NULL THEN ((p_date_to + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')
      ELSE NULL::timestamptz
    END;
END;
$$;

REVOKE ALL ON FUNCTION app_internal.normalize_analytics_date_window(date, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_internal.normalize_analytics_date_window(date, date) TO service_role;

-- ---------------------------------------------------------------------------
-- 3. Overview KPI & median resolution aggregate RPC
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_public_analytics_overview(
  p_date_from date DEFAULT NULL,
  p_date_to date DEFAULT NULL,
  p_category_id uuid DEFAULT NULL
)
RETURNS TABLE (
  total_published_hazards bigint,
  community_confirmed_hazards bigint,
  active_open_hazards bigint,
  disputed_hazards bigint,
  active_and_disputed_hazards bigint,
  repair_reported_hazards bigint,
  repair_claims_awaiting_verification bigint,
  community_resolved_hazards bigint,
  stale_hazards bigint,
  recurring_hazards bigint,
  median_hours_to_community_resolution numeric,
  resolved_sample_count bigint,
  submitted_published_reports bigint
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
DECLARE
  v_start_ts timestamptz;
  v_end_excl_ts timestamptz;
BEGIN
  SELECT w.start_ts, w.end_excl_ts
  INTO v_start_ts, v_end_excl_ts
  FROM app_internal.normalize_analytics_date_window(p_date_from, p_date_to) AS w;

  RETURN QUERY
  WITH cohort AS (
    SELECT
      h.id,
      h.lifecycle_status,
      h.reopen_count,
      h.first_observed_at,
      coalesce(
        (
          SELECT min(he.occurred_at)
          FROM public.hazard_events he
          WHERE he.hazard_id = h.id
            AND he.event_type = 'repair_verified'::public.hazard_event_type
        ),
        h.resolved_at
      ) AS first_resolved_at
    FROM public.hazards h
    JOIN public.hazard_categories hc ON hc.id = h.category_id
    WHERE h.moderation_status = 'published'::public.moderation_publication_status
      AND h.lifecycle_status <> 'rejected'::public.hazard_lifecycle_status
      AND h.canonical_hazard_id IS NULL
      AND hc.is_active = true
      AND (p_category_id IS NULL OR h.category_id = p_category_id)
      AND (v_start_ts IS NULL OR h.first_observed_at >= v_start_ts)
      AND (v_end_excl_ts IS NULL OR h.first_observed_at < v_end_excl_ts)
  ),
  resolution_durations AS (
    SELECT
      extract(epoch FROM (c.first_resolved_at - c.first_observed_at)) / 3600.0 AS hours_to_resolution
    FROM cohort c
    WHERE c.first_resolved_at IS NOT NULL
      AND c.first_resolved_at >= c.first_observed_at
  ),
  pending_claims AS (
    SELECT count(DISTINCT rc.id)::bigint AS cnt
    FROM public.repair_claims rc
    JOIN cohort c ON c.id = rc.hazard_id
    WHERE rc.submission_state = 'submitted'
      AND rc.review_state IN (
        'pending_verification'::public.repair_claim_review_state,
        'under_review'::public.repair_claim_review_state,
        'disputed'::public.repair_claim_review_state
      )
  ),
  published_reports AS (
    SELECT count(DISTINCT hr.id)::bigint AS cnt
    FROM public.hazard_reports hr
    JOIN cohort c ON c.id = hr.hazard_id
    WHERE hr.submission_state = 'submitted'
      AND hr.moderation_state = 'published'::public.moderation_publication_status
  )
  SELECT
    count(c.id)::bigint AS total_published_hazards,
    count(c.id) FILTER (
      WHERE c.lifecycle_status = 'verified_active'::public.hazard_lifecycle_status
    )::bigint AS community_confirmed_hazards,
    count(c.id) FILTER (
      WHERE c.lifecycle_status IN (
        'reported'::public.hazard_lifecycle_status,
        'verified_active'::public.hazard_lifecycle_status,
        'reopened'::public.hazard_lifecycle_status
      )
    )::bigint AS active_open_hazards,
    count(c.id) FILTER (
      WHERE c.lifecycle_status = 'awaiting_verification'::public.hazard_lifecycle_status
    )::bigint AS disputed_hazards,
    count(c.id) FILTER (
      WHERE c.lifecycle_status IN (
        'reported'::public.hazard_lifecycle_status,
        'verified_active'::public.hazard_lifecycle_status,
        'reopened'::public.hazard_lifecycle_status,
        'awaiting_verification'::public.hazard_lifecycle_status
      )
    )::bigint AS active_and_disputed_hazards,
    count(c.id) FILTER (
      WHERE c.lifecycle_status = 'repair_reported'::public.hazard_lifecycle_status
    )::bigint AS repair_reported_hazards,
    coalesce((SELECT pc.cnt FROM pending_claims pc), 0)::bigint AS repair_claims_awaiting_verification,
    count(c.id) FILTER (
      WHERE c.lifecycle_status = 'repair_verified'::public.hazard_lifecycle_status
    )::bigint AS community_resolved_hazards,
    count(c.id) FILTER (
      WHERE c.lifecycle_status = 'stale'::public.hazard_lifecycle_status
    )::bigint AS stale_hazards,
    count(c.id) FILTER (WHERE c.reopen_count > 0)::bigint AS recurring_hazards,
    (
      SELECT round((percentile_cont(0.5) WITHIN GROUP (ORDER BY rd.hours_to_resolution))::numeric, 2)
      FROM resolution_durations rd
    ) AS median_hours_to_community_resolution,
    (SELECT count(*)::bigint FROM resolution_durations) AS resolved_sample_count,
    coalesce((SELECT pr.cnt FROM published_reports pr), 0)::bigint AS submitted_published_reports
  FROM cohort c;
END;
$$;

REVOKE ALL ON FUNCTION public.get_public_analytics_overview(date, date, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_analytics_overview(date, date, uuid) TO anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. Category breakdown (overall counts + recurring category frequency)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_public_analytics_category_breakdown(
  p_date_from date DEFAULT NULL,
  p_date_to date DEFAULT NULL,
  p_category_id uuid DEFAULT NULL
)
RETURNS TABLE (
  category_id uuid,
  category_code text,
  category_translation_key text,
  category_name_en text,
  category_name_te text,
  display_order integer,
  total_hazards bigint,
  active_hazards bigint,
  disputed_hazards bigint,
  repair_reported_hazards bigint,
  resolved_hazards bigint,
  stale_hazards bigint,
  recurring_hazards bigint,
  total_reopen_episodes bigint
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
DECLARE
  v_start_ts timestamptz;
  v_end_excl_ts timestamptz;
BEGIN
  SELECT w.start_ts, w.end_excl_ts
  INTO v_start_ts, v_end_excl_ts
  FROM app_internal.normalize_analytics_date_window(p_date_from, p_date_to) AS w;

  RETURN QUERY
  SELECT
    hc.id AS category_id,
    hc.code AS category_code,
    hc.translation_key AS category_translation_key,
    hc.name_en AS category_name_en,
    hc.name_te AS category_name_te,
    hc.display_order,
    count(h.id)::bigint AS total_hazards,
    count(h.id) FILTER (
      WHERE h.lifecycle_status IN (
        'reported'::public.hazard_lifecycle_status,
        'verified_active'::public.hazard_lifecycle_status,
        'reopened'::public.hazard_lifecycle_status
      )
    )::bigint AS active_hazards,
    count(h.id) FILTER (
      WHERE h.lifecycle_status = 'awaiting_verification'::public.hazard_lifecycle_status
    )::bigint AS disputed_hazards,
    count(h.id) FILTER (
      WHERE h.lifecycle_status = 'repair_reported'::public.hazard_lifecycle_status
    )::bigint AS repair_reported_hazards,
    count(h.id) FILTER (
      WHERE h.lifecycle_status = 'repair_verified'::public.hazard_lifecycle_status
    )::bigint AS resolved_hazards,
    count(h.id) FILTER (
      WHERE h.lifecycle_status = 'stale'::public.hazard_lifecycle_status
    )::bigint AS stale_hazards,
    count(h.id) FILTER (WHERE h.reopen_count > 0)::bigint AS recurring_hazards,
    coalesce(sum(h.reopen_count), 0)::bigint AS total_reopen_episodes
  FROM public.hazard_categories hc
  LEFT JOIN public.hazards h
    ON h.category_id = hc.id
   AND h.moderation_status = 'published'::public.moderation_publication_status
   AND h.lifecycle_status <> 'rejected'::public.hazard_lifecycle_status
   AND h.canonical_hazard_id IS NULL
   AND (v_start_ts IS NULL OR h.first_observed_at >= v_start_ts)
   AND (v_end_excl_ts IS NULL OR h.first_observed_at < v_end_excl_ts)
  WHERE hc.is_active = true
    AND (p_category_id IS NULL OR hc.id = p_category_id)
  GROUP BY hc.id, hc.code, hc.translation_key, hc.name_en, hc.name_te, hc.display_order
  ORDER BY count(h.id) DESC, hc.display_order ASC;
END;
$$;

REVOKE ALL ON FUNCTION public.get_public_analytics_category_breakdown(date, date, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_analytics_category_breakdown(date, date, uuid) TO anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. Time-series reporting and community resolution trends
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_public_analytics_trends(
  p_date_from date DEFAULT NULL,
  p_date_to date DEFAULT NULL,
  p_category_id uuid DEFAULT NULL
)
RETURNS TABLE (
  bucket_date date,
  bucket_granularity text,
  published_hazards_count bigint,
  published_reports_count bigint,
  repair_claims_submitted_count bigint,
  community_resolved_count bigint
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
DECLARE
  v_start_ts timestamptz;
  v_end_excl_ts timestamptz;
  v_today_ist date := (timezone('Asia/Kolkata', now()))::date;
  v_min_date date;
  v_max_date date;
  v_span_days integer;
  v_granularity text;
  v_bucket_step interval;
  v_series_start date;
  v_series_end date;
BEGIN
  SELECT w.start_ts, w.end_excl_ts
  INTO v_start_ts, v_end_excl_ts
  FROM app_internal.normalize_analytics_date_window(p_date_from, p_date_to) AS w;

  WITH eligible_hazards AS (
    SELECT
      h.id,
      h.first_observed_at,
      coalesce(
        (
          SELECT min(he.occurred_at)
          FROM public.hazard_events he
          WHERE he.hazard_id = h.id
            AND he.event_type = 'repair_verified'::public.hazard_event_type
        ),
        h.resolved_at
      ) AS first_resolved_at
    FROM public.hazards h
    JOIN public.hazard_categories hc ON hc.id = h.category_id
    WHERE h.moderation_status = 'published'::public.moderation_publication_status
      AND h.lifecycle_status <> 'rejected'::public.hazard_lifecycle_status
      AND h.canonical_hazard_id IS NULL
      AND hc.is_active = true
      AND (p_category_id IS NULL OR h.category_id = p_category_id)
  ),
  activity_dates AS (
    SELECT (timezone('Asia/Kolkata', eh.first_observed_at))::date AS act_date
    FROM eligible_hazards eh
    WHERE (v_start_ts IS NULL OR eh.first_observed_at >= v_start_ts)
      AND (v_end_excl_ts IS NULL OR eh.first_observed_at < v_end_excl_ts)

    UNION ALL

    SELECT (timezone('Asia/Kolkata', eh.first_resolved_at))::date AS act_date
    FROM eligible_hazards eh
    WHERE eh.first_resolved_at IS NOT NULL
      AND (v_start_ts IS NULL OR eh.first_resolved_at >= v_start_ts)
      AND (v_end_excl_ts IS NULL OR eh.first_resolved_at < v_end_excl_ts)

    UNION ALL

    SELECT (timezone('Asia/Kolkata', coalesce(hr.submitted_at, hr.server_received_at)))::date AS act_date
    FROM public.hazard_reports hr
    JOIN eligible_hazards eh ON eh.id = hr.hazard_id
    WHERE hr.submission_state = 'submitted'
      AND hr.moderation_state = 'published'::public.moderation_publication_status
      AND (v_start_ts IS NULL OR coalesce(hr.submitted_at, hr.server_received_at) >= v_start_ts)
      AND (v_end_excl_ts IS NULL OR coalesce(hr.submitted_at, hr.server_received_at) < v_end_excl_ts)

    UNION ALL

    SELECT (timezone('Asia/Kolkata', rc.server_submitted_at))::date AS act_date
    FROM public.repair_claims rc
    JOIN eligible_hazards eh ON eh.id = rc.hazard_id
    WHERE rc.submission_state = 'submitted'
      AND rc.review_state <> 'rejected'::public.repair_claim_review_state
      AND (v_start_ts IS NULL OR rc.server_submitted_at >= v_start_ts)
      AND (v_end_excl_ts IS NULL OR rc.server_submitted_at < v_end_excl_ts)
  )
  SELECT min(ad.act_date), max(ad.act_date)
  INTO v_min_date, v_max_date
  FROM activity_dates ad;

  -- Honest empty result when zero matching public records exist
  IF v_min_date IS NULL THEN
    RETURN;
  END IF;

  v_min_date := coalesce(p_date_from, v_min_date);
  v_max_date := least(coalesce(p_date_to, v_max_date), v_today_ist);
  IF v_max_date < v_min_date THEN
    v_max_date := v_min_date;
  END IF;

  v_span_days := (v_max_date - v_min_date) + 1;
  IF v_span_days <= 45 THEN
    v_granularity := 'day';
    v_bucket_step := interval '1 day';
  ELSIF v_span_days <= 210 THEN
    v_granularity := 'week';
    v_bucket_step := interval '1 week';
  ELSE
    v_granularity := 'month';
    v_bucket_step := interval '1 month';
  END IF;

  v_series_start := date_trunc(v_granularity, v_min_date::timestamp)::date;
  v_series_end := date_trunc(v_granularity, v_max_date::timestamp)::date;

  RETURN QUERY
  WITH eligible_hazards AS (
    SELECT
      h.id,
      h.first_observed_at,
      coalesce(
        (
          SELECT min(he.occurred_at)
          FROM public.hazard_events he
          WHERE he.hazard_id = h.id
            AND he.event_type = 'repair_verified'::public.hazard_event_type
        ),
        h.resolved_at
      ) AS first_resolved_at
    FROM public.hazards h
    JOIN public.hazard_categories hc ON hc.id = h.category_id
    WHERE h.moderation_status = 'published'::public.moderation_publication_status
      AND h.lifecycle_status <> 'rejected'::public.hazard_lifecycle_status
      AND h.canonical_hazard_id IS NULL
      AND hc.is_active = true
      AND (p_category_id IS NULL OR h.category_id = p_category_id)
  ),
  buckets AS (
    SELECT gs::date AS b_date
    FROM generate_series(v_series_start::timestamp, v_series_end::timestamp, v_bucket_step) AS gs
    ORDER BY gs ASC
    LIMIT 125
  ),
  haz_by_bucket AS (
    SELECT
      date_trunc(v_granularity, timezone('Asia/Kolkata', eh.first_observed_at))::date AS b_date,
      count(*)::bigint AS cnt
    FROM eligible_hazards eh
    WHERE (v_start_ts IS NULL OR eh.first_observed_at >= v_start_ts)
      AND (v_end_excl_ts IS NULL OR eh.first_observed_at < v_end_excl_ts)
    GROUP BY 1
  ),
  rep_by_bucket AS (
    SELECT
      date_trunc(v_granularity, timezone('Asia/Kolkata', coalesce(hr.submitted_at, hr.server_received_at)))::date AS b_date,
      count(DISTINCT hr.id)::bigint AS cnt
    FROM public.hazard_reports hr
    JOIN eligible_hazards eh ON eh.id = hr.hazard_id
    WHERE hr.submission_state = 'submitted'
      AND hr.moderation_state = 'published'::public.moderation_publication_status
      AND (v_start_ts IS NULL OR coalesce(hr.submitted_at, hr.server_received_at) >= v_start_ts)
      AND (v_end_excl_ts IS NULL OR coalesce(hr.submitted_at, hr.server_received_at) < v_end_excl_ts)
    GROUP BY 1
  ),
  claims_by_bucket AS (
    SELECT
      date_trunc(v_granularity, timezone('Asia/Kolkata', rc.server_submitted_at))::date AS b_date,
      count(DISTINCT rc.id)::bigint AS cnt
    FROM public.repair_claims rc
    JOIN eligible_hazards eh ON eh.id = rc.hazard_id
    WHERE rc.submission_state = 'submitted'
      AND rc.review_state <> 'rejected'::public.repair_claim_review_state
      AND (v_start_ts IS NULL OR rc.server_submitted_at >= v_start_ts)
      AND (v_end_excl_ts IS NULL OR rc.server_submitted_at < v_end_excl_ts)
    GROUP BY 1
  ),
  res_by_bucket AS (
    SELECT
      date_trunc(v_granularity, timezone('Asia/Kolkata', eh.first_resolved_at))::date AS b_date,
      count(*)::bigint AS cnt
    FROM eligible_hazards eh
    WHERE eh.first_resolved_at IS NOT NULL
      AND (v_start_ts IS NULL OR eh.first_resolved_at >= v_start_ts)
      AND (v_end_excl_ts IS NULL OR eh.first_resolved_at < v_end_excl_ts)
    GROUP BY 1
  )
  SELECT
    b.b_date AS bucket_date,
    v_granularity AS bucket_granularity,
    coalesce(hb.cnt, 0)::bigint AS published_hazards_count,
    coalesce(rb.cnt, 0)::bigint AS published_reports_count,
    coalesce(cb.cnt, 0)::bigint AS repair_claims_submitted_count,
    coalesce(rsb.cnt, 0)::bigint AS community_resolved_count
  FROM buckets b
  LEFT JOIN haz_by_bucket hb ON hb.b_date = b.b_date
  LEFT JOIN rep_by_bucket rb ON rb.b_date = b.b_date
  LEFT JOIN claims_by_bucket cb ON cb.b_date = b.b_date
  LEFT JOIN res_by_bucket rsb ON rsb.b_date = b.b_date
  ORDER BY b.b_date ASC;
END;
$$;

REVOKE ALL ON FUNCTION public.get_public_analytics_trends(date, date, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_analytics_trends(date, date, uuid) TO anon, authenticated;

-- ---------------------------------------------------------------------------
-- 6. PostGIS spatial hotspot aggregation (~275m snapped grid cells)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_public_analytics_hotspots(
  p_date_from date DEFAULT NULL,
  p_date_to date DEFAULT NULL,
  p_category_id uuid DEFAULT NULL,
  p_limit integer DEFAULT 30
)
RETURNS TABLE (
  cell_key text,
  center_latitude double precision,
  center_longitude double precision,
  hazard_count bigint,
  active_count bigint,
  disputed_count bigint,
  repair_pending_count bigint,
  resolved_count bigint,
  stale_count bigint,
  recurring_count bigint,
  top_category_code text,
  top_category_name_en text,
  top_category_name_te text,
  representative_hazard_id uuid,
  latest_observed_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions, app_internal
AS $$
DECLARE
  v_start_ts timestamptz;
  v_end_excl_ts timestamptz;
  v_lim integer := least(greatest(coalesce(p_limit, 30), 1), 50);
BEGIN
  SELECT w.start_ts, w.end_excl_ts
  INTO v_start_ts, v_end_excl_ts
  FROM app_internal.normalize_analytics_date_window(p_date_from, p_date_to) AS w;

  RETURN QUERY
  WITH snapped AS (
    SELECT
      h.id,
      h.location,
      h.lifecycle_status,
      h.reopen_count,
      h.last_observed_at,
      hc.code AS cat_code,
      hc.name_en AS cat_en,
      hc.name_te AS cat_te,
      hc.display_order AS cat_order,
      round(extensions.ST_Y(extensions.ST_SnapToGrid(h.location::extensions.geometry, 0.0025, 0.0025))::numeric, 4) AS grid_lat,
      round(extensions.ST_X(extensions.ST_SnapToGrid(h.location::extensions.geometry, 0.0025, 0.0025))::numeric, 4) AS grid_lng
    FROM public.hazards h
    JOIN public.hazard_categories hc ON hc.id = h.category_id
    WHERE h.moderation_status = 'published'::public.moderation_publication_status
      AND h.lifecycle_status <> 'rejected'::public.hazard_lifecycle_status
      AND h.canonical_hazard_id IS NULL
      AND hc.is_active = true
      AND (p_category_id IS NULL OR h.category_id = p_category_id)
      AND (v_start_ts IS NULL OR h.first_observed_at >= v_start_ts)
      AND (v_end_excl_ts IS NULL OR h.first_observed_at < v_end_excl_ts)
  ),
  cells AS (
    SELECT
      s.grid_lat,
      s.grid_lng,
      (s.grid_lat::text || ',' || s.grid_lng::text) AS c_key,
      extensions.ST_Y(extensions.ST_Centroid(extensions.ST_Collect(s.location::extensions.geometry))) AS c_lat,
      extensions.ST_X(extensions.ST_Centroid(extensions.ST_Collect(s.location::extensions.geometry))) AS c_lng,
      count(s.id)::bigint AS h_count,
      count(s.id) FILTER (
        WHERE s.lifecycle_status IN (
          'reported'::public.hazard_lifecycle_status,
          'verified_active'::public.hazard_lifecycle_status,
          'reopened'::public.hazard_lifecycle_status
        )
      )::bigint AS act_count,
      count(s.id) FILTER (
        WHERE s.lifecycle_status = 'awaiting_verification'::public.hazard_lifecycle_status
      )::bigint AS disp_count,
      count(s.id) FILTER (
        WHERE s.lifecycle_status = 'repair_reported'::public.hazard_lifecycle_status
      )::bigint AS rep_count,
      count(s.id) FILTER (
        WHERE s.lifecycle_status = 'repair_verified'::public.hazard_lifecycle_status
      )::bigint AS res_count,
      count(s.id) FILTER (
        WHERE s.lifecycle_status = 'stale'::public.hazard_lifecycle_status
      )::bigint AS stl_count,
      count(s.id) FILTER (WHERE s.reopen_count > 0)::bigint AS rec_count,
      (array_agg(s.id ORDER BY s.reopen_count DESC, s.last_observed_at DESC, s.id ASC))[1] AS rep_hazard_id,
      max(s.last_observed_at) AS max_obs
    FROM snapped s
    GROUP BY s.grid_lat, s.grid_lng
    ORDER BY count(s.id) DESC, count(s.id) FILTER (WHERE s.reopen_count > 0) DESC, max(s.last_observed_at) DESC
    LIMIT v_lim
  )
  SELECT
    c.c_key AS cell_key,
    c.c_lat AS center_latitude,
    c.c_lng AS center_longitude,
    c.h_count AS hazard_count,
    c.act_count AS active_count,
    c.disp_count AS disputed_count,
    c.rep_count AS repair_pending_count,
    c.res_count AS resolved_count,
    c.stl_count AS stale_count,
    c.rec_count AS recurring_count,
    top_cat.cat_code AS top_category_code,
    top_cat.cat_en AS top_category_name_en,
    top_cat.cat_te AS top_category_name_te,
    c.rep_hazard_id AS representative_hazard_id,
    c.max_obs AS latest_observed_at
  FROM cells c
  CROSS JOIN LATERAL (
    SELECT s2.cat_code, s2.cat_en, s2.cat_te
    FROM snapped s2
    WHERE s2.grid_lat = c.grid_lat
      AND s2.grid_lng = c.grid_lng
    GROUP BY s2.cat_code, s2.cat_en, s2.cat_te, s2.cat_order
    ORDER BY count(*) DESC, s2.cat_order ASC
    LIMIT 1
  ) top_cat
  ORDER BY c.h_count DESC, c.rec_count DESC, c.max_obs DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.get_public_analytics_hotspots(date, date, uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_analytics_hotspots(date, date, uuid, integer) TO anon, authenticated;

-- ---------------------------------------------------------------------------
-- 7. Canonical recurring hazards (post-resolution episode history only)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_public_recurring_hazards(
  p_date_from date DEFAULT NULL,
  p_date_to date DEFAULT NULL,
  p_category_id uuid DEFAULT NULL,
  p_limit integer DEFAULT 20,
  p_offset integer DEFAULT 0
)
RETURNS TABLE (
  hazard_id uuid,
  category_id uuid,
  category_code text,
  category_name_en text,
  category_name_te text,
  latitude double precision,
  longitude double precision,
  location_accuracy_meters double precision,
  reopen_count integer,
  current_lifecycle_episode integer,
  previous_resolution_dates timestamptz[],
  latest_reopened_at timestamptz,
  lifecycle_status public.hazard_lifecycle_status,
  last_observed_at timestamptz,
  total_count bigint
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
DECLARE
  v_start_ts timestamptz;
  v_end_excl_ts timestamptz;
  v_lim integer := least(greatest(coalesce(p_limit, 20), 1), 50);
  v_off integer := greatest(coalesce(p_offset, 0), 0);
BEGIN
  SELECT w.start_ts, w.end_excl_ts
  INTO v_start_ts, v_end_excl_ts
  FROM app_internal.normalize_analytics_date_window(p_date_from, p_date_to) AS w;

  RETURN QUERY
  WITH recurring AS (
    SELECT
      h.id AS h_id,
      h.category_id AS cat_id,
      hc.code AS cat_code,
      hc.name_en AS cat_en,
      hc.name_te AS cat_te,
      h.latitude,
      h.longitude,
      h.location_accuracy_meters,
      h.reopen_count,
      h.current_lifecycle_episode,
      coalesce(
        (
          SELECT array_agg(DISTINCT he.occurred_at ORDER BY he.occurred_at ASC)
          FROM public.hazard_events he
          WHERE he.hazard_id = h.id
            AND he.event_type = 'repair_verified'::public.hazard_event_type
        ),
        CASE
          WHEN h.resolved_at IS NOT NULL THEN ARRAY[h.resolved_at]
          ELSE ARRAY[]::timestamptz[]
        END
      ) AS prev_res_dates,
      coalesce(
        (
          SELECT max(he.occurred_at)
          FROM public.hazard_events he
          WHERE he.hazard_id = h.id
            AND he.event_type = 'hazard_reopened'::public.hazard_event_type
        ),
        h.last_reopened_at
      ) AS latest_reopen_ts,
      h.lifecycle_status,
      h.last_observed_at,
      count(*) OVER ()::bigint AS total_rows
    FROM public.hazards h
    JOIN public.hazard_categories hc ON hc.id = h.category_id
    WHERE h.moderation_status = 'published'::public.moderation_publication_status
      AND h.lifecycle_status <> 'rejected'::public.hazard_lifecycle_status
      AND h.canonical_hazard_id IS NULL
      AND hc.is_active = true
      AND h.reopen_count > 0
      AND (p_category_id IS NULL OR h.category_id = p_category_id)
      AND (v_start_ts IS NULL OR h.first_observed_at >= v_start_ts)
      AND (v_end_excl_ts IS NULL OR h.first_observed_at < v_end_excl_ts)
  )
  SELECT
    r.h_id,
    r.cat_id,
    r.cat_code,
    r.cat_en,
    r.cat_te,
    r.latitude,
    r.longitude,
    r.location_accuracy_meters,
    r.reopen_count,
    r.current_lifecycle_episode,
    r.prev_res_dates,
    r.latest_reopen_ts,
    r.lifecycle_status,
    r.last_observed_at,
    r.total_rows
  FROM recurring r
  ORDER BY r.latest_reopen_ts DESC NULLS LAST, r.reopen_count DESC, r.last_observed_at DESC
  LIMIT v_lim
  OFFSET v_off;
END;
$$;

REVOKE ALL ON FUNCTION public.get_public_recurring_hazards(date, date, uuid, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_recurring_hazards(date, date, uuid, integer, integer) TO anon, authenticated;
