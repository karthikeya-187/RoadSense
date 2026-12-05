-- Migration 12 (Phase 7): Intelligent Geospatial Duplicate Detection, Perceptual
-- Fingerprinting (`dhash_v1`), Private Matching Audit History, Spatial Concurrency
-- Locks, Private Canonical Candidate Creation, and Reversible Merge / Split Ops.
--
-- Security and privacy invariants:
--   - All matching config, evaluation history, scores, image reuse flags, and
--     link audit trails live strictly inside app_internal (zero anon/citizen reads).
--   - Client-supplied SHA-256 and perceptual hashes remain marked
--     fingerprint_trust_state = 'client_unverified' unless verified server-side
--     by an authorized process against stored object bytes.
--   - Untrusted fingerprints never trigger automatic report linking onto existing
--     canonical hazards; ambiguous or unverified overlaps are retained for review.
--   - Private canonical hazard candidates enter public.hazards with
--     moderation_status = 'pending_review' and lifecycle_status = 'reported'
--     (hidden from public.published_hazards and /map).

-- ---------------------------------------------------------------------------
-- 1. Additive Phase 7 columns and indexed fingerprint lookups
-- ---------------------------------------------------------------------------
ALTER TABLE public.hazard_reports
  ADD COLUMN IF NOT EXISTS matching_status text NOT NULL DEFAULT 'pending_evaluation'
    CHECK (
      matching_status IN (
        'pending_evaluation',
        'candidate_created',
        'linked_existing',
        'pending_matching_review',
        'possible_recurrence',
        'matching_failed'
      )
    ),
  ADD COLUMN IF NOT EXISTS matching_evaluated_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS matching_algorithm_version text NULL
    CHECK (
      matching_algorithm_version IS NULL
      OR char_length(btrim(matching_algorithm_version)) BETWEEN 2 AND 64
    );

CREATE INDEX IF NOT EXISTS idx_hazard_reports_matching_status
  ON public.hazard_reports (matching_status, submitted_at DESC)
  WHERE submission_state = 'submitted';

ALTER TABLE public.report_images
  ADD COLUMN IF NOT EXISTS perceptual_hash_algorithm text NULL
    CHECK (perceptual_hash_algorithm IS NULL OR perceptual_hash_algorithm IN ('dhash_v1')),
  ADD COLUMN IF NOT EXISTS fingerprint_trust_state text NOT NULL DEFAULT 'client_unverified'
    CHECK (
      fingerprint_trust_state IN ('client_unverified', 'server_verified', 'mismatch_flagged')
    ),
  ADD COLUMN IF NOT EXISTS server_sha256_checksum text NULL
    CHECK (server_sha256_checksum IS NULL OR server_sha256_checksum ~ '^[0-9a-f]{64}$'),
  ADD COLUMN IF NOT EXISTS server_perceptual_hash text NULL
    CHECK (server_perceptual_hash IS NULL OR server_perceptual_hash ~ '^[0-9a-f]{16,64}$'),
  ADD COLUMN IF NOT EXISTS fingerprint_verified_at timestamptz NULL;

-- Pigeonhole 16-bit band indexes over the effective 64-bit perceptual hash allow
-- indexed lookup of near-identical images (<= 3 bits Hamming distance) without
-- scanning every historical row on each submission.
CREATE INDEX IF NOT EXISTS idx_report_images_dhash_band1
  ON public.report_images (substr(coalesce(server_perceptual_hash, perceptual_hash), 1, 4))
  WHERE coalesce(server_perceptual_hash, perceptual_hash) ~ '^[0-9a-f]{16}$';

CREATE INDEX IF NOT EXISTS idx_report_images_dhash_band2
  ON public.report_images (substr(coalesce(server_perceptual_hash, perceptual_hash), 5, 4))
  WHERE coalesce(server_perceptual_hash, perceptual_hash) ~ '^[0-9a-f]{16}$';

CREATE INDEX IF NOT EXISTS idx_report_images_dhash_band3
  ON public.report_images (substr(coalesce(server_perceptual_hash, perceptual_hash), 9, 4))
  WHERE coalesce(server_perceptual_hash, perceptual_hash) ~ '^[0-9a-f]{16}$';

CREATE INDEX IF NOT EXISTS idx_report_images_dhash_band4
  ON public.report_images (substr(coalesce(server_perceptual_hash, perceptual_hash), 13, 4))
  WHERE coalesce(server_perceptual_hash, perceptual_hash) ~ '^[0-9a-f]{16}$';

CREATE INDEX IF NOT EXISTS idx_report_images_server_sha256
  ON public.report_images (server_sha256_checksum)
  WHERE server_sha256_checksum IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 2. Centralized duplicate detection configuration, private evaluations, and link ledger
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app_internal.duplicate_detection_config (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  algorithm_version text NOT NULL DEFAULT 'geo_dhash_heuristic_v1',
  threshold_config_version text NOT NULL DEFAULT 'v1.0.0',
  base_search_radius_meters double precision NOT NULL DEFAULT 50.0
    CHECK (base_search_radius_meters BETWEEN 5.0 AND 200.0),
  max_search_radius_meters double precision NOT NULL DEFAULT 100.0
    CHECK (max_search_radius_meters BETWEEN 20.0 AND 500.0),
  default_manual_pin_uncertainty_meters double precision NOT NULL DEFAULT 30.0
    CHECK (default_manual_pin_uncertainty_meters BETWEEN 5.0 AND 200.0),
  default_missing_gps_uncertainty_meters double precision NOT NULL DEFAULT 75.0
    CHECK (default_missing_gps_uncertainty_meters BETWEEN 10.0 AND 500.0),
  min_adjusted_gps_uncertainty_meters double precision NOT NULL DEFAULT 15.0
    CHECK (min_adjusted_gps_uncertainty_meters BETWEEN 1.0 AND 100.0),
  max_auto_link_uncertainty_meters double precision NOT NULL DEFAULT 45.0
    CHECK (max_auto_link_uncertainty_meters BETWEEN 5.0 AND 200.0),
  max_auto_link_distance_meters double precision NOT NULL DEFAULT 25.0
    CHECK (max_auto_link_distance_meters BETWEEN 2.0 AND 100.0),
  ambiguity_zone_distance_meters double precision NOT NULL DEFAULT 35.0
    CHECK (ambiguity_zone_distance_meters BETWEEN 5.0 AND 150.0),
  recurrence_radius_meters double precision NOT NULL DEFAULT 25.0
    CHECK (recurrence_radius_meters BETWEEN 2.0 AND 100.0),
  distant_reuse_min_meters double precision NOT NULL DEFAULT 100.0
    CHECK (distant_reuse_min_meters BETWEEN 50.0 AND 5000.0),
  max_candidate_age_days integer NOT NULL DEFAULT 180
    CHECK (max_candidate_age_days BETWEEN 7 AND 1095),
  max_dhash_near_match_bits integer NOT NULL DEFAULT 10
    CHECK (max_dhash_near_match_bits BETWEEN 0 AND 24),
  max_dhash_reuse_bits integer NOT NULL DEFAULT 6
    CHECK (max_dhash_reuse_bits BETWEEN 0 AND 16),
  strong_match_min_score numeric(5, 2) NOT NULL DEFAULT 75.00
    CHECK (strong_match_min_score BETWEEN 40.00 AND 100.00),
  ambiguous_min_score numeric(5, 2) NOT NULL DEFAULT 35.00
    CHECK (ambiguous_min_score BETWEEN 10.00 AND 95.00),
  min_leader_margin numeric(5, 2) NOT NULL DEFAULT 15.00
    CHECK (min_leader_margin BETWEEN 1.00 AND 50.00),
  max_candidates_evaluated integer NOT NULL DEFAULT 25
    CHECK (max_candidates_evaluated BETWEEN 5 AND 100),
  weights jsonb NOT NULL DEFAULT '{"distance_max": 40, "gps_confidence_max": 15, "visual_max": 30, "freshness_max": 15}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

INSERT INTO app_internal.duplicate_detection_config (id)
VALUES (true)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS app_internal.duplicate_match_evaluations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  evaluation_run_id uuid NOT NULL,
  report_id uuid NOT NULL REFERENCES public.hazard_reports(id) ON DELETE RESTRICT,
  candidate_hazard_id uuid NULL REFERENCES public.hazards(id) ON DELETE RESTRICT,
  resolved_canonical_hazard_id uuid NULL REFERENCES public.hazards(id) ON DELETE RESTRICT,
  geographic_distance_meters double precision NULL,
  effective_uncertainty_meters double precision NOT NULL,
  category_compatible boolean NOT NULL DEFAULT true,
  image_comparison_result text NOT NULL CHECK (
    image_comparison_result IN (
      'not_compared',
      'exact_sha256_match',
      'perceptual_near_match',
      'perceptual_different',
      'client_unverified_only'
    )
  ),
  dhash_hamming_distance integer NULL CHECK (
    dhash_hamming_distance IS NULL OR dhash_hamming_distance BETWEEN 0 AND 64
  ),
  evidence_trust_state text NOT NULL CHECK (
    evidence_trust_state IN ('client_unverified', 'server_verified', 'mismatch_flagged')
  ),
  evidence_reuse_detected boolean NOT NULL DEFAULT false,
  location_inconsistency_detected boolean NOT NULL DEFAULT false,
  heuristic_score numeric(5, 2) NULL CHECK (
    heuristic_score IS NULL OR (heuristic_score >= 0.00 AND heuristic_score <= 100.00)
  ),
  score_components jsonb NOT NULL DEFAULT '{}'::jsonb,
  algorithm_version text NOT NULL,
  threshold_config_version text NOT NULL,
  decision text NOT NULL CHECK (
    decision IN (
      'strong_match',
      'ambiguous_candidate',
      'no_suitable_candidate',
      'possible_evidence_reuse',
      'possible_recurrence',
      'matching_failed'
    )
  ),
  decision_reason text NOT NULL CHECK (char_length(btrim(decision_reason)) BETWEEN 3 AND 500),
  is_active boolean NOT NULL DEFAULT true,
  evaluated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_dme_report_active
  ON app_internal.duplicate_match_evaluations (report_id, is_active, heuristic_score DESC NULLS LAST);

CREATE INDEX IF NOT EXISTS idx_dme_candidate
  ON app_internal.duplicate_match_evaluations (candidate_hazard_id)
  WHERE candidate_hazard_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS app_internal.hazard_report_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id uuid NOT NULL REFERENCES public.hazard_reports(id) ON DELETE RESTRICT,
  previous_hazard_id uuid NULL REFERENCES public.hazards(id) ON DELETE SET NULL,
  new_hazard_id uuid NULL REFERENCES public.hazards(id) ON DELETE SET NULL,
  action_type text NOT NULL CHECK (
    action_type IN (
      'initial_candidate',
      'auto_linked',
      'manual_reassigned',
      'merged',
      'split_restored',
      'unlinked'
    )
  ),
  reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 3 AND 500),
  actor_role text NOT NULL CHECK (actor_role IN ('system', 'moderator', 'administrator')),
  actor_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  algorithm_version text NULL,
  evaluation_run_id uuid NULL,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_hazard_report_links_report_created
  ON app_internal.hazard_report_links (report_id, created_at DESC);

ALTER TABLE app_internal.duplicate_detection_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_internal.duplicate_match_evaluations ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_internal.hazard_report_links ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE app_internal.duplicate_detection_config FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE app_internal.duplicate_match_evaluations FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE app_internal.hazard_report_links FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE app_internal.duplicate_detection_config TO service_role;
GRANT SELECT ON TABLE app_internal.duplicate_match_evaluations TO service_role;
GRANT SELECT ON TABLE app_internal.hazard_report_links TO service_role;

-- ---------------------------------------------------------------------------
-- 3. Deterministic bitwise Hamming distance, uncertainty, canonical & spatial lock helpers
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_internal.hex64_hamming_distance(
  p_hex_a text,
  p_hex_b text
)
RETURNS integer
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog
AS $$
  SELECT CASE
    WHEN p_hex_a ~ '^[0-9a-fA-F]{16}$' AND p_hex_b ~ '^[0-9a-fA-F]{16}$' THEN
      pg_catalog.bit_count(
        (('x' || pg_catalog.lower(p_hex_a))::bit(64)) # (('x' || pg_catalog.lower(p_hex_b))::bit(64))
      )::integer
    ELSE NULL
  END;
$$;

CREATE OR REPLACE FUNCTION app_internal.compute_effective_uncertainty_meters(
  p_location_source text,
  p_gps_accuracy_meters double precision,
  p_manual_default double precision,
  p_missing_gps_default double precision,
  p_min_adjusted double precision
)
RETURNS double precision
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog
AS $$
  SELECT CASE p_location_source
    WHEN 'browser_gps' THEN coalesce(p_gps_accuracy_meters, p_missing_gps_default)
    WHEN 'gps_adjusted' THEN greatest(coalesce(p_gps_accuracy_meters, p_manual_default), p_min_adjusted)
    ELSE p_manual_default
  END;
$$;

CREATE OR REPLACE FUNCTION app_internal.resolve_canonical_hazard_id(p_hazard_id uuid)
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_curr uuid := p_hazard_id;
  v_parent uuid;
  v_depth integer := 0;
BEGIN
  WHILE v_curr IS NOT NULL AND v_depth < 6 LOOP
    SELECT h.canonical_hazard_id
    INTO v_parent
    FROM public.hazards h
    WHERE h.id = v_curr;

    IF v_parent IS NULL OR v_parent = v_curr THEN
      RETURN v_curr;
    END IF;

    v_curr := v_parent;
    v_depth := v_depth + 1;
  END LOOP;
  RETURN v_curr;
END;
$$;

CREATE OR REPLACE FUNCTION app_internal.acquire_spatial_matching_locks(
  p_category_id uuid,
  p_latitude double precision,
  p_longitude double precision
)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SET search_path = pg_catalog
AS $$
DECLARE
  v_base_lat bigint := floor(p_latitude * 1000.0)::bigint;
  v_base_lng bigint := floor(p_longitude * 1000.0)::bigint;
  v_lock_key bigint;
BEGIN
  -- Acquire advisory locks across the 3x3 ~111 m cell neighborhood in strictly
  -- ascending lock-key order so concurrent boundary submissions cannot deadlock.
  FOR v_lock_key IN
    SELECT DISTINCT
      pg_catalog.hashtextextended(
        'roadsense_match:' || p_category_id::text || ':' || (v_base_lat + dy)::text || ':' || (v_base_lng + dx)::text,
        0
      ) AS k
    FROM pg_catalog.generate_series(-1, 1) AS dy
    CROSS JOIN pg_catalog.generate_series(-1, 1) AS dx
    ORDER BY k ASC
  LOOP
    PERFORM pg_catalog.pg_advisory_xact_lock(v_lock_key);
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION app_internal.hex64_hamming_distance(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_internal.compute_effective_uncertainty_meters(text, double precision, double precision, double precision, double precision) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_internal.resolve_canonical_hazard_id(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_internal.acquire_spatial_matching_locks(uuid, double precision, double precision) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. Core duplicate detection evaluation engine (app_internal)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_internal.evaluate_report_duplicate_matching(
  p_report_id uuid
)
RETURNS TABLE (
  report_id uuid,
  matching_status text,
  decision text,
  assigned_hazard_id uuid,
  evaluation_run_id uuid
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions, app_internal
AS $$
DECLARE
  v_now timestamptz := timezone('utc', now());
  v_run_id uuid := gen_random_uuid();
  v_cfg app_internal.duplicate_detection_config%ROWTYPE;
  v_report public.hazard_reports%ROWTYPE;
  v_img public.report_images%ROWTYPE;
  v_has_img boolean := false;
  v_uncertainty_m double precision;
  v_search_radius_m double precision;
  v_active_sha text;
  v_active_dhash text;
  v_trust_state text := 'client_unverified';
  v_distant_reuse boolean := false;
  v_local_reuse boolean := false;
  v_reuse_distance_m double precision := NULL;
  v_reuse_dhash_dist integer := NULL;
  v_reuse_same_sha boolean := false;
  v_reuse_other_hazard uuid := NULL;
  v_recurrence_hazard uuid := NULL;
  v_recurrence_dist_m double precision := NULL;
  v_cand_count integer := 0;
  v_top1_hazard uuid := NULL;
  v_top1_score numeric(5, 2) := NULL;
  v_top1_dist double precision := NULL;
  v_top1_lifecycle public.hazard_lifecycle_status := NULL;
  v_top1_dhash_dist integer := NULL;
  v_top1_exact_sha boolean := false;
  v_top1_cand_trust text := 'client_unverified';
  v_top2_score numeric(5, 2) := NULL;
  v_decision text;
  v_reason text;
  v_assigned_hazard uuid := NULL;
  v_final_status text;
  v_new_hazard_id uuid;
  v_score_dist numeric(5, 2);
  v_score_gps numeric(5, 2);
  v_score_visual numeric(5, 2);
  v_score_fresh numeric(5, 2);
  v_total_score numeric(5, 2);
  v_dhash_dist integer;
  v_sha_match boolean;
  v_img_cmp text;
  v_age_days double precision;
  v_cand_sha text;
  v_cand_dhash text;
  v_cand_trust text;
  v_cand_row record;
BEGIN
  SELECT * INTO v_cfg
  FROM app_internal.duplicate_detection_config
  WHERE id = true;

  SELECT * INTO v_report
  FROM public.hazard_reports hr
  WHERE hr.id = p_report_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Hazard report % was not found for duplicate matching.', p_report_id
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF v_report.submission_state <> 'submitted' THEN
    RAISE EXCEPTION 'Only finalized submitted reports can be evaluated for duplicates.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- Idempotency: return existing assignment cleanly if already assigned to a canonical hazard.
  IF v_report.hazard_id IS NOT NULL
     AND v_report.matching_status IN ('candidate_created', 'linked_existing') THEN
    RETURN QUERY
    SELECT
      v_report.id,
      v_report.matching_status,
      CASE v_report.matching_status
        WHEN 'linked_existing' THEN 'strong_match'
        ELSE 'no_suitable_candidate'
      END::text,
      v_report.hazard_id,
      coalesce(
        (
          SELECT e.evaluation_run_id
          FROM app_internal.duplicate_match_evaluations e
          WHERE e.report_id = v_report.id AND e.is_active = true
          ORDER BY e.evaluated_at DESC
          LIMIT 1
        ),
        v_run_id
      );
    RETURN;
  END IF;

  SELECT * INTO v_img
  FROM public.report_images ri
  WHERE ri.report_id = v_report.id
    AND ri.evidence_role = 'hazard_report'
  LIMIT 1;
  v_has_img := FOUND;

  v_uncertainty_m := app_internal.compute_effective_uncertainty_meters(
    v_report.location_source,
    v_report.gps_accuracy_meters,
    v_cfg.default_manual_pin_uncertainty_meters,
    v_cfg.default_missing_gps_uncertainty_meters,
    v_cfg.min_adjusted_gps_uncertainty_meters
  );

  -- Acquire deterministic sorted 3x3 spatial advisory locks before reading candidates or creating canonical rows.
  PERFORM app_internal.acquire_spatial_matching_locks(
    v_report.category_id,
    v_report.reported_latitude,
    v_report.reported_longitude
  );

  UPDATE app_internal.duplicate_match_evaluations
  SET is_active = false
  WHERE app_internal.duplicate_match_evaluations.report_id = v_report.id
    AND is_active = true;

  -- Reject evaluation for invalidated / rejected reports or images.
  IF v_report.moderation_state = 'rejected'
     OR NOT v_has_img
     OR v_img.validation_status IN ('rejected_format', 'rejected_policy')
     OR v_img.privacy_status = 'rejected_privacy' THEN
    INSERT INTO app_internal.duplicate_match_evaluations (
      evaluation_run_id, report_id, effective_uncertainty_meters, category_compatible,
      image_comparison_result, evidence_trust_state, heuristic_score, score_components,
      algorithm_version, threshold_config_version, decision, decision_reason
    )
    VALUES (
      v_run_id, v_report.id, v_uncertainty_m, false,
      'not_compared', coalesce(v_img.fingerprint_trust_state, 'client_unverified'),
      0.00, '{}'::jsonb, v_cfg.algorithm_version, v_cfg.threshold_config_version,
      'matching_failed', 'Report or evidence image is missing or rejected and excluded from canonical matching.'
    );

    UPDATE public.hazard_reports
    SET
      matching_status = 'matching_failed',
      matching_evaluated_at = v_now,
      matching_algorithm_version = v_cfg.algorithm_version,
      updated_at = v_now
    WHERE id = v_report.id;

    RETURN QUERY SELECT v_report.id, 'matching_failed'::text, 'matching_failed'::text, NULL::uuid, v_run_id;
    RETURN;
  END IF;

  v_trust_state := v_img.fingerprint_trust_state;
  IF v_trust_state = 'server_verified' THEN
    v_active_sha := coalesce(v_img.server_sha256_checksum, v_img.sha256_checksum);
    v_active_dhash := coalesce(v_img.server_perceptual_hash, v_img.perceptual_hash);
  ELSE
    v_active_sha := v_img.sha256_checksum;
    v_active_dhash := v_img.perceptual_hash;
  END IF;

  -- Step 1: Bounded indexed check for exact SHA-256 or 4-band near-identical perceptual reuse (Cases D & E).
  FOR v_cand_row IN
    SELECT
      other_hr.id AS other_report_id,
      other_hr.reporter_id AS other_reporter_id,
      other_hr.hazard_id AS other_hazard_id,
      extensions.ST_Distance(v_report.reported_location, other_hr.reported_location) AS distance_meters,
      (coalesce(other_ri.server_sha256_checksum, other_ri.sha256_checksum) = v_active_sha) AS exact_sha_match,
      app_internal.hex64_hamming_distance(
        v_active_dhash,
        coalesce(other_ri.server_perceptual_hash, other_ri.perceptual_hash)
      ) AS dhash_dist
    FROM public.report_images other_ri
    JOIN public.hazard_reports other_hr ON other_hr.id = other_ri.report_id
    WHERE other_ri.report_id <> v_report.id
      AND other_ri.evidence_role = 'hazard_report'
      AND other_hr.submission_state = 'submitted'
      AND other_hr.moderation_state <> 'rejected'
      AND other_ri.validation_status NOT IN ('rejected_format', 'rejected_policy')
      AND other_ri.privacy_status <> 'rejected_privacy'
      AND (
        other_ri.sha256_checksum = v_active_sha
        OR other_ri.server_sha256_checksum = v_active_sha
        OR (
          v_active_dhash ~ '^[0-9a-f]{16}$'
          AND coalesce(other_ri.server_perceptual_hash, other_ri.perceptual_hash) ~ '^[0-9a-f]{16}$'
          AND (
            substr(coalesce(other_ri.server_perceptual_hash, other_ri.perceptual_hash), 1, 4) = substr(v_active_dhash, 1, 4)
            OR substr(coalesce(other_ri.server_perceptual_hash, other_ri.perceptual_hash), 5, 4) = substr(v_active_dhash, 5, 4)
            OR substr(coalesce(other_ri.server_perceptual_hash, other_ri.perceptual_hash), 9, 4) = substr(v_active_dhash, 9, 4)
            OR substr(coalesce(other_ri.server_perceptual_hash, other_ri.perceptual_hash), 13, 4) = substr(v_active_dhash, 13, 4)
          )
        )
      )
    LIMIT 10
  LOOP
    IF v_cand_row.exact_sha_match OR (v_cand_row.dhash_dist IS NOT NULL AND v_cand_row.dhash_dist <= v_cfg.max_dhash_reuse_bits) THEN
      IF v_cand_row.distance_meters > v_cfg.distant_reuse_min_meters THEN
        v_distant_reuse := true;
        v_reuse_distance_m := v_cand_row.distance_meters;
        v_reuse_dhash_dist := v_cand_row.dhash_dist;
        v_reuse_same_sha := v_cand_row.exact_sha_match;
        v_reuse_other_hazard := app_internal.resolve_canonical_hazard_id(v_cand_row.other_hazard_id);
        EXIT;
      ELSIF v_cand_row.exact_sha_match OR (v_cand_row.other_reporter_id = v_report.reporter_id) THEN
        -- Nearby reuse applies to exact binary duplicates (any user) or repeated
        -- near-identical uploads by the same contributor (Case E), without
        -- blocking genuine distinct photographs from two observers (Case A).
        v_local_reuse := true;
        v_reuse_distance_m := coalesce(v_reuse_distance_m, v_cand_row.distance_meters);
        v_reuse_dhash_dist := coalesce(v_reuse_dhash_dist, v_cand_row.dhash_dist);
        v_reuse_same_sha := v_reuse_same_sha OR v_cand_row.exact_sha_match;
        v_reuse_other_hazard := coalesce(
          v_reuse_other_hazard,
          app_internal.resolve_canonical_hazard_id(v_cand_row.other_hazard_id)
        );
      END IF;
    END IF;
  END LOOP;

  -- Case D: Distant identical or near-identical photograph -> flag location/evidence inconsistency without merging.
  IF v_distant_reuse THEN
    INSERT INTO app_internal.duplicate_match_evaluations (
      evaluation_run_id, report_id, candidate_hazard_id, resolved_canonical_hazard_id,
      geographic_distance_meters, effective_uncertainty_meters, category_compatible,
      image_comparison_result, dhash_hamming_distance, evidence_trust_state,
      evidence_reuse_detected, location_inconsistency_detected, heuristic_score,
      score_components, algorithm_version, threshold_config_version,
      decision, decision_reason
    )
    VALUES (
      v_run_id, v_report.id, v_reuse_other_hazard, v_reuse_other_hazard,
      v_reuse_distance_m, v_uncertainty_m, true,
      CASE WHEN v_reuse_same_sha THEN 'exact_sha256_match' ELSE 'perceptual_near_match' END,
      v_reuse_dhash_dist, v_trust_state, true, true, 0.00,
      jsonb_build_object('reuse_distance_m', round(v_reuse_distance_m::numeric, 2), 'exact_sha_match', v_reuse_same_sha),
      v_cfg.algorithm_version, v_cfg.threshold_config_version,
      'possible_evidence_reuse',
      'Identical or near-identical photograph matched a distant observation (> 100 m); retained for location consistency review.'
    );

    UPDATE public.hazard_reports
    SET
      matching_status = 'pending_matching_review',
      matching_evaluated_at = v_now,
      matching_algorithm_version = v_cfg.algorithm_version,
      updated_at = v_now
    WHERE id = v_report.id;

    RETURN QUERY SELECT v_report.id, 'pending_matching_review'::text, 'possible_evidence_reuse'::text, NULL::uuid, v_run_id;
    RETURN;
  END IF;

  -- Step 2: Check proximity to previously repaired same-category hazards (Case I recurrence assessment).
  SELECT
    app_internal.resolve_canonical_hazard_id(h.id) AS resolved_id,
    extensions.ST_Distance(h.location, v_report.reported_location) AS dist_m
  INTO v_recurrence_hazard, v_recurrence_dist_m
  FROM public.hazards h
  WHERE h.category_id = v_report.category_id
    AND h.moderation_status <> 'rejected'
    AND h.lifecycle_status IN ('repair_verified', 'repair_reported', 'awaiting_verification')
    AND (h.pilot_area_id IS NULL OR v_report.pilot_area_id IS NULL OR h.pilot_area_id = v_report.pilot_area_id)
    AND extensions.ST_DWithin(h.location, v_report.reported_location, v_cfg.recurrence_radius_meters)
  ORDER BY extensions.ST_Distance(h.location, v_report.reported_location) ASC
  LIMIT 1;

  IF v_recurrence_hazard IS NOT NULL THEN
    INSERT INTO app_internal.duplicate_match_evaluations (
      evaluation_run_id, report_id, candidate_hazard_id, resolved_canonical_hazard_id,
      geographic_distance_meters, effective_uncertainty_meters, category_compatible,
      image_comparison_result, dhash_hamming_distance, evidence_trust_state,
      evidence_reuse_detected, location_inconsistency_detected, heuristic_score,
      score_components, algorithm_version, threshold_config_version,
      decision, decision_reason
    )
    VALUES (
      v_run_id, v_report.id, v_recurrence_hazard, v_recurrence_hazard,
      v_recurrence_dist_m, v_uncertainty_m, true,
      CASE WHEN v_trust_state = 'server_verified' THEN 'not_compared' ELSE 'client_unverified_only' END,
      NULL, v_trust_state, v_local_reuse, false, 0.00,
      jsonb_build_object('recurrence_distance_m', round(v_recurrence_dist_m::numeric, 2)),
      v_cfg.algorithm_version, v_cfg.threshold_config_version,
      'possible_recurrence',
      'Observation sits near a previously repaired hazard; flagged as possible recurrence without altering existing repair history.'
    );

    UPDATE public.hazard_reports
    SET
      matching_status = 'possible_recurrence',
      matching_evaluated_at = v_now,
      matching_algorithm_version = v_cfg.algorithm_version,
      updated_at = v_now
    WHERE id = v_report.id;

    RETURN QUERY SELECT v_report.id, 'possible_recurrence'::text, 'possible_recurrence'::text, NULL::uuid, v_run_id;
    RETURN;
  END IF;

  -- Step 3: PostGIS GiST-indexed bounded retrieval of active compatible canonical candidates.
  v_search_radius_m := least(
    v_cfg.max_search_radius_meters,
    greatest(v_cfg.base_search_radius_meters, v_cfg.base_search_radius_meters + v_uncertainty_m * 0.5)
  );

  v_score_gps := CASE
    WHEN v_uncertainty_m <= 10.0 THEN 15.00
    WHEN v_uncertainty_m <= 25.0 THEN 10.00
    WHEN v_uncertainty_m <= v_cfg.max_auto_link_uncertainty_meters THEN 5.00
    ELSE 0.00
  END;

  FOR v_cand_row IN
    WITH raw_nearby AS (
      SELECT
        h_raw.id,
        app_internal.resolve_canonical_hazard_id(h_raw.id) AS resolved_id
      FROM public.hazards h_raw
      WHERE h_raw.category_id = v_report.category_id
        AND h_raw.moderation_status <> 'rejected'
        AND h_raw.lifecycle_status IN ('reported', 'verified_active', 'reopened', 'stale')
        AND (h_raw.pilot_area_id IS NULL OR v_report.pilot_area_id IS NULL OR h_raw.pilot_area_id = v_report.pilot_area_id)
        AND h_raw.last_observed_at >= (v_now - make_interval(days => v_cfg.max_candidate_age_days))
        AND extensions.ST_DWithin(h_raw.location, v_report.reported_location, v_search_radius_m)
      ORDER BY extensions.ST_Distance(h_raw.location, v_report.reported_location) ASC
      LIMIT v_cfg.max_candidates_evaluated
    )
    SELECT DISTINCT ON (rn.resolved_id)
      rn.resolved_id,
      h.lifecycle_status,
      h.last_observed_at,
      extensions.ST_Distance(h.location, v_report.reported_location) AS distance_m
    FROM raw_nearby rn
    JOIN public.hazards h ON h.id = rn.resolved_id
    WHERE h.moderation_status <> 'rejected'
      AND h.lifecycle_status IN ('reported', 'verified_active', 'reopened', 'stale')
    ORDER BY rn.resolved_id, extensions.ST_Distance(h.location, v_report.reported_location) ASC
  LOOP
    v_cand_count := v_cand_count + 1;

    v_cand_sha := NULL;
    v_cand_dhash := NULL;
    v_cand_trust := 'client_unverified';

    SELECT
      CASE WHEN ri.fingerprint_trust_state = 'server_verified' THEN coalesce(ri.server_sha256_checksum, ri.sha256_checksum) ELSE ri.sha256_checksum END,
      CASE WHEN ri.fingerprint_trust_state = 'server_verified' THEN coalesce(ri.server_perceptual_hash, ri.perceptual_hash) ELSE ri.perceptual_hash END,
      ri.fingerprint_trust_state
    INTO v_cand_sha, v_cand_dhash, v_cand_trust
    FROM public.hazard_reports hr_c
    JOIN public.report_images ri ON ri.report_id = hr_c.id AND ri.evidence_role = 'hazard_report'
    WHERE hr_c.hazard_id = v_cand_row.resolved_id
      AND hr_c.submission_state = 'submitted'
      AND hr_c.moderation_state <> 'rejected'
      AND ri.validation_status NOT IN ('rejected_format', 'rejected_policy')
      AND ri.privacy_status <> 'rejected_privacy'
    ORDER BY (ri.fingerprint_trust_state = 'server_verified') DESC, hr_c.submitted_at ASC
    LIMIT 1;

    v_score_dist := round((40.0 * greatest(0.0, 1.0 - (v_cand_row.distance_m / 40.0)))::numeric, 2);
    v_age_days := greatest(0.0, extract(epoch FROM (v_now - v_cand_row.last_observed_at)) / 86400.0);
    v_score_fresh := CASE
      WHEN v_age_days <= 7.0 THEN 15.00
      WHEN v_age_days <= 30.0 THEN 11.00
      WHEN v_age_days <= 90.0 THEN 6.00
      ELSE 2.00
    END;

    v_sha_match := (v_cand_sha IS NOT NULL AND v_active_sha IS NOT NULL AND v_cand_sha = v_active_sha);
    v_dhash_dist := app_internal.hex64_hamming_distance(v_active_dhash, v_cand_dhash);

    IF v_trust_state = 'server_verified' AND v_cand_trust = 'server_verified' THEN
      IF v_sha_match THEN
        v_img_cmp := 'exact_sha256_match';
        v_score_visual := 0.00; -- Reused identical file bytes never earn trusted visual merge points automatically
      ELSIF v_dhash_dist IS NOT NULL AND v_dhash_dist <= 4 THEN
        v_img_cmp := 'perceptual_near_match';
        v_score_visual := 30.00;
      ELSIF v_dhash_dist IS NOT NULL AND v_dhash_dist <= v_cfg.max_dhash_near_match_bits THEN
        v_img_cmp := 'perceptual_near_match';
        v_score_visual := 24.00;
      ELSIF v_dhash_dist IS NOT NULL AND v_dhash_dist <= 14 THEN
        v_img_cmp := 'perceptual_different';
        v_score_visual := 10.00;
      ELSIF v_dhash_dist IS NOT NULL THEN
        v_img_cmp := 'perceptual_different';
        v_score_visual := 0.00;
      ELSE
        v_img_cmp := 'not_compared';
        v_score_visual := 0.00;
      END IF;
    ELSE
      v_img_cmp := 'client_unverified_only';
      v_score_visual := 0.00;
    END IF;

    v_total_score := least(100.00, v_score_dist + v_score_gps + v_score_visual + v_score_fresh);

    INSERT INTO app_internal.duplicate_match_evaluations (
      evaluation_run_id, report_id, candidate_hazard_id, resolved_canonical_hazard_id,
      geographic_distance_meters, effective_uncertainty_meters, category_compatible,
      image_comparison_result, dhash_hamming_distance, evidence_trust_state,
      evidence_reuse_detected, location_inconsistency_detected, heuristic_score,
      score_components, algorithm_version, threshold_config_version,
      decision, decision_reason
    )
    VALUES (
      v_run_id, v_report.id, v_cand_row.resolved_id, v_cand_row.resolved_id,
      v_cand_row.distance_m, v_uncertainty_m, true,
      v_img_cmp, v_dhash_dist, v_trust_state,
      (v_sha_match OR v_local_reuse), false, v_total_score,
      jsonb_build_object(
        'distance_score', v_score_dist,
        'gps_confidence_score', v_score_gps,
        'visual_score', v_score_visual,
        'freshness_score', v_score_fresh,
        'candidate_trust_state', v_cand_trust,
        'advisory_dhash_distance', v_dhash_dist
      ),
      v_cfg.algorithm_version, v_cfg.threshold_config_version,
      'ambiguous_candidate',
      'Candidate evaluated in heuristic duplicate detection scoring pass.'
    );

    -- Track top-2 candidates by heuristic_score DESC, then distance ASC
    IF v_top1_hazard IS NULL OR v_total_score > v_top1_score OR (v_total_score = v_top1_score AND v_cand_row.distance_m < v_top1_dist) THEN
      v_top2_score := v_top1_score;
      v_top1_hazard := v_cand_row.resolved_id;
      v_top1_score := v_total_score;
      v_top1_dist := v_cand_row.distance_m;
      v_top1_lifecycle := v_cand_row.lifecycle_status;
      v_top1_dhash_dist := v_dhash_dist;
      v_top1_exact_sha := v_sha_match;
      v_top1_cand_trust := v_cand_trust;
    ELSIF v_top2_score IS NULL OR v_total_score > v_top2_score THEN
      v_top2_score := v_total_score;
    END IF;
  END LOOP;

  -- Step 4: Decide conservative outcome across candidate set.
  IF v_cand_count = 0 AND NOT v_local_reuse THEN
    -- No nearby compatible hazard and no local photo reuse -> create private canonical hazard candidate.
    INSERT INTO public.hazards (
      category_id, pilot_area_id, latitude, longitude, location, location_accuracy_meters,
      lifecycle_status, moderation_status, estimated_severity, severity_uncertainty,
      evidence_confidence, confidence_status, independent_confirmation_count, report_count,
      first_observed_at, last_observed_at
    )
    VALUES (
      v_report.category_id, v_report.pilot_area_id,
      v_report.reported_latitude, v_report.reported_longitude, v_report.reported_location,
      v_uncertainty_m,
      'reported'::public.hazard_lifecycle_status,
      'pending_review'::public.moderation_publication_status,
      NULL, 'unassessed', NULL, 'unassessed', 0, 1,
      v_now, v_now
    )
    RETURNING id INTO v_new_hazard_id;

    v_assigned_hazard := v_new_hazard_id;
    v_decision := 'no_suitable_candidate';
    v_final_status := 'candidate_created';
    v_reason := 'No nearby compatible canonical candidate existed; created a private unverified canonical hazard candidate.';

    INSERT INTO app_internal.duplicate_match_evaluations (
      evaluation_run_id, report_id, candidate_hazard_id, resolved_canonical_hazard_id,
      geographic_distance_meters, effective_uncertainty_meters, category_compatible,
      image_comparison_result, evidence_trust_state, heuristic_score, score_components,
      algorithm_version, threshold_config_version, decision, decision_reason
    )
    VALUES (
      v_run_id, v_report.id, v_new_hazard_id, v_new_hazard_id,
      0.0, v_uncertainty_m, true,
      CASE WHEN v_trust_state = 'server_verified' THEN 'not_compared' ELSE 'client_unverified_only' END,
      v_trust_state, 0.00, jsonb_build_object('candidates_evaluated', 0),
      v_cfg.algorithm_version, v_cfg.threshold_config_version,
      v_decision, v_reason
    );

    INSERT INTO public.hazard_events (
      hazard_id, event_type, new_lifecycle_status, actor_role_snapshot,
      related_report_id, summary_code, occurred_at
    )
    VALUES (
      v_new_hazard_id, 'hazard_created'::public.hazard_event_type,
      'reported'::public.hazard_lifecycle_status, 'system',
      v_report.id, 'phase7_private_candidate_created', v_now
    );

    INSERT INTO app_internal.hazard_report_links (
      report_id, previous_hazard_id, new_hazard_id, action_type, reason,
      actor_role, algorithm_version, evaluation_run_id
    )
    VALUES (
      v_report.id, v_report.hazard_id, v_new_hazard_id, 'initial_candidate', v_reason,
      'system', v_cfg.algorithm_version, v_run_id
    );
  ELSIF v_cand_count = 0 AND v_local_reuse THEN
    v_decision := 'possible_evidence_reuse';
    v_final_status := 'pending_matching_review';
    v_reason := 'Exact or near-identical photograph matched another unlinked nearby submission; retained for manual review.';

    INSERT INTO app_internal.duplicate_match_evaluations (
      evaluation_run_id, report_id, candidate_hazard_id, resolved_canonical_hazard_id,
      geographic_distance_meters, effective_uncertainty_meters, category_compatible,
      image_comparison_result, dhash_hamming_distance, evidence_trust_state,
      evidence_reuse_detected, location_inconsistency_detected, heuristic_score,
      score_components, algorithm_version, threshold_config_version, decision, decision_reason
    )
    VALUES (
      v_run_id, v_report.id, v_reuse_other_hazard, v_reuse_other_hazard,
      v_reuse_distance_m, v_uncertainty_m, true,
      CASE WHEN v_reuse_same_sha THEN 'exact_sha256_match' ELSE 'perceptual_near_match' END,
      v_reuse_dhash_dist, v_trust_state, true, false, 0.00,
      jsonb_build_object('reuse_distance_m', round(coalesce(v_reuse_distance_m, 0.0)::numeric, 2)),
      v_cfg.algorithm_version, v_cfg.threshold_config_version,
      v_decision, v_reason
    );
  ELSIF v_top1_exact_sha OR v_local_reuse THEN
    -- Case E: Reused identical binary / near-identical image locally -> flag reuse, never auto-confirm or auto-credit reputation.
    v_decision := 'possible_evidence_reuse';
    v_final_status := 'pending_matching_review';
    v_reason := 'Reused or exact duplicate photograph detected nearby; retained for manual review without increasing confirmations.';
  ELSIF v_trust_state = 'server_verified'
    AND v_top1_cand_trust = 'server_verified'
    AND v_uncertainty_m <= v_cfg.max_auto_link_uncertainty_meters
    AND v_top1_dist <= v_cfg.max_auto_link_distance_meters
    AND v_top1_lifecycle IN ('reported', 'verified_active', 'reopened')
    AND v_top1_dhash_dist IS NOT NULL
    AND v_top1_dhash_dist <= v_cfg.max_dhash_near_match_bits
    AND v_top1_score >= v_cfg.strong_match_min_score
    AND (v_top2_score IS NULL OR (v_top1_score - v_top2_score) >= v_cfg.min_leader_margin) THEN
    -- Case A: Conservative strong match verified server-side -> atomically link without modifying canonical coords or confirmations.
    v_assigned_hazard := v_top1_hazard;
    v_decision := 'strong_match';
    v_final_status := 'linked_existing';
    v_reason := 'Conservative spatial, category, GPS uncertainty, single-leader margin, and server-verified perceptual match thresholds passed.';

    UPDATE public.hazards
    SET
      report_count = report_count + 1,
      last_observed_at = greatest(last_observed_at, v_now),
      updated_at = v_now
    WHERE id = v_top1_hazard;

    INSERT INTO app_internal.hazard_report_links (
      report_id, previous_hazard_id, new_hazard_id, action_type, reason,
      actor_role, algorithm_version, evaluation_run_id
    )
    VALUES (
      v_report.id, v_report.hazard_id, v_top1_hazard, 'auto_linked', v_reason,
      'system', v_cfg.algorithm_version, v_run_id
    );
  ELSIF v_top1_dist > v_cfg.ambiguity_zone_distance_meters AND v_top1_score < v_cfg.ambiguous_min_score THEN
    -- Distinct distant defect inside max search cone without visual similarity (e.g., 40m-90m away) -> create separate private candidate.
    INSERT INTO public.hazards (
      category_id, pilot_area_id, latitude, longitude, location, location_accuracy_meters,
      lifecycle_status, moderation_status, estimated_severity, severity_uncertainty,
      evidence_confidence, confidence_status, independent_confirmation_count, report_count,
      first_observed_at, last_observed_at
    )
    VALUES (
      v_report.category_id, v_report.pilot_area_id,
      v_report.reported_latitude, v_report.reported_longitude, v_report.reported_location,
      v_uncertainty_m,
      'reported'::public.hazard_lifecycle_status,
      'pending_review'::public.moderation_publication_status,
      NULL, 'unassessed', NULL, 'unassessed', 0, 1,
      v_now, v_now
    )
    RETURNING id INTO v_new_hazard_id;

    v_assigned_hazard := v_new_hazard_id;
    v_decision := 'no_suitable_candidate';
    v_final_status := 'candidate_created';
    v_reason := 'Nearby candidates fell below ambiguity score and distance bounds; created a separate private canonical candidate.';

    INSERT INTO public.hazard_events (
      hazard_id, event_type, new_lifecycle_status, actor_role_snapshot,
      related_report_id, summary_code, occurred_at
    )
    VALUES (
      v_new_hazard_id, 'hazard_created'::public.hazard_event_type,
      'reported'::public.hazard_lifecycle_status, 'system',
      v_report.id, 'phase7_separate_candidate_created', v_now
    );

    INSERT INTO app_internal.hazard_report_links (
      report_id, previous_hazard_id, new_hazard_id, action_type, reason,
      actor_role, algorithm_version, evaluation_run_id
    )
    VALUES (
      v_report.id, v_report.hazard_id, v_new_hazard_id, 'initial_candidate', v_reason,
      'system', v_cfg.algorithm_version, v_run_id
    );
  ELSE
    -- Cases B (nearby distinct potholes), C (different photos), F (competing scores), G (high GPS uncertainty),
    -- or client_unverified fingerprint -> preserve ambiguous for manual/later review.
    v_decision := 'ambiguous_candidate';
    v_final_status := 'pending_matching_review';
    v_reason := CASE
      WHEN v_trust_state <> 'server_verified' OR v_top1_cand_trust <> 'server_verified'
        THEN 'Nearby compatible candidate exists; withheld auto-link because image fingerprints remain client_unverified.'
      WHEN v_uncertainty_m > v_cfg.max_auto_link_uncertainty_meters
        THEN 'Nearby candidate exists but reported location uncertainty exceeds safe auto-link limit.'
      WHEN v_top2_score IS NOT NULL AND (v_top1_score - v_top2_score) < v_cfg.min_leader_margin
        THEN 'Multiple competing nearby candidates achieved similar heuristic scores; deferred for review.'
      ELSE 'Nearby candidate detected with differing or insufficient visual evidence; retained for review.'
    END;
  END IF;

  -- Update winning evaluation row with final explicit decision & reason when candidates existed
  IF v_cand_count > 0 THEN
    UPDATE app_internal.duplicate_match_evaluations
    SET
      decision = v_decision,
      decision_reason = v_reason
    WHERE id = (
      SELECT e.id
      FROM app_internal.duplicate_match_evaluations e
      WHERE e.evaluation_run_id = v_run_id
        AND e.candidate_hazard_id = v_top1_hazard
      LIMIT 1
    );
  END IF;

  UPDATE public.hazard_reports
  SET
    hazard_id = coalesce(v_assigned_hazard, hazard_id),
    matching_status = v_final_status,
    matching_evaluated_at = v_now,
    matching_algorithm_version = v_cfg.algorithm_version,
    updated_at = v_now
  WHERE id = v_report.id;

  RETURN QUERY SELECT v_report.id, v_final_status, v_decision, v_assigned_hazard, v_run_id;
END;
$$;

REVOKE ALL ON FUNCTION app_internal.evaluate_report_duplicate_matching(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_internal.evaluate_report_duplicate_matching(uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- 5. Server-side fingerprint verification recording + reversible merge / split operations
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_internal.record_server_verified_fingerprints(
  p_report_id uuid,
  p_server_sha256 text,
  p_server_perceptual_hash text,
  p_re_evaluate boolean DEFAULT true
)
RETURNS TABLE (
  report_id uuid,
  fingerprint_trust_state text,
  matching_status text,
  decision text,
  assigned_hazard_id uuid
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
DECLARE
  v_now timestamptz := timezone('utc', now());
  v_img public.report_images%ROWTYPE;
  v_sha text := lower(btrim(coalesce(p_server_sha256, '')));
  v_dhash text := lower(btrim(coalesce(p_server_perceptual_hash, '')));
  v_trust text;
  v_eval record;
BEGIN
  IF v_sha !~ '^[0-9a-f]{64}$' OR v_dhash !~ '^[0-9a-f]{16}$' THEN
    RAISE EXCEPTION 'Server SHA-256 (64 hex) and dHash (16 hex) are required.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT * INTO v_img
  FROM public.report_images ri
  WHERE ri.report_id = p_report_id
    AND ri.evidence_role = 'hazard_report'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No hazard_report image found for report %.', p_report_id
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF v_img.sha256_checksum <> v_sha
     OR (v_img.perceptual_hash IS NOT NULL AND app_internal.hex64_hamming_distance(v_img.perceptual_hash, v_dhash) > 2) THEN
    v_trust := 'mismatch_flagged';
  ELSE
    v_trust := 'server_verified';
  END IF;

  UPDATE public.report_images
  SET
    server_sha256_checksum = v_sha,
    server_perceptual_hash = v_dhash,
    perceptual_hash = coalesce(perceptual_hash, v_dhash),
    perceptual_hash_algorithm = 'dhash_v1',
    fingerprint_trust_state = v_trust,
    fingerprint_verified_at = v_now,
    updated_at = v_now
  WHERE id = v_img.id;

  IF p_re_evaluate THEN
    SELECT * INTO v_eval
    FROM app_internal.evaluate_report_duplicate_matching(p_report_id);

    RETURN QUERY SELECT p_report_id, v_trust, v_eval.matching_status, v_eval.decision, v_eval.assigned_hazard_id;
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    p_report_id,
    v_trust,
    hr.matching_status,
    'not_evaluated'::text,
    hr.hazard_id
  FROM public.hazard_reports hr
  WHERE hr.id = p_report_id;
END;
$$;

REVOKE ALL ON FUNCTION app_internal.record_server_verified_fingerprints(uuid, text, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_internal.record_server_verified_fingerprints(uuid, text, text, boolean) TO service_role;

CREATE OR REPLACE FUNCTION app_internal.reassign_report_hazard(
  p_report_id uuid,
  p_target_hazard_id uuid,
  p_reason text,
  p_actor_user_id uuid DEFAULT NULL,
  p_actor_role text DEFAULT 'system'
)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
DECLARE
  v_now timestamptz := timezone('utc', now());
  v_report public.hazard_reports%ROWTYPE;
  v_resolved_target uuid;
  v_target_hazard public.hazards%ROWTYPE;
  v_old_hazard_id uuid;
BEGIN
  IF char_length(btrim(coalesce(p_reason, ''))) < 3 THEN
    RAISE EXCEPTION 'Reassignment reason (at least 3 characters) is required.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_actor_role NOT IN ('system', 'moderator', 'administrator') THEN
    RAISE EXCEPTION 'Invalid actor role for hazard reassignment.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT * INTO v_report
  FROM public.hazard_reports hr
  WHERE hr.id = p_report_id
  FOR UPDATE;

  IF NOT FOUND OR v_report.submission_state <> 'submitted' THEN
    RAISE EXCEPTION 'Submitted report % was not found.', p_report_id
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_resolved_target := app_internal.resolve_canonical_hazard_id(p_target_hazard_id);
  SELECT * INTO v_target_hazard
  FROM public.hazards h
  WHERE h.id = v_resolved_target
  FOR UPDATE;

  IF NOT FOUND OR v_target_hazard.lifecycle_status = 'rejected' THEN
    RAISE EXCEPTION 'Target canonical hazard % is invalid or rejected.', p_target_hazard_id
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_old_hazard_id := v_report.hazard_id;
  IF v_old_hazard_id = v_resolved_target THEN
    RETURN v_resolved_target;
  END IF;

  UPDATE public.hazard_reports
  SET
    hazard_id = v_resolved_target,
    matching_status = 'linked_existing',
    updated_at = v_now
  WHERE id = v_report.id;

  IF v_old_hazard_id IS NOT NULL THEN
    UPDATE public.hazards
    SET
      report_count = greatest(0, report_count - 1),
      updated_at = v_now
    WHERE id = v_old_hazard_id;
  END IF;

  UPDATE public.hazards
  SET
    report_count = report_count + 1,
    last_observed_at = greatest(last_observed_at, coalesce(v_report.submitted_at, v_now)),
    updated_at = v_now
  WHERE id = v_resolved_target;

  INSERT INTO app_internal.hazard_report_links (
    report_id, previous_hazard_id, new_hazard_id, action_type, reason,
    actor_role, actor_user_id
  )
  VALUES (
    v_report.id, v_old_hazard_id, v_resolved_target, 'manual_reassigned',
    btrim(p_reason), p_actor_role, p_actor_user_id
  );

  INSERT INTO public.hazard_events (
    hazard_id, event_type, actor_role_snapshot, actor_user_id,
    related_report_id, summary_code, occurred_at
  )
  VALUES (
    v_resolved_target, 'duplicate_merged'::public.hazard_event_type,
    p_actor_role, p_actor_user_id, v_report.id, 'report_reassigned_to_hazard', v_now
  );

  RETURN v_resolved_target;
END;
$$;

CREATE OR REPLACE FUNCTION app_internal.merge_canonical_hazards(
  p_source_hazard_id uuid,
  p_target_hazard_id uuid,
  p_reason text,
  p_actor_user_id uuid DEFAULT NULL,
  p_actor_role text DEFAULT 'moderator'
)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
DECLARE
  v_now timestamptz := timezone('utc', now());
  v_resolved_target uuid;
  v_source public.hazards%ROWTYPE;
  v_target public.hazards%ROWTYPE;
  v_rep record;
  v_moved_count integer := 0;
BEGIN
  IF char_length(btrim(coalesce(p_reason, ''))) < 3 THEN
    RAISE EXCEPTION 'Merge reason (at least 3 characters) is required.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_source_hazard_id = p_target_hazard_id THEN
    RAISE EXCEPTION 'Cannot merge a hazard into itself.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_resolved_target := app_internal.resolve_canonical_hazard_id(p_target_hazard_id);
  IF v_resolved_target = p_source_hazard_id THEN
    RAISE EXCEPTION 'Circular canonical hazard merge prevented.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- Lock in ascending UUID order to avoid merge deadlocks
  IF p_source_hazard_id < v_resolved_target THEN
    SELECT * INTO v_source FROM public.hazards WHERE id = p_source_hazard_id FOR UPDATE;
    SELECT * INTO v_target FROM public.hazards WHERE id = v_resolved_target FOR UPDATE;
  ELSE
    SELECT * INTO v_target FROM public.hazards WHERE id = v_resolved_target FOR UPDATE;
    SELECT * INTO v_source FROM public.hazards WHERE id = p_source_hazard_id FOR UPDATE;
  END IF;

  IF v_source.id IS NULL OR v_target.id IS NULL THEN
    RAISE EXCEPTION 'Source or target canonical hazard not found.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF v_target.canonical_hazard_id IS NOT NULL THEN
    RAISE EXCEPTION 'Target hazard already points to another canonical record; circular chain blocked.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- Check against reverse canonical link loop
  IF EXISTS (
    SELECT 1 FROM public.hazards h
    WHERE h.id = v_resolved_target AND h.canonical_hazard_id = p_source_hazard_id
  ) THEN
    RAISE EXCEPTION 'Circular canonical hazard reference detected.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  FOR v_rep IN
    SELECT hr.id, hr.hazard_id
    FROM public.hazard_reports hr
    WHERE hr.hazard_id = p_source_hazard_id
    FOR UPDATE
  LOOP
    v_moved_count := v_moved_count + 1;
    UPDATE public.hazard_reports
    SET
      hazard_id = v_resolved_target,
      matching_status = 'linked_existing',
      updated_at = v_now
    WHERE id = v_rep.id;

    INSERT INTO app_internal.hazard_report_links (
      report_id, previous_hazard_id, new_hazard_id, action_type, reason, actor_role, actor_user_id
    )
    VALUES (
      v_rep.id, p_source_hazard_id, v_resolved_target, 'merged', btrim(p_reason), p_actor_role, p_actor_user_id
    );
  END LOOP;

  UPDATE public.hazards
  SET
    canonical_hazard_id = v_resolved_target,
    report_count = 0,
    updated_at = v_now
  WHERE id = p_source_hazard_id;

  UPDATE public.hazards
  SET
    report_count = (
      SELECT count(*)::integer
      FROM public.hazard_reports hr
      WHERE hr.hazard_id = v_resolved_target AND hr.submission_state = 'submitted'
    ),
    first_observed_at = least(first_observed_at, v_source.first_observed_at),
    last_observed_at = greatest(last_observed_at, v_source.last_observed_at),
    updated_at = v_now
  WHERE id = v_resolved_target;

  INSERT INTO public.hazard_events (
    hazard_id, event_type, actor_role_snapshot, actor_user_id, summary_code, occurred_at
  )
  VALUES
    (p_source_hazard_id, 'duplicate_merged'::public.hazard_event_type, p_actor_role, p_actor_user_id, 'merged_into_canonical', v_now),
    (v_resolved_target, 'duplicate_merged'::public.hazard_event_type, p_actor_role, p_actor_user_id, 'absorbed_duplicate_hazard', v_now);

  RETURN v_resolved_target;
END;
$$;

CREATE OR REPLACE FUNCTION app_internal.split_report_from_canonical_hazard(
  p_report_id uuid,
  p_reason text,
  p_actor_user_id uuid DEFAULT NULL,
  p_actor_role text DEFAULT 'moderator'
)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
DECLARE
  v_now timestamptz := timezone('utc', now());
  v_report public.hazard_reports%ROWTYPE;
  v_old_hazard_id uuid;
  v_new_hazard_id uuid;
  v_uncertainty double precision;
  v_cfg app_internal.duplicate_detection_config%ROWTYPE;
BEGIN
  IF char_length(btrim(coalesce(p_reason, ''))) < 3 THEN
    RAISE EXCEPTION 'Split reason (at least 3 characters) is required.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT * INTO v_cfg FROM app_internal.duplicate_detection_config WHERE id = true;
  SELECT * INTO v_report FROM public.hazard_reports WHERE id = p_report_id FOR UPDATE;
  IF NOT FOUND OR v_report.submission_state <> 'submitted' THEN
    RAISE EXCEPTION 'Submitted report % not found for split.', p_report_id
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_old_hazard_id := v_report.hazard_id;
  v_uncertainty := app_internal.compute_effective_uncertainty_meters(
    v_report.location_source, v_report.gps_accuracy_meters,
    v_cfg.default_manual_pin_uncertainty_meters,
    v_cfg.default_missing_gps_uncertainty_meters,
    v_cfg.min_adjusted_gps_uncertainty_meters
  );

  INSERT INTO public.hazards (
    category_id, pilot_area_id, latitude, longitude, location, location_accuracy_meters,
    lifecycle_status, moderation_status, estimated_severity, severity_uncertainty,
    evidence_confidence, confidence_status, independent_confirmation_count, report_count,
    first_observed_at, last_observed_at
  )
  VALUES (
    v_report.category_id, v_report.pilot_area_id,
    v_report.reported_latitude, v_report.reported_longitude, v_report.reported_location,
    v_uncertainty,
    'reported'::public.hazard_lifecycle_status,
    'pending_review'::public.moderation_publication_status,
    NULL, 'unassessed', NULL, 'unassessed', 0, 1,
    coalesce(v_report.submitted_at, v_now), coalesce(v_report.submitted_at, v_now)
  )
  RETURNING id INTO v_new_hazard_id;

  UPDATE public.hazard_reports
  SET
    hazard_id = v_new_hazard_id,
    matching_status = 'candidate_created',
    updated_at = v_now
  WHERE id = v_report.id;

  IF v_old_hazard_id IS NOT NULL THEN
    UPDATE public.hazards
    SET
      report_count = (
        SELECT count(*)::integer
        FROM public.hazard_reports hr
        WHERE hr.hazard_id = v_old_hazard_id AND hr.submission_state = 'submitted'
      ),
      updated_at = v_now
    WHERE id = v_old_hazard_id;

    INSERT INTO public.hazard_events (
      hazard_id, event_type, actor_role_snapshot, actor_user_id, related_report_id, summary_code, occurred_at
    )
    VALUES (
      v_old_hazard_id, 'duplicate_split'::public.hazard_event_type,
      p_actor_role, p_actor_user_id, v_report.id, 'report_split_to_new_hazard', v_now
    );
  END IF;

  INSERT INTO public.hazard_events (
    hazard_id, event_type, new_lifecycle_status, actor_role_snapshot, actor_user_id, related_report_id, summary_code, occurred_at
  )
  VALUES (
    v_new_hazard_id, 'duplicate_split'::public.hazard_event_type,
    'reported'::public.hazard_lifecycle_status, p_actor_role, p_actor_user_id, v_report.id, 'split_restored_candidate', v_now
  );

  INSERT INTO app_internal.hazard_report_links (
    report_id, previous_hazard_id, new_hazard_id, action_type, reason, actor_role, actor_user_id
  )
  VALUES (
    v_report.id, v_old_hazard_id, v_new_hazard_id, 'split_restored', btrim(p_reason), p_actor_role, p_actor_user_id
  );

  RETURN v_new_hazard_id;
END;
$$;

REVOKE ALL ON FUNCTION app_internal.reassign_report_hazard(uuid, uuid, text, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_internal.merge_canonical_hazards(uuid, uuid, text, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_internal.split_report_from_canonical_hazard(uuid, text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_internal.reassign_report_hazard(uuid, uuid, text, uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION app_internal.merge_canonical_hazards(uuid, uuid, text, uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION app_internal.split_report_from_canonical_hazard(uuid, text, uuid, text) TO service_role;

-- ---------------------------------------------------------------------------
-- 6. Updated public reporting RPCs integrating Phase 7 fingerprints & safe matching
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.finalize_hazard_report(uuid, text, text, integer, integer, text, text);

CREATE FUNCTION public.finalize_hazard_report(
  p_report_id uuid,
  p_storage_object_path text,
  p_mime_type text,
  p_width_px integer,
  p_height_px integer,
  p_sha256_checksum text,
  p_capture_source text DEFAULT 'gallery_file',
  p_perceptual_hash text DEFAULT NULL,
  p_perceptual_hash_algorithm text DEFAULT NULL
)
RETURNS TABLE (
  report_id uuid,
  submission_state text,
  moderation_state public.moderation_publication_status,
  submitted_at timestamptz,
  image_id uuid,
  file_size_bytes bigint,
  already_submitted boolean,
  matching_status text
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
  v_dhash text := NULL;
  v_dhash_alg text := NULL;
  v_mime text;
  v_hour_count integer;
  v_day_count integer;
  v_image_id uuid;
  v_match_status text := 'pending_evaluation';
  v_eval record;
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

  -- Idempotent finalization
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
        true,
        v_report.matching_status;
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
    SET submission_state = 'withdrawn', updated_at = v_now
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
    SELECT 1 FROM public.report_images ri
    WHERE ri.report_id = v_report.id AND ri.evidence_role = 'hazard_report'
  ) THEN
    RAISE EXCEPTION 'Only one hazard photograph is permitted per report.'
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

  IF p_perceptual_hash IS NOT NULL AND btrim(p_perceptual_hash) <> '' THEN
    v_dhash := lower(btrim(p_perceptual_hash));
    IF v_dhash !~ '^[0-9a-f]{16}$' THEN
      RAISE EXCEPTION 'Invalid perceptual hash format (expected 16 lowercase hex chars for 64-bit dHash).'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
    v_dhash_alg := lower(btrim(coalesce(p_perceptual_hash_algorithm, 'dhash_v1')));
    IF v_dhash_alg <> 'dhash_v1' THEN
      RAISE EXCEPTION 'Unsupported perceptual hash algorithm identifier.'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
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

  -- Record client hashes strictly as client_unverified
  INSERT INTO public.report_images (
    report_id, uploader_id, evidence_role, storage_bucket, storage_object_path,
    mime_type, file_size_bytes, width_px, height_px, sha256_checksum,
    perceptual_hash, perceptual_hash_algorithm, fingerprint_trust_state,
    privacy_status, validation_status, exif_stripped, capture_source
  )
  VALUES (
    v_report.id, v_user_id, 'hazard_report', 'private-evidence-originals', p_storage_object_path,
    v_mime, v_actual_bytes, p_width_px, p_height_px, v_checksum,
    v_dhash, v_dhash_alg, 'client_unverified',
    'unprocessed', 'pending', false, p_capture_source
  )
  RETURNING id INTO v_image_id;

  UPDATE public.hazard_reports
  SET
    submission_state = 'submitted',
    moderation_state = 'pending_review',
    evidence_processing_status = 'pending',
    matching_status = 'pending_evaluation',
    expires_at = NULL,
    submitted_at = v_now,
    updated_at = v_now
  WHERE id = v_report.id;

  -- Trigger safe server-side matching; never fail/lose the finalized submission if matching encounters an error.
  BEGIN
    SELECT * INTO v_eval
    FROM app_internal.evaluate_report_duplicate_matching(v_report.id);
    v_match_status := v_eval.matching_status;
  EXCEPTION
    WHEN OTHERS THEN
      v_match_status := 'matching_failed';
      UPDATE public.hazard_reports
      SET
        matching_status = 'matching_failed',
        matching_evaluated_at = v_now,
        updated_at = v_now
      WHERE id = v_report.id;
  END;

  RETURN QUERY
  SELECT
    v_report.id,
    'submitted'::text,
    'pending_review'::public.moderation_publication_status,
    v_now,
    v_image_id,
    v_actual_bytes,
    false,
    v_match_status;
END;
$$;

REVOKE ALL ON FUNCTION public.finalize_hazard_report(uuid, text, text, integer, integer, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.finalize_hazard_report(uuid, text, text, integer, integer, text, text, text, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.retry_my_report_matching(p_report_id uuid)
RETURNS TABLE (
  report_id uuid,
  matching_status text,
  matching_evaluated_at timestamptz
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
DECLARE
  v_user_id uuid;
  v_report public.hazard_reports%ROWTYPE;
  v_eval record;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication is required.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT * INTO v_report
  FROM public.hazard_reports hr
  WHERE hr.id = p_report_id
    AND hr.reporter_id = v_user_id
    AND hr.submission_state = 'submitted';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Submitted hazard report not found or access denied.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF v_report.matching_status IN ('pending_evaluation', 'matching_failed') THEN
    SELECT * INTO v_eval
    FROM app_internal.evaluate_report_duplicate_matching(p_report_id);
  END IF;

  RETURN QUERY
  SELECT hr.id, hr.matching_status, hr.matching_evaluated_at
  FROM public.hazard_reports hr
  WHERE hr.id = p_report_id;
END;
$$;

REVOKE ALL ON FUNCTION public.retry_my_report_matching(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.retry_my_report_matching(uuid) TO authenticated;

-- Update citizen-safe owner projections with sanitized matching status & published-only hazard link.
DROP FUNCTION IF EXISTS public.get_my_hazard_reports(integer, integer);
CREATE FUNCTION public.get_my_hazard_reports(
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
  matching_status text,
  matching_evaluated_at timestamptz,
  linked_public_hazard_id uuid,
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
    CASE
      WHEN h.id IS NOT NULL AND h.moderation_status = 'published' AND h.lifecycle_status <> 'rejected'
      THEN h.id
      ELSE NULL
    END AS hazard_id,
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
    hr.matching_status,
    hr.matching_evaluated_at,
    CASE
      WHEN h.id IS NOT NULL AND h.moderation_status = 'published' AND h.lifecycle_status <> 'rejected'
      THEN h.id
      ELSE NULL
    END AS linked_public_hazard_id,
    count(*) OVER () AS total_count
  FROM public.hazard_reports hr
  JOIN public.hazard_categories hc ON hc.id = hr.category_id
  LEFT JOIN public.pilot_areas pa ON pa.id = hr.pilot_area_id
  LEFT JOIN public.hazards h ON h.id = hr.hazard_id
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

DROP FUNCTION IF EXISTS public.get_my_hazard_report_detail(uuid);
CREATE FUNCTION public.get_my_hazard_report_detail(p_report_id uuid)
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
  matching_status text,
  matching_evaluated_at timestamptz,
  linked_public_hazard_id uuid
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
    CASE
      WHEN h.id IS NOT NULL AND h.moderation_status = 'published' AND h.lifecycle_status <> 'rejected'
      THEN h.id
      ELSE NULL
    END AS hazard_id,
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
    hr.matching_status,
    hr.matching_evaluated_at,
    CASE
      WHEN h.id IS NOT NULL AND h.moderation_status = 'published' AND h.lifecycle_status <> 'rejected'
      THEN h.id
      ELSE NULL
    END AS linked_public_hazard_id
  FROM public.hazard_reports hr
  JOIN public.hazard_categories hc ON hc.id = hr.category_id
  LEFT JOIN public.pilot_areas pa ON pa.id = hr.pilot_area_id
  LEFT JOIN public.hazards h ON h.id = hr.hazard_id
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
