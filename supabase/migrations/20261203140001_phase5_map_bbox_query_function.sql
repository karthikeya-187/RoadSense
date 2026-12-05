-- Migration 10 (Phase 5): Bounded PostGIS bounding-box lookup RPC for the public hazard map.
-- Executes under SECURITY INVOKER directly against the sanitized public.published_hazards view so
-- anonymous and authenticated visitors cannot retrieve unpublished, held, rejected, or private records.

CREATE OR REPLACE FUNCTION public.find_published_hazards_in_bbox(
  p_min_lng double precision,
  p_min_lat double precision,
  p_max_lng double precision,
  p_max_lat double precision,
  p_category_ids uuid[] DEFAULT NULL,
  p_lifecycle_statuses public.hazard_lifecycle_status[] DEFAULT NULL,
  p_limit integer DEFAULT 500,
  p_offset integer DEFAULT 0
)
RETURNS TABLE (
  id uuid,
  category_id uuid,
  category_code text,
  category_translation_key text,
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
  updated_at timestamptz,
  total_matching bigint
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_bbox extensions.geography;
BEGIN
  IF p_min_lng IS NULL OR p_min_lng = 'NaN'::double precision OR p_min_lng < -180.0 OR p_min_lng > 180.0 THEN
    RAISE EXCEPTION 'p_min_lng out of valid WGS 84 range [-180, 180].'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_max_lng IS NULL OR p_max_lng = 'NaN'::double precision OR p_max_lng < -180.0 OR p_max_lng > 180.0 THEN
    RAISE EXCEPTION 'p_max_lng out of valid WGS 84 range [-180, 180].'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_min_lat IS NULL OR p_min_lat = 'NaN'::double precision OR p_min_lat < -90.0 OR p_min_lat > 90.0 THEN
    RAISE EXCEPTION 'p_min_lat out of valid WGS 84 range [-90, 90].'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_max_lat IS NULL OR p_max_lat = 'NaN'::double precision OR p_max_lat < -90.0 OR p_max_lat > 90.0 THEN
    RAISE EXCEPTION 'p_max_lat out of valid WGS 84 range [-90, 90].'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_min_lng >= p_max_lng OR p_min_lat >= p_max_lat THEN
    RAISE EXCEPTION 'Bounding box minimum coordinates must be strictly less than maximum coordinates.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF (p_max_lng - p_min_lng) > 15.0 OR (p_max_lat - p_min_lat) > 15.0 THEN
    RAISE EXCEPTION 'Bounding box span must not exceed 15.0 degrees per query.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 500 THEN
    RAISE EXCEPTION 'p_limit must be between 1 and 500.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_offset IS NULL OR p_offset < 0 OR p_offset > 10000 THEN
    RAISE EXCEPTION 'p_offset must be between 0 and 10000.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_category_ids IS NOT NULL AND coalesce(cardinality(p_category_ids), 0) > 25 THEN
    RAISE EXCEPTION 'Too many category filter entries supplied.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_lifecycle_statuses IS NOT NULL AND ('rejected'::public.hazard_lifecycle_status = ANY(p_lifecycle_statuses)) THEN
    RAISE EXCEPTION 'Lifecycle status filter cannot request rejected hazards on the public map.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_bbox := extensions.ST_MakeEnvelope(
    p_min_lng,
    p_min_lat,
    p_max_lng,
    p_max_lat,
    4326
  )::extensions.geography;

  RETURN QUERY
  SELECT
    ph.id,
    ph.category_id,
    ph.category_code,
    ph.category_translation_key,
    ph.pilot_area_id,
    ph.latitude,
    ph.longitude,
    ph.location_accuracy_meters,
    ph.lifecycle_status,
    ph.estimated_severity,
    ph.severity_uncertainty,
    ph.evidence_confidence,
    ph.confidence_status,
    ph.independent_confirmation_count,
    ph.report_count,
    ph.first_observed_at,
    ph.last_observed_at,
    ph.updated_at,
    COUNT(*) OVER () AS total_matching
  FROM public.published_hazards ph
  WHERE (p_category_ids IS NULL OR ph.category_id = ANY(p_category_ids))
    AND (p_lifecycle_statuses IS NULL OR ph.lifecycle_status = ANY(p_lifecycle_statuses))
    AND extensions.ST_Intersects(ph.location, v_bbox)
  ORDER BY ph.last_observed_at DESC, ph.id ASC
  LIMIT p_limit
  OFFSET p_offset;
END;
$$;

REVOKE ALL ON FUNCTION public.find_published_hazards_in_bbox(
  double precision,
  double precision,
  double precision,
  double precision,
  uuid[],
  public.hazard_lifecycle_status[],
  integer,
  integer
) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.find_published_hazards_in_bbox(
  double precision,
  double precision,
  double precision,
  double precision,
  uuid[],
  public.hazard_lifecycle_status[],
  integer,
  integer
) TO anon, authenticated, service_role;
