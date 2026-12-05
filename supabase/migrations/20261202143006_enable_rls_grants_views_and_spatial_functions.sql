-- Migration 06: Explicit least-privilege grants, Row Level Security policies,
-- sanitized public interfaces (security_invoker), and parameterized PostGIS lookup functions.
-- Unfinished submission, repair, moderation, and role/reputation write operations remain denied by default.

-- Baseline hygiene: revoke implicit public grants on future tables created by postgres.
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated;

-- Revoke all privileges explicitly across every application table before selective grants.
REVOKE ALL ON TABLE public.hazard_categories FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.pilot_areas FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.profiles FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.user_roles FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.user_reputation FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.hazards FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.hazard_reports FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.report_images FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.hazard_confirmations FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.repair_claims FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.repair_verifications FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.hazard_events FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.moderation_actions FROM PUBLIC, anon, authenticated;

-- Enable Row Level Security on every exposed public table.
ALTER TABLE public.hazard_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pilot_areas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_reputation ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hazards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hazard_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.report_images ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hazard_confirmations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.repair_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.repair_verifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hazard_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.moderation_actions ENABLE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------
-- 1. hazard_categories: public active configuration read; writes denied to clients
-- ---------------------------------------------------------------------------
GRANT SELECT ON TABLE public.hazard_categories TO anon, authenticated;

CREATE POLICY hazard_categories_anon_select_active
  ON public.hazard_categories
  FOR SELECT
  TO anon
  USING (is_active = true);

CREATE POLICY hazard_categories_auth_select_active_or_staff
  ON public.hazard_categories
  FOR SELECT
  TO authenticated
  USING (
    is_active = true
    OR (SELECT app_internal.current_user_has_any_role(ARRAY['moderator', 'administrator']::public.app_role[]))
  );

-- ---------------------------------------------------------------------------
-- 2. pilot_areas: public non-sensitive pilot status configuration read only
-- ---------------------------------------------------------------------------
GRANT SELECT (
  id,
  code,
  name_en,
  name_te,
  state_name,
  country_code,
  is_active,
  reporting_enabled,
  boundary_enforcement_active,
  boundary_source,
  boundary_verified_at,
  boundary_verification_notes,
  created_at,
  updated_at
) ON TABLE public.pilot_areas TO anon, authenticated;

CREATE POLICY pilot_areas_public_select
  ON public.pilot_areas
  FOR SELECT
  TO anon, authenticated
  USING (true);

-- ---------------------------------------------------------------------------
-- 3. profiles: private own-record read only; zero anon access; writes deferred to Phase 4
-- ---------------------------------------------------------------------------
GRANT SELECT ON TABLE public.profiles TO authenticated;

CREATE POLICY profiles_select_own_or_admin
  ON public.profiles
  FOR SELECT
  TO authenticated
  USING (
    (SELECT auth.uid()) = id
    OR (SELECT app_internal.current_user_has_any_role(ARRAY['administrator']::public.app_role[]))
  );

-- ---------------------------------------------------------------------------
-- 4. user_roles: separated privileged authorization read; zero citizen/anon mutation
-- ---------------------------------------------------------------------------
GRANT SELECT ON TABLE public.user_roles TO authenticated;

CREATE POLICY user_roles_select_own_or_admin
  ON public.user_roles
  FOR SELECT
  TO authenticated
  USING (
    (SELECT auth.uid()) = user_id
    OR (SELECT app_internal.current_user_has_any_role(ARRAY['administrator']::public.app_role[]))
  );

-- ---------------------------------------------------------------------------
-- 5. user_reputation: own reputation read only; zero anon read; zero client writes
-- ---------------------------------------------------------------------------
GRANT SELECT ON TABLE public.user_reputation TO authenticated;

CREATE POLICY user_reputation_select_own_or_staff
  ON public.user_reputation
  FOR SELECT
  TO authenticated
  USING (
    (SELECT auth.uid()) = user_id
    OR (SELECT app_internal.current_user_has_any_role(ARRAY['moderator', 'administrator']::public.app_role[]))
  );

-- ---------------------------------------------------------------------------
-- 6. hazards: strict publication gate + column-scoped anon read + public view
-- moderation_status is readable under RLS because non-staff callers only match rows
-- where moderation_status = 'published' and lifecycle_status <> 'rejected'.
-- canonical_hazard_id remains withheld from anonymous callers.
-- ---------------------------------------------------------------------------
GRANT SELECT (
  id,
  category_id,
  pilot_area_id,
  latitude,
  longitude,
  location,
  location_accuracy_meters,
  lifecycle_status,
  moderation_status,
  estimated_severity,
  severity_uncertainty,
  evidence_confidence,
  confidence_status,
  independent_confirmation_count,
  report_count,
  first_observed_at,
  last_observed_at,
  created_at,
  updated_at
) ON TABLE public.hazards TO anon;

GRANT SELECT (
  id,
  category_id,
  pilot_area_id,
  canonical_hazard_id,
  latitude,
  longitude,
  location,
  location_accuracy_meters,
  lifecycle_status,
  moderation_status,
  estimated_severity,
  severity_uncertainty,
  evidence_confidence,
  confidence_status,
  independent_confirmation_count,
  report_count,
  first_observed_at,
  last_observed_at,
  created_at,
  updated_at
) ON TABLE public.hazards TO authenticated;

CREATE POLICY hazards_anon_select_published
  ON public.hazards
  FOR SELECT
  TO anon
  USING (
    moderation_status = 'published'::public.moderation_publication_status
    AND lifecycle_status <> 'rejected'::public.hazard_lifecycle_status
  );

CREATE POLICY hazards_auth_select_published_or_staff
  ON public.hazards
  FOR SELECT
  TO authenticated
  USING (
    (
      moderation_status = 'published'::public.moderation_publication_status
      AND lifecycle_status <> 'rejected'::public.hazard_lifecycle_status
    )
    OR (SELECT app_internal.current_user_has_any_role(ARRAY['moderator', 'administrator']::public.app_role[]))
  );

-- Sanitized public projection executing strictly under caller RLS (security_invoker = true).
CREATE OR REPLACE VIEW public.published_hazards
WITH (security_invoker = true) AS
SELECT
  h.id,
  h.category_id,
  hc.code AS category_code,
  hc.translation_key AS category_translation_key,
  h.pilot_area_id,
  h.latitude,
  h.longitude,
  h.location,
  h.location_accuracy_meters,
  h.lifecycle_status,
  h.estimated_severity,
  h.severity_uncertainty,
  h.evidence_confidence,
  h.confidence_status,
  h.independent_confirmation_count,
  h.report_count,
  h.first_observed_at,
  h.last_observed_at,
  h.created_at,
  h.updated_at
FROM public.hazards h
JOIN public.hazard_categories hc ON hc.id = h.category_id
WHERE h.moderation_status = 'published'::public.moderation_publication_status
  AND h.lifecycle_status <> 'rejected'::public.hazard_lifecycle_status
  AND hc.is_active = true;

REVOKE ALL ON TABLE public.published_hazards FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.published_hazards TO anon, authenticated;

-- ---------------------------------------------------------------------------
-- 7. hazard_reports: reporter own-record read or staff read; zero anon access
-- ---------------------------------------------------------------------------
GRANT SELECT ON TABLE public.hazard_reports TO authenticated;

CREATE POLICY hazard_reports_select_own_or_staff
  ON public.hazard_reports
  FOR SELECT
  TO authenticated
  USING (
    (SELECT auth.uid()) = reporter_id
    OR (SELECT app_internal.current_user_has_any_role(ARRAY['moderator', 'administrator']::public.app_role[]))
  );

-- ---------------------------------------------------------------------------
-- 8. report_images: non-path safe metadata only for uploader/reporter or staff; zero anon access
-- Raw storage_bucket, storage_object_path, checksums, and embeddings stay withheld from direct citizen queries.
-- ---------------------------------------------------------------------------
GRANT SELECT (
  id,
  report_id,
  uploader_id,
  evidence_role,
  mime_type,
  file_size_bytes,
  width_px,
  height_px,
  privacy_status,
  validation_status,
  exif_stripped,
  created_at,
  updated_at
) ON TABLE public.report_images TO authenticated;

CREATE POLICY report_images_select_own_report_or_staff
  ON public.report_images
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.hazard_reports hr
      WHERE hr.id = report_id
        AND hr.reporter_id = (SELECT auth.uid())
    )
    OR (SELECT app_internal.current_user_has_any_role(ARRAY['moderator', 'administrator']::public.app_role[]))
  );

-- ---------------------------------------------------------------------------
-- 9. hazard_confirmations: own confirmation read or staff read; zero anon access
-- ---------------------------------------------------------------------------
GRANT SELECT ON TABLE public.hazard_confirmations TO authenticated;

CREATE POLICY hazard_confirmations_select_own_or_staff
  ON public.hazard_confirmations
  FOR SELECT
  TO authenticated
  USING (
    (SELECT auth.uid()) = confirming_user_id
    OR (SELECT app_internal.current_user_has_any_role(ARRAY['moderator', 'administrator']::public.app_role[]))
  );

-- ---------------------------------------------------------------------------
-- 10. repair_claims: own claim read or staff read; zero anon access
-- ---------------------------------------------------------------------------
GRANT SELECT ON TABLE public.repair_claims TO authenticated;

CREATE POLICY repair_claims_select_own_or_staff
  ON public.repair_claims
  FOR SELECT
  TO authenticated
  USING (
    (SELECT auth.uid()) = claimant_id
    OR (SELECT app_internal.current_user_has_any_role(ARRAY['moderator', 'administrator']::public.app_role[]))
  );

-- ---------------------------------------------------------------------------
-- 11. repair_verifications: own verification read or staff read; zero anon access
-- ---------------------------------------------------------------------------
GRANT SELECT ON TABLE public.repair_verifications TO authenticated;

CREATE POLICY repair_verifications_select_own_or_staff
  ON public.repair_verifications
  FOR SELECT
  TO authenticated
  USING (
    (SELECT auth.uid()) = verifier_id
    OR (SELECT app_internal.current_user_has_any_role(ARRAY['moderator', 'administrator']::public.app_role[]))
  );

-- ---------------------------------------------------------------------------
-- 12. hazard_events: non-PII columns only for published hazards; zero anon access; zero client writes
-- ---------------------------------------------------------------------------
GRANT SELECT (
  id,
  hazard_id,
  event_type,
  previous_lifecycle_status,
  new_lifecycle_status,
  actor_role_snapshot,
  summary_code,
  occurred_at,
  created_at
) ON TABLE public.hazard_events TO authenticated;

CREATE POLICY hazard_events_select_published_hazard_or_staff
  ON public.hazard_events
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.hazards h
      WHERE h.id = hazard_id
        AND h.moderation_status = 'published'::public.moderation_publication_status
        AND h.lifecycle_status <> 'rejected'::public.hazard_lifecycle_status
    )
    OR (SELECT app_internal.current_user_has_any_role(ARRAY['moderator', 'administrator']::public.app_role[]))
  );

-- ---------------------------------------------------------------------------
-- 13. moderation_actions: staff read only; zero access for anon and ordinary citizens
-- ---------------------------------------------------------------------------
GRANT SELECT ON TABLE public.moderation_actions TO authenticated;

CREATE POLICY moderation_actions_select_staff_only
  ON public.moderation_actions
  FOR SELECT
  TO authenticated
  USING (
    (SELECT app_internal.current_user_has_any_role(ARRAY['moderator', 'administrator']::public.app_role[]))
  );

-- ---------------------------------------------------------------------------
-- Parameterized PostGIS Spatial Lookup Foundations (Section 10)
-- ---------------------------------------------------------------------------

-- Public/authenticated spatial query helper using SECURITY INVOKER so RLS is never bypassed
-- and unpublished or rejected hazards can never be returned to unauthorized callers.
CREATE OR REPLACE FUNCTION public.find_published_hazards_within_meters(
  p_longitude double precision,
  p_latitude double precision,
  p_radius_meters double precision DEFAULT 250.0,
  p_category_id uuid DEFAULT NULL,
  p_limit integer DEFAULT 50
)
RETURNS TABLE (
  id uuid,
  category_id uuid,
  pilot_area_id uuid,
  latitude double precision,
  longitude double precision,
  location_accuracy_meters double precision,
  lifecycle_status public.hazard_lifecycle_status,
  estimated_severity smallint,
  severity_uncertainty text,
  evidence_confidence numeric,
  confidence_status text,
  independent_confirmation_count integer,
  report_count integer,
  first_observed_at timestamptz,
  last_observed_at timestamptz,
  distance_meters double precision
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_origin extensions.geography;
BEGIN
  IF p_longitude IS NULL OR p_longitude < -180.0 OR p_longitude > 180.0 THEN
    RAISE EXCEPTION 'Longitude out of valid WGS 84 range [-180, 180].'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_latitude IS NULL OR p_latitude < -90.0 OR p_latitude > 90.0 THEN
    RAISE EXCEPTION 'Latitude out of valid WGS 84 range [-90, 90].'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_radius_meters IS NULL OR p_radius_meters <= 0.0 OR p_radius_meters > 5000.0 THEN
    RAISE EXCEPTION 'Search radius must be strictly within (0, 5000] meters.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 200 THEN
    RAISE EXCEPTION 'Result limit must be between 1 and 200.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_origin := extensions.ST_SetSRID(
    extensions.ST_MakePoint(p_longitude, p_latitude),
    4326
  )::extensions.geography;

  RETURN QUERY
  SELECT
    h.id,
    h.category_id,
    h.pilot_area_id,
    h.latitude,
    h.longitude,
    h.location_accuracy_meters,
    h.lifecycle_status,
    h.estimated_severity,
    h.severity_uncertainty,
    h.evidence_confidence,
    h.confidence_status,
    h.independent_confirmation_count,
    h.report_count,
    h.first_observed_at,
    h.last_observed_at,
    extensions.ST_Distance(h.location, v_origin) AS distance_meters
  FROM public.hazards h
  WHERE h.moderation_status = 'published'::public.moderation_publication_status
    AND h.lifecycle_status <> 'rejected'::public.hazard_lifecycle_status
    AND (p_category_id IS NULL OR h.category_id = p_category_id)
    AND extensions.ST_DWithin(h.location, v_origin, p_radius_meters)
  ORDER BY extensions.ST_Distance(h.location, v_origin) ASC, h.last_observed_at DESC
  LIMIT p_limit;
END;
$$;

REVOKE ALL ON FUNCTION public.find_published_hazards_within_meters(double precision, double precision, double precision, uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.find_published_hazards_within_meters(double precision, double precision, double precision, uuid, integer) TO anon, authenticated, service_role;

-- Internal-only spatial triage lookup (future Phase 9 duplicate candidate discovery).
-- Accessible strictly to service_role; never grants anonymous or citizen read access to unpublished hazards.
CREATE OR REPLACE FUNCTION app_internal.find_nearby_hazard_candidates(
  p_longitude double precision,
  p_latitude double precision,
  p_radius_meters double precision DEFAULT 100.0,
  p_category_id uuid DEFAULT NULL,
  p_limit integer DEFAULT 25
)
RETURNS TABLE (
  hazard_id uuid,
  category_id uuid,
  lifecycle_status public.hazard_lifecycle_status,
  moderation_status public.moderation_publication_status,
  distance_meters double precision,
  last_observed_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_origin extensions.geography;
BEGIN
  IF p_longitude IS NULL OR p_longitude < -180.0 OR p_longitude > 180.0 THEN
    RAISE EXCEPTION 'Longitude out of valid WGS 84 range [-180, 180].'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_latitude IS NULL OR p_latitude < -90.0 OR p_latitude > 90.0 THEN
    RAISE EXCEPTION 'Latitude out of valid WGS 84 range [-90, 90].'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_radius_meters IS NULL OR p_radius_meters <= 0.0 OR p_radius_meters > 2000.0 THEN
    RAISE EXCEPTION 'Candidate triage radius must be strictly within (0, 2000] meters.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 100 THEN
    RAISE EXCEPTION 'Candidate limit must be between 1 and 100.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_origin := extensions.ST_SetSRID(
    extensions.ST_MakePoint(p_longitude, p_latitude),
    4326
  )::extensions.geography;

  RETURN QUERY
  SELECT
    h.id AS hazard_id,
    h.category_id,
    h.lifecycle_status,
    h.moderation_status,
    extensions.ST_Distance(h.location, v_origin) AS distance_meters,
    h.last_observed_at
  FROM public.hazards h
  WHERE h.lifecycle_status <> 'rejected'::public.hazard_lifecycle_status
    AND (p_category_id IS NULL OR h.category_id = p_category_id)
    AND extensions.ST_DWithin(h.location, v_origin, p_radius_meters)
  ORDER BY extensions.ST_Distance(h.location, v_origin) ASC, h.last_observed_at DESC
  LIMIT p_limit;
END;
$$;

REVOKE ALL ON FUNCTION app_internal.find_nearby_hazard_candidates(double precision, double precision, double precision, uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_internal.find_nearby_hazard_candidates(double precision, double precision, double precision, uuid, integer) TO service_role;
