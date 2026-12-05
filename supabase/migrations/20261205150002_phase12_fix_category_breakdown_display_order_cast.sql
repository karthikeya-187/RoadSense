-- Migration 33 (Phase 12 Hotfix): Cast hazard_categories.display_order (smallint) to integer
-- inside public.get_public_analytics_category_breakdown so strict PL/pgSQL RETURN QUERY type matches cleanly.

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
    hc.display_order::integer AS display_order,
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
