-- Migration 11 (Phase 6): Hazard reporting workflow, application-defined Nellore
-- pilot coverage radius, server-controlled pilot allowlist/quotas, storage RLS,
-- and atomic RPCs for draft creation, evidence validation, finalization, and
-- owner-only report inspection.
--
-- Security and epistemological invariants:
--   - pilot_areas.boundary remains NULL and boundary_enforcement_active remains false
--     because no authoritative municipal boundary polygon has been imported yet.
--   - pilot_areas.reporting_enabled remains false and app_internal.reporting_policy
--     keeps public_reporting_enabled = false by default until intentional launch.
--   - Raw tables hazard_reports and report_images remain write-denied to authenticated
--     and anon clients; all mutations flow through SECURITY DEFINER RPCs.
--   - storage.objects policies grant access strictly TO authenticated (never anon).
--   - Reported hazards enter submission_state = 'submitted' and
--     moderation_state = 'pending_review' with hazard_id = NULL; they never
--     auto-publish onto public.published_hazards.

-- ---------------------------------------------------------------------------
-- 1. Application-defined pilot coverage radius on public.pilot_areas
-- ---------------------------------------------------------------------------
ALTER TABLE public.pilot_areas
  ADD COLUMN IF NOT EXISTS coverage_mode text NOT NULL DEFAULT 'radius'
    CHECK (coverage_mode IN ('radius', 'verified_polygon')),
  ADD COLUMN IF NOT EXISTS coverage_center_latitude double precision NULL
    CHECK (
      coverage_center_latitude IS NULL
      OR coverage_center_latitude BETWEEN -90.0 AND 90.0
    ),
  ADD COLUMN IF NOT EXISTS coverage_center_longitude double precision NULL
    CHECK (
      coverage_center_longitude IS NULL
      OR coverage_center_longitude BETWEEN -180.0 AND 180.0
    ),
  ADD COLUMN IF NOT EXISTS coverage_center extensions.geography(Point, 4326) NULL,
  ADD COLUMN IF NOT EXISTS coverage_radius_meters integer NULL
    CHECK (
      coverage_radius_meters IS NULL
      OR coverage_radius_meters BETWEEN 500 AND 100000
    );

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'chk_pilot_areas_coverage_center_consistency'
      AND conrelid = 'public.pilot_areas'::regclass
  ) THEN
    ALTER TABLE public.pilot_areas
      ADD CONSTRAINT chk_pilot_areas_coverage_center_consistency CHECK (
        (coverage_center_latitude IS NULL) = (coverage_center_longitude IS NULL)
        AND (coverage_center_latitude IS NULL) = (coverage_center IS NULL)
        AND (
          coverage_center IS NULL
          OR (
            extensions.ST_SRID(coverage_center::extensions.geometry) = 4326
            AND extensions.GeometryType(coverage_center::extensions.geometry) = 'POINT'
            AND abs(extensions.ST_X(coverage_center::extensions.geometry) - coverage_center_longitude) < 1e-7
            AND abs(extensions.ST_Y(coverage_center::extensions.geometry) - coverage_center_latitude) < 1e-7
          )
        )
      );
  END IF;
END
$$;

-- Configure the initial application-defined Nellore reporting coverage radius
-- without altering boundary (NULL), boundary_enforcement_active (false), or
-- reporting_enabled (false).
UPDATE public.pilot_areas
SET
  coverage_mode = 'radius',
  coverage_center_latitude = 14.4493717,
  coverage_center_longitude = 79.9873763,
  coverage_center = extensions.ST_SetSRID(
    extensions.ST_MakePoint(79.9873763, 14.4493717),
    4326
  )::extensions.geography,
  coverage_radius_meters = 10000,
  updated_at = timezone('utc', now())
WHERE code = 'nellore_ap_in';

GRANT SELECT (
  coverage_mode,
  coverage_center_latitude,
  coverage_center_longitude,
  coverage_radius_meters
) ON TABLE public.pilot_areas TO anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Phase 6 columns & indexes on hazard_reports and report_images
-- ---------------------------------------------------------------------------
ALTER TABLE public.hazard_reports
  ADD COLUMN IF NOT EXISTS pilot_area_id uuid NULL
    REFERENCES public.pilot_areas(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS location_source text NOT NULL DEFAULT 'manual_pin'
    CHECK (location_source IN ('browser_gps', 'manual_pin', 'gps_adjusted')),
  ADD COLUMN IF NOT EXISTS landmark_note text NULL
    CHECK (
      landmark_note IS NULL
      OR char_length(btrim(landmark_note)) BETWEEN 1 AND 200
    ),
  ADD COLUMN IF NOT EXISTS expires_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS submitted_at timestamptz NULL;

CREATE INDEX IF NOT EXISTS idx_hazard_reports_reporter_state_submitted
  ON public.hazard_reports (reporter_id, submission_state, submitted_at DESC)
  WHERE reporter_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_hazard_reports_draft_expires
  ON public.hazard_reports (expires_at)
  WHERE submission_state = 'draft_pending_evidence';

ALTER TABLE public.report_images
  ADD COLUMN IF NOT EXISTS capture_source text NOT NULL DEFAULT 'gallery_file'
    CHECK (capture_source IN ('camera_capture', 'gallery_file'));

CREATE UNIQUE INDEX IF NOT EXISTS uq_report_images_single_hazard_photo
  ON public.report_images (report_id)
  WHERE evidence_role = 'hazard_report';

-- Cap original evidence bucket objects at 1 MiB to protect Supabase Free Tier
-- storage and egress budgets alongside client-side compression.
UPDATE storage.buckets
SET
  file_size_limit = 1048576,
  allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp']
WHERE id = 'private-evidence-originals';

-- ---------------------------------------------------------------------------
-- 3. Server-controlled reporting policy & tester allowlist in app_internal
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app_internal.reporting_policy (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  pilot_area_code text NOT NULL DEFAULT 'nellore_ap_in'
    REFERENCES public.pilot_areas(code) ON UPDATE CASCADE ON DELETE RESTRICT,
  public_reporting_enabled boolean NOT NULL DEFAULT false,
  max_reports_per_hour integer NOT NULL DEFAULT 5
    CHECK (max_reports_per_hour BETWEEN 1 AND 100),
  max_reports_per_day integer NOT NULL DEFAULT 20
    CHECK (max_reports_per_day BETWEEN 1 AND 500),
  max_active_drafts integer NOT NULL DEFAULT 3
    CHECK (max_active_drafts BETWEEN 1 AND 20),
  max_images_per_report integer NOT NULL DEFAULT 1
    CHECK (max_images_per_report = 1),
  max_image_bytes integer NOT NULL DEFAULT 1048576
    CHECK (max_image_bytes BETWEEN 10240 AND 10485760),
  draft_ttl_minutes integer NOT NULL DEFAULT 60
    CHECK (draft_ttl_minutes BETWEEN 5 AND 1440),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

INSERT INTO app_internal.reporting_policy (
  id,
  pilot_area_code,
  public_reporting_enabled,
  max_reports_per_hour,
  max_reports_per_day,
  max_active_drafts,
  max_images_per_report,
  max_image_bytes,
  draft_ttl_minutes
)
VALUES (
  true,
  'nellore_ap_in',
  false,
  5,
  20,
  3,
  1,
  1048576,
  60
)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS app_internal.reporting_allowlist (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  note text NOT NULL DEFAULT 'pilot_tester'
    CHECK (char_length(btrim(note)) BETWEEN 1 AND 200),
  is_active boolean NOT NULL DEFAULT true,
  created_by text NOT NULL DEFAULT 'operator'
    CHECK (char_length(btrim(created_by)) BETWEEN 1 AND 120),
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

ALTER TABLE app_internal.reporting_policy ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_internal.reporting_allowlist ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE app_internal.reporting_policy FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE app_internal.reporting_allowlist FROM PUBLIC, anon, authenticated;
GRANT SELECT, UPDATE ON TABLE app_internal.reporting_policy TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE app_internal.reporting_allowlist TO service_role;

CREATE OR REPLACE FUNCTION app_internal.get_reporting_eligibility_state(p_user_id uuid)
RETURNS TABLE (
  is_eligible boolean,
  eligibility_reason text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
  SELECT
    CASE
      WHEN p_user_id IS NULL THEN false
      WHEN EXISTS (
        SELECT 1
        FROM app_internal.reporting_policy rp
        JOIN public.pilot_areas pa ON pa.code = rp.pilot_area_code
        WHERE rp.id = true
          AND rp.public_reporting_enabled = true
          AND pa.reporting_enabled = true
      ) THEN true
      WHEN EXISTS (
        SELECT 1
        FROM app_internal.reporting_allowlist ra
        WHERE ra.user_id = p_user_id
          AND ra.is_active = true
      ) THEN true
      ELSE false
    END AS is_eligible,
    CASE
      WHEN p_user_id IS NULL THEN 'unauthenticated'
      WHEN EXISTS (
        SELECT 1
        FROM app_internal.reporting_policy rp
        JOIN public.pilot_areas pa ON pa.code = rp.pilot_area_code
        WHERE rp.id = true
          AND rp.public_reporting_enabled = true
          AND pa.reporting_enabled = true
      ) THEN 'public_pilot_enabled'
      WHEN EXISTS (
        SELECT 1
        FROM app_internal.reporting_allowlist ra
        WHERE ra.user_id = p_user_id
          AND ra.is_active = true
      ) THEN 'allowlisted'
      ELSE 'pilot_restricted'
    END AS eligibility_reason;
$$;

REVOKE ALL ON FUNCTION app_internal.get_reporting_eligibility_state(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_internal.get_reporting_eligibility_state(uuid) TO service_role;

CREATE OR REPLACE FUNCTION app_internal.is_valid_draft_storage_upload(
  p_bucket_id text,
  p_object_name text,
  p_user_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, storage, app_internal
AS $$
  SELECT
    p_user_id IS NOT NULL
    AND p_bucket_id = 'private-evidence-originals'
    AND position('..' in coalesce(p_object_name, '')) = 0
    AND array_length(storage.foldername(p_object_name), 1) = 2
    AND (storage.foldername(p_object_name))[1] = p_user_id::text
    AND lower(storage.extension(p_object_name)) IN ('jpg', 'jpeg', 'png', 'webp')
    AND EXISTS (
      SELECT 1
      FROM public.hazard_reports hr
      WHERE hr.id::text = (storage.foldername(p_object_name))[2]
        AND hr.reporter_id = p_user_id
        AND hr.submission_state = 'draft_pending_evidence'
        AND (hr.expires_at IS NULL OR hr.expires_at > timezone('utc', now()))
        AND NOT EXISTS (
          SELECT 1
          FROM public.report_images ri
          WHERE ri.report_id = hr.id
        )
    );
$$;

REVOKE ALL ON FUNCTION app_internal.is_valid_draft_storage_upload(text, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION app_internal.is_valid_draft_storage_upload(text, text, uuid) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Private Storage RLS policies (strictly TO authenticated; never TO anon)
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS roadsense_draft_evidence_insert ON storage.objects;
CREATE POLICY roadsense_draft_evidence_insert
  ON storage.objects
  FOR INSERT
  TO authenticated
  WITH CHECK (
    app_internal.is_valid_draft_storage_upload(
      bucket_id,
      name,
      (SELECT auth.uid())
    )
  );

DROP POLICY IF EXISTS roadsense_private_evidence_select ON storage.objects;
CREATE POLICY roadsense_private_evidence_select
  ON storage.objects
  FOR SELECT
  TO authenticated
  USING (
    bucket_id IN ('private-evidence-originals', 'private-evidence-redacted')
    AND (
      (
        array_length(storage.foldername(name), 1) >= 2
        AND (storage.foldername(name))[1] = (SELECT auth.uid()::text)
      )
      OR (SELECT app_internal.current_user_has_any_role(ARRAY['moderator', 'administrator']::public.app_role[]))
    )
  );

DROP POLICY IF EXISTS roadsense_draft_evidence_delete ON storage.objects;
CREATE POLICY roadsense_draft_evidence_delete
  ON storage.objects
  FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'private-evidence-originals'
    AND array_length(storage.foldername(name), 1) = 2
    AND (storage.foldername(name))[1] = (SELECT auth.uid()::text)
    AND EXISTS (
      SELECT 1
      FROM public.hazard_reports hr
      WHERE hr.id::text = (storage.foldername(name))[2]
        AND hr.reporter_id = (SELECT auth.uid())
        AND hr.submission_state = 'draft_pending_evidence'
    )
  );

-- ---------------------------------------------------------------------------
-- 5. Public SECURITY DEFINER RPCs for Phase 6 reporting lifecycle
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_my_reporting_eligibility()
RETURNS TABLE (
  is_eligible boolean,
  eligibility_reason text,
  pilot_area_id uuid,
  pilot_area_code text,
  coverage_mode text,
  coverage_center_latitude double precision,
  coverage_center_longitude double precision,
  coverage_radius_meters integer,
  public_reporting_enabled boolean,
  max_reports_per_hour integer,
  max_reports_per_day integer,
  max_active_drafts integer,
  max_image_bytes integer,
  reports_last_hour integer,
  reports_last_day integer,
  active_drafts integer
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
DECLARE
  v_user_id uuid;
  v_now timestamptz := timezone('utc', now());
  v_eligibility record;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication is required to inspect reporting eligibility.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT es.is_eligible, es.eligibility_reason
  INTO v_eligibility
  FROM app_internal.get_reporting_eligibility_state(v_user_id) es;

  RETURN QUERY
  SELECT
    v_eligibility.is_eligible,
    v_eligibility.eligibility_reason,
    pa.id AS pilot_area_id,
    pa.code AS pilot_area_code,
    pa.coverage_mode,
    pa.coverage_center_latitude,
    pa.coverage_center_longitude,
    pa.coverage_radius_meters,
    (rp.public_reporting_enabled AND pa.reporting_enabled) AS public_reporting_enabled,
    rp.max_reports_per_hour,
    rp.max_reports_per_day,
    rp.max_active_drafts,
    rp.max_image_bytes,
    (
      SELECT count(*)::integer
      FROM public.hazard_reports hr
      WHERE hr.reporter_id = v_user_id
        AND hr.submission_state = 'submitted'
        AND hr.submitted_at >= (v_now - interval '1 hour')
    ) AS reports_last_hour,
    (
      SELECT count(*)::integer
      FROM public.hazard_reports hr
      WHERE hr.reporter_id = v_user_id
        AND hr.submission_state = 'submitted'
        AND hr.submitted_at >= (v_now - interval '24 hours')
    ) AS reports_last_day,
    (
      SELECT count(*)::integer
      FROM public.hazard_reports hr
      WHERE hr.reporter_id = v_user_id
        AND hr.submission_state = 'draft_pending_evidence'
        AND (hr.expires_at IS NULL OR hr.expires_at > v_now)
    ) AS active_drafts
  FROM app_internal.reporting_policy rp
  JOIN public.pilot_areas pa ON pa.code = rp.pilot_area_code
  WHERE rp.id = true;
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_reporting_eligibility() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_reporting_eligibility() TO authenticated;

CREATE OR REPLACE FUNCTION public.create_hazard_report_draft(
  p_idempotency_key uuid,
  p_category_id uuid,
  p_latitude double precision,
  p_longitude double precision,
  p_location_source text DEFAULT 'manual_pin',
  p_gps_accuracy_meters double precision DEFAULT NULL,
  p_description text DEFAULT NULL,
  p_landmark_note text DEFAULT NULL,
  p_client_captured_at timestamptz DEFAULT NULL,
  p_image_extension text DEFAULT 'webp'
)
RETURNS TABLE (
  report_id uuid,
  submission_state text,
  moderation_state public.moderation_publication_status,
  storage_bucket text,
  suggested_object_path text,
  expires_at timestamptz,
  already_submitted boolean
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions, app_internal
AS $$
DECLARE
  v_user_id uuid;
  v_now timestamptz := timezone('utc', now());
  v_policy app_internal.reporting_policy%ROWTYPE;
  v_pilot public.pilot_areas%ROWTYPE;
  v_eligibility record;
  v_existing public.hazard_reports%ROWTYPE;
  v_ext text;
  v_description text;
  v_landmark text;
  v_point extensions.geography;
  v_active_drafts integer;
  v_hour_count integer;
  v_day_count integer;
  v_report_id uuid;
  v_expires_at timestamptz;
  v_category_active boolean;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication is required to create a hazard report draft.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_idempotency_key IS NULL OR p_category_id IS NULL THEN
    RAISE EXCEPTION 'Idempotency key and category identifier are required.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('roadsense_report:' || v_user_id::text));

  SELECT * INTO v_policy
  FROM app_internal.reporting_policy
  WHERE id = true;

  SELECT * INTO v_pilot
  FROM public.pilot_areas
  WHERE code = v_policy.pilot_area_code;

  IF v_pilot.id IS NULL OR v_pilot.coverage_center IS NULL OR v_pilot.coverage_radius_meters IS NULL THEN
    RAISE EXCEPTION 'Pilot coverage configuration is not available.'
      USING ERRCODE = 'internal_error';
  END IF;

  v_ext := lower(btrim(coalesce(p_image_extension, 'webp')));
  IF v_ext = 'jpeg' THEN
    v_ext := 'jpg';
  END IF;
  IF v_ext NOT IN ('webp', 'jpg', 'png') THEN
    RAISE EXCEPTION 'Unsupported image format extension. Allowed: webp, jpg, png.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- Expire stale unfinalized drafts for this reporter before counting draft slots.
  UPDATE public.hazard_reports
  SET
    submission_state = 'withdrawn',
    updated_at = v_now
  WHERE reporter_id = v_user_id
    AND public.hazard_reports.submission_state = 'draft_pending_evidence'
    AND public.hazard_reports.expires_at IS NOT NULL
    AND public.hazard_reports.expires_at <= v_now;

  -- Idempotency check before consuming new draft or rate-limit capacity.
  SELECT * INTO v_existing
  FROM public.hazard_reports hr
  WHERE hr.reporter_id = v_user_id
    AND hr.client_idempotency_key = p_idempotency_key;

  IF FOUND THEN
    IF v_existing.submission_state = 'submitted' THEN
      RETURN QUERY
      SELECT
        v_existing.id,
        v_existing.submission_state,
        v_existing.moderation_state,
        'private-evidence-originals'::text,
        coalesce(
          (
            SELECT ri.storage_object_path
            FROM public.report_images ri
            WHERE ri.report_id = v_existing.id
            LIMIT 1
          ),
          ''
        ),
        v_existing.expires_at,
        true;
      RETURN;
    ELSIF v_existing.submission_state = 'draft_pending_evidence' THEN
      v_expires_at := v_now + make_interval(mins => v_policy.draft_ttl_minutes);
      UPDATE public.hazard_reports
      SET
        expires_at = v_expires_at,
        updated_at = v_now
      WHERE id = v_existing.id;

      RETURN QUERY
      SELECT
        v_existing.id,
        v_existing.submission_state,
        v_existing.moderation_state,
        'private-evidence-originals'::text,
        (v_user_id::text || '/' || v_existing.id::text || '/' || gen_random_uuid()::text || '.' || v_ext),
        v_expires_at,
        false;
      RETURN;
    ELSE
      RAISE EXCEPTION 'This submission idempotency key belongs to a closed or withdrawn report.'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
  END IF;

  SELECT es.is_eligible, es.eligibility_reason
  INTO v_eligibility
  FROM app_internal.get_reporting_eligibility_state(v_user_id) es;

  IF NOT v_eligibility.is_eligible THEN
    RAISE EXCEPTION 'Hazard reporting is currently restricted to approved pilot test accounts while pilot verification checks are underway.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT hc.is_active INTO v_category_active
  FROM public.hazard_categories hc
  WHERE hc.id = p_category_id;

  IF NOT coalesce(v_category_active, false) THEN
    RAISE EXCEPTION 'Selected hazard category is invalid or inactive.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_latitude IS NULL OR p_latitude = 'NaN'::double precision OR p_latitude < -90.0 OR p_latitude > 90.0 THEN
    RAISE EXCEPTION 'Latitude must be within [-90, 90].'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_longitude IS NULL OR p_longitude = 'NaN'::double precision OR p_longitude < -180.0 OR p_longitude > 180.0 THEN
    RAISE EXCEPTION 'Longitude must be within [-180, 180].'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_location_source IS NULL OR p_location_source NOT IN ('browser_gps', 'manual_pin', 'gps_adjusted') THEN
    RAISE EXCEPTION 'Invalid location_source value.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_gps_accuracy_meters IS NOT NULL AND (
    p_gps_accuracy_meters = 'NaN'::double precision
    OR p_gps_accuracy_meters < 0.0
    OR p_gps_accuracy_meters > 50000.0
  ) THEN
    RAISE EXCEPTION 'gps_accuracy_meters must be between 0 and 50000 meters.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_description := nullif(btrim(coalesce(p_description, '')), '');
  IF v_description IS NOT NULL AND char_length(v_description) > 1000 THEN
    RAISE EXCEPTION 'Description exceeds the 1000-character limit.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_landmark := nullif(btrim(coalesce(p_landmark_note, '')), '');
  IF v_landmark IS NOT NULL AND char_length(v_landmark) > 200 THEN
    RAISE EXCEPTION 'Landmark note exceeds the 200-character limit.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_point := extensions.ST_SetSRID(
    extensions.ST_MakePoint(p_longitude, p_latitude),
    4326
  )::extensions.geography;

  IF NOT extensions.ST_DWithin(
    v_point,
    v_pilot.coverage_center,
    v_pilot.coverage_radius_meters::double precision
  ) THEN
    RAISE EXCEPTION 'Selected location is outside the Nellore pilot coverage radius (10 km from central Nellore).'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF v_pilot.boundary_enforcement_active = true AND v_pilot.boundary IS NOT NULL THEN
    IF NOT extensions.ST_Covers(v_pilot.boundary, v_point) THEN
      RAISE EXCEPTION 'Selected location lies outside the verified pilot area boundary.'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
  END IF;

  SELECT count(*)::integer INTO v_active_drafts
  FROM public.hazard_reports hr
  WHERE hr.reporter_id = v_user_id
    AND hr.submission_state = 'draft_pending_evidence'
    AND (hr.expires_at IS NULL OR hr.expires_at > v_now);

  IF v_active_drafts >= v_policy.max_active_drafts THEN
    RAISE EXCEPTION 'Too many unsubmitted hazard drafts in progress. Please complete or cancel an active draft before starting another.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT count(*)::integer INTO v_hour_count
  FROM public.hazard_reports hr
  WHERE hr.reporter_id = v_user_id
    AND hr.submission_state = 'submitted'
    AND hr.submitted_at >= (v_now - interval '1 hour');

  IF v_hour_count >= v_policy.max_reports_per_hour THEN
    RAISE EXCEPTION 'Hourly reporting limit reached (% reports per hour). Please wait before submitting another hazard.', v_policy.max_reports_per_hour
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT count(*)::integer INTO v_day_count
  FROM public.hazard_reports hr
  WHERE hr.reporter_id = v_user_id
    AND hr.submission_state = 'submitted'
    AND hr.submitted_at >= (v_now - interval '24 hours');

  IF v_day_count >= v_policy.max_reports_per_day THEN
    RAISE EXCEPTION 'Daily reporting limit reached (% reports per 24 hours). Please try again later.', v_policy.max_reports_per_day
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  v_expires_at := v_now + make_interval(mins => v_policy.draft_ttl_minutes);

  INSERT INTO public.hazard_reports (
    reporter_id,
    hazard_id,
    pilot_area_id,
    category_id,
    description,
    landmark_note,
    reported_latitude,
    reported_longitude,
    reported_location,
    location_source,
    gps_accuracy_meters,
    client_captured_at,
    server_received_at,
    submission_state,
    moderation_state,
    client_idempotency_key,
    evidence_processing_status,
    expires_at
  )
  VALUES (
    v_user_id,
    NULL,
    v_pilot.id,
    p_category_id,
    v_description,
    v_landmark,
    p_latitude,
    p_longitude,
    v_point,
    p_location_source,
    p_gps_accuracy_meters,
    p_client_captured_at,
    v_now,
    'draft_pending_evidence',
    'pending_review',
    p_idempotency_key,
    'pending',
    v_expires_at
  )
  RETURNING id INTO v_report_id;

  RETURN QUERY
  SELECT
    v_report_id,
    'draft_pending_evidence'::text,
    'pending_review'::public.moderation_publication_status,
    'private-evidence-originals'::text,
    (v_user_id::text || '/' || v_report_id::text || '/' || gen_random_uuid()::text || '.' || v_ext),
    v_expires_at,
    false;
END;
$$;

REVOKE ALL ON FUNCTION public.create_hazard_report_draft(uuid, uuid, double precision, double precision, text, double precision, text, text, timestamptz, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_hazard_report_draft(uuid, uuid, double precision, double precision, text, double precision, text, text, timestamptz, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.finalize_hazard_report(
  p_report_id uuid,
  p_storage_object_path text,
  p_mime_type text,
  p_width_px integer,
  p_height_px integer,
  p_sha256_checksum text,
  p_capture_source text DEFAULT 'gallery_file'
)
RETURNS TABLE (
  report_id uuid,
  submission_state text,
  moderation_state public.moderation_publication_status,
  submitted_at timestamptz,
  image_id uuid,
  file_size_bytes bigint,
  already_submitted boolean
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, storage, app_internal
AS $$
DECLARE
  v_user_id uuid;
  v_now timestamptz := timezone('utc', now());
  v_policy app_internal.reporting_policy%ROWTYPE;
  v_eligibility record;
  v_report public.hazard_reports%ROWTYPE;
  v_existing_image public.report_images%ROWTYPE;
  v_storage_obj record;
  v_actual_bytes bigint;
  v_actual_mime text;
  v_checksum text;
  v_mime text;
  v_hour_count integer;
  v_day_count integer;
  v_image_id uuid;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication is required to finalize a hazard report.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_report_id IS NULL OR p_storage_object_path IS NULL THEN
    RAISE EXCEPTION 'Report ID and storage object path are required.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('roadsense_report:' || v_user_id::text));

  SELECT * INTO v_policy
  FROM app_internal.reporting_policy
  WHERE id = true;

  SELECT es.is_eligible, es.eligibility_reason
  INTO v_eligibility
  FROM app_internal.get_reporting_eligibility_state(v_user_id) es;

  IF NOT v_eligibility.is_eligible THEN
    RAISE EXCEPTION 'Hazard reporting is currently restricted to approved pilot test accounts while pilot verification checks are underway.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT * INTO v_report
  FROM public.hazard_reports hr
  WHERE hr.id = p_report_id
    AND hr.reporter_id = v_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Hazard report draft was not found or access is denied.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- Idempotent finalization if the report was already submitted with the same image.
  IF v_report.submission_state = 'submitted' THEN
    SELECT * INTO v_existing_image
    FROM public.report_images ri
    WHERE ri.report_id = v_report.id
      AND ri.evidence_role = 'hazard_report';

    IF FOUND AND v_existing_image.storage_object_path = p_storage_object_path THEN
      RETURN QUERY
      SELECT
        v_report.id,
        v_report.submission_state,
        v_report.moderation_state,
        coalesce(v_report.submitted_at, v_report.server_received_at),
        v_existing_image.id,
        v_existing_image.file_size_bytes,
        true;
      RETURN;
    END IF;

    RAISE EXCEPTION 'This hazard report has already been finalized.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF v_report.submission_state <> 'draft_pending_evidence' THEN
    RAISE EXCEPTION 'Draft report is closed or withdrawn and cannot be finalized.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF v_report.expires_at IS NOT NULL AND v_report.expires_at <= v_now THEN
    UPDATE public.hazard_reports
    SET
      submission_state = 'withdrawn',
      updated_at = v_now
    WHERE id = v_report.id;

    RAISE EXCEPTION 'This reporting draft has expired before finalization. Please submit again.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT count(*)::integer INTO v_hour_count
  FROM public.hazard_reports hr
  WHERE hr.reporter_id = v_user_id
    AND hr.submission_state = 'submitted'
    AND hr.submitted_at >= (v_now - interval '1 hour');

  IF v_hour_count >= v_policy.max_reports_per_hour THEN
    RAISE EXCEPTION 'Hourly reporting limit reached (% reports per hour).', v_policy.max_reports_per_hour
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT count(*)::integer INTO v_day_count
  FROM public.hazard_reports hr
  WHERE hr.reporter_id = v_user_id
    AND hr.submission_state = 'submitted'
    AND hr.submitted_at >= (v_now - interval '24 hours');

  IF v_day_count >= v_policy.max_reports_per_day THEN
    RAISE EXCEPTION 'Daily reporting limit reached (% reports per 24 hours).', v_policy.max_reports_per_day
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.report_images ri
    WHERE ri.report_id = v_report.id
      AND ri.evidence_role = 'hazard_report'
  ) THEN
    RAISE EXCEPTION 'Only one hazard photograph is permitted per report in Phase 6.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF position('..' in p_storage_object_path) > 0
     OR array_length(storage.foldername(p_storage_object_path), 1) <> 2
     OR (storage.foldername(p_storage_object_path))[1] <> v_user_id::text
     OR (storage.foldername(p_storage_object_path))[2] <> v_report.id::text THEN
    RAISE EXCEPTION 'Uploaded photograph object path does not belong to this report draft.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_mime := lower(btrim(coalesce(p_mime_type, '')));
  IF v_mime NOT IN ('image/jpeg', 'image/png', 'image/webp') THEN
    RAISE EXCEPTION 'Unsupported image MIME type.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_width_px IS NULL OR p_width_px < 1 OR p_width_px > 16384
     OR p_height_px IS NULL OR p_height_px < 1 OR p_height_px > 16384 THEN
    RAISE EXCEPTION 'Image dimensions must be between 1 and 16384 pixels.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_checksum := lower(btrim(coalesce(p_sha256_checksum, '')));
  IF v_checksum !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Invalid SHA-256 checksum format.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_capture_source IS NULL OR p_capture_source NOT IN ('camera_capture', 'gallery_file') THEN
    RAISE EXCEPTION 'Invalid image capture_source value.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT o.id, o.owner, o.owner_id, o.metadata
  INTO v_storage_obj
  FROM storage.objects o
  WHERE o.bucket_id = 'private-evidence-originals'
    AND o.name = p_storage_object_path
    AND coalesce(o.is_delete_marker, false) = false;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Uploaded photograph was not found in private storage.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF (v_storage_obj.owner IS DISTINCT FROM v_user_id)
     AND (v_storage_obj.owner_id IS DISTINCT FROM v_user_id::text) THEN
    RAISE EXCEPTION 'Uploaded photograph ownership could not be verified.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  BEGIN
    v_actual_bytes := (v_storage_obj.metadata->>'size')::bigint;
  EXCEPTION
    WHEN invalid_text_representation THEN
      v_actual_bytes := NULL;
  END;

  IF v_actual_bytes IS NULL OR v_actual_bytes < 1 OR v_actual_bytes > v_policy.max_image_bytes THEN
    RAISE EXCEPTION 'Uploaded photograph size (% bytes) violates the 1 MiB limit.', coalesce(v_actual_bytes, 0)
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_actual_mime := lower(btrim(coalesce(v_storage_obj.metadata->>'mimetype', '')));
  IF v_actual_mime = 'image/jpg' THEN
    v_actual_mime := 'image/jpeg';
  END IF;
  IF v_actual_mime NOT IN ('image/jpeg', 'image/png', 'image/webp') OR v_actual_mime <> v_mime THEN
    RAISE EXCEPTION 'Uploaded photograph MIME type in storage does not match an allowed image format.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  INSERT INTO public.report_images (
    report_id,
    uploader_id,
    evidence_role,
    storage_bucket,
    storage_object_path,
    mime_type,
    file_size_bytes,
    width_px,
    height_px,
    sha256_checksum,
    privacy_status,
    validation_status,
    exif_stripped,
    capture_source
  )
  VALUES (
    v_report.id,
    v_user_id,
    'hazard_report',
    'private-evidence-originals',
    p_storage_object_path,
    v_mime,
    v_actual_bytes,
    p_width_px,
    p_height_px,
    v_checksum,
    'unprocessed',
    'pending',
    false,
    p_capture_source
  )
  RETURNING id INTO v_image_id;

  UPDATE public.hazard_reports
  SET
    submission_state = 'submitted',
    moderation_state = 'pending_review',
    evidence_processing_status = 'pending',
    expires_at = NULL,
    submitted_at = v_now,
    updated_at = v_now
  WHERE id = v_report.id;

  RETURN QUERY
  SELECT
    v_report.id,
    'submitted'::text,
    'pending_review'::public.moderation_publication_status,
    v_now,
    v_image_id,
    v_actual_bytes,
    false;
END;
$$;

REVOKE ALL ON FUNCTION public.finalize_hazard_report(uuid, text, text, integer, integer, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.finalize_hazard_report(uuid, text, text, integer, integer, text, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.discard_draft_hazard_report(p_report_id uuid)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_user_id uuid;
  v_now timestamptz := timezone('utc', now());
  v_updated integer;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication is required.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('roadsense_report:' || v_user_id::text));

  UPDATE public.hazard_reports
  SET
    submission_state = 'withdrawn',
    expires_at = v_now,
    updated_at = v_now
  WHERE id = p_report_id
    AND reporter_id = v_user_id
    AND submission_state = 'draft_pending_evidence';

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated > 0;
END;
$$;

REVOKE ALL ON FUNCTION public.discard_draft_hazard_report(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.discard_draft_hazard_report(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_my_hazard_reports(
  p_limit integer DEFAULT 20,
  p_offset integer DEFAULT 0
)
RETURNS TABLE (
  report_id uuid,
  category_id uuid,
  category_code text,
  category_translation_key text,
  category_name_en text,
  category_name_te text,
  pilot_area_id uuid,
  pilot_area_code text,
  reported_latitude double precision,
  reported_longitude double precision,
  location_source text,
  gps_accuracy_meters double precision,
  description text,
  landmark_note text,
  submission_state text,
  moderation_state public.moderation_publication_status,
  evidence_processing_status public.evidence_processing_status,
  hazard_id uuid,
  submitted_at timestamptz,
  created_at timestamptz,
  image_id uuid,
  storage_bucket text,
  storage_object_path text,
  mime_type text,
  file_size_bytes bigint,
  width_px integer,
  height_px integer,
  privacy_status public.image_privacy_status,
  validation_status public.image_validation_status,
  exif_stripped boolean,
  capture_source text,
  total_count bigint
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_user_id uuid;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication is required to list your hazard reports.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 50 THEN
    RAISE EXCEPTION 'p_limit must be between 1 and 50.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_offset IS NULL OR p_offset < 0 OR p_offset > 10000 THEN
    RAISE EXCEPTION 'p_offset must be between 0 and 10000.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  RETURN QUERY
  SELECT
    hr.id AS report_id,
    hr.category_id,
    hc.code AS category_code,
    hc.translation_key AS category_translation_key,
    hc.name_en AS category_name_en,
    hc.name_te AS category_name_te,
    hr.pilot_area_id,
    pa.code AS pilot_area_code,
    hr.reported_latitude,
    hr.reported_longitude,
    hr.location_source,
    hr.gps_accuracy_meters,
    hr.description,
    hr.landmark_note,
    hr.submission_state,
    hr.moderation_state,
    hr.evidence_processing_status,
    hr.hazard_id,
    hr.submitted_at,
    hr.created_at,
    ri.id AS image_id,
    ri.storage_bucket,
    ri.storage_object_path,
    ri.mime_type,
    ri.file_size_bytes,
    ri.width_px,
    ri.height_px,
    ri.privacy_status,
    ri.validation_status,
    ri.exif_stripped,
    ri.capture_source,
    count(*) OVER () AS total_count
  FROM public.hazard_reports hr
  JOIN public.hazard_categories hc ON hc.id = hr.category_id
  LEFT JOIN public.pilot_areas pa ON pa.id = hr.pilot_area_id
  LEFT JOIN public.report_images ri
    ON ri.report_id = hr.id
   AND ri.evidence_role = 'hazard_report'
  WHERE hr.reporter_id = v_user_id
    AND hr.submission_state <> 'draft_pending_evidence'
    AND hr.submitted_at IS NOT NULL
  ORDER BY hr.submitted_at DESC, hr.id DESC
  LIMIT p_limit
  OFFSET p_offset;
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_hazard_reports(integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_hazard_reports(integer, integer) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_my_hazard_report_detail(p_report_id uuid)
RETURNS TABLE (
  report_id uuid,
  category_id uuid,
  category_code text,
  category_translation_key text,
  category_name_en text,
  category_name_te text,
  pilot_area_id uuid,
  pilot_area_code text,
  reported_latitude double precision,
  reported_longitude double precision,
  location_source text,
  gps_accuracy_meters double precision,
  description text,
  landmark_note text,
  submission_state text,
  moderation_state public.moderation_publication_status,
  evidence_processing_status public.evidence_processing_status,
  hazard_id uuid,
  submitted_at timestamptz,
  created_at timestamptz,
  image_id uuid,
  storage_bucket text,
  storage_object_path text,
  mime_type text,
  file_size_bytes bigint,
  width_px integer,
  height_px integer,
  privacy_status public.image_privacy_status,
  validation_status public.image_validation_status,
  exif_stripped boolean,
  capture_source text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_user_id uuid;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication is required to inspect a hazard report.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_report_id IS NULL THEN
    RAISE EXCEPTION 'Report identifier is required.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  RETURN QUERY
  SELECT
    hr.id AS report_id,
    hr.category_id,
    hc.code AS category_code,
    hc.translation_key AS category_translation_key,
    hc.name_en AS category_name_en,
    hc.name_te AS category_name_te,
    hr.pilot_area_id,
    pa.code AS pilot_area_code,
    hr.reported_latitude,
    hr.reported_longitude,
    hr.location_source,
    hr.gps_accuracy_meters,
    hr.description,
    hr.landmark_note,
    hr.submission_state,
    hr.moderation_state,
    hr.evidence_processing_status,
    hr.hazard_id,
    hr.submitted_at,
    hr.created_at,
    ri.id AS image_id,
    ri.storage_bucket,
    ri.storage_object_path,
    ri.mime_type,
    ri.file_size_bytes,
    ri.width_px,
    ri.height_px,
    ri.privacy_status,
    ri.validation_status,
    ri.exif_stripped,
    ri.capture_source
  FROM public.hazard_reports hr
  JOIN public.hazard_categories hc ON hc.id = hr.category_id
  LEFT JOIN public.pilot_areas pa ON pa.id = hr.pilot_area_id
  LEFT JOIN public.report_images ri
    ON ri.report_id = hr.id
   AND ri.evidence_role = 'hazard_report'
  WHERE hr.id = p_report_id
    AND hr.reporter_id = v_user_id
    AND hr.submission_state <> 'draft_pending_evidence'
    AND hr.submitted_at IS NOT NULL
  LIMIT 1;
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_hazard_report_detail(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_hazard_report_detail(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION app_internal.cleanup_expired_report_drafts(p_limit integer DEFAULT 100)
RETURNS TABLE (
  report_id uuid,
  storage_bucket text,
  storage_object_path text
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, storage
AS $$
DECLARE
  v_now timestamptz := timezone('utc', now());
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 1000 THEN
    RAISE EXCEPTION 'p_limit must be between 1 and 1000.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  RETURN QUERY
  WITH expired AS (
    UPDATE public.hazard_reports hr
    SET
      submission_state = 'withdrawn',
      updated_at = v_now
    WHERE hr.id IN (
      SELECT candidate.id
      FROM public.hazard_reports candidate
      WHERE candidate.submission_state = 'draft_pending_evidence'
        AND candidate.expires_at IS NOT NULL
        AND candidate.expires_at <= v_now
      ORDER BY candidate.expires_at ASC
      LIMIT p_limit
    )
    RETURNING hr.id, hr.reporter_id
  )
  SELECT
    e.id AS report_id,
    o.bucket_id AS storage_bucket,
    o.name AS storage_object_path
  FROM expired e
  LEFT JOIN storage.objects o
    ON o.bucket_id = 'private-evidence-originals'
   AND o.name LIKE (e.reporter_id::text || '/' || e.id::text || '/%')
   AND coalesce(o.is_delete_marker, false) = false;
END;
$$;

REVOKE ALL ON FUNCTION app_internal.cleanup_expired_report_drafts(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_internal.cleanup_expired_report_drafts(integer) TO service_role;
