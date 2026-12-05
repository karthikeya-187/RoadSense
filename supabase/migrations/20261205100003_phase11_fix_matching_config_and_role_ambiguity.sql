-- Migration 26 (Phase 11 hotfix): fix duplicate_detection_config column name
-- `max_auto_link_distance_meters` in evaluate_report_duplicate_matching and resolve
-- PL/pgSQL output-parameter `role` ambiguity in admin_manage_staff_role.

CREATE OR REPLACE FUNCTION app_internal.evaluate_report_duplicate_matching(p_report_id uuid)
RETURNS TABLE(report_id uuid, matching_status text, decision text, assigned_hazard_id uuid, evaluation_run_id uuid)
LANGUAGE plpgsql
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
  v_active_algo text := 'dhash_v1';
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
  v_cand_algo text;
  v_cand_trust text;
  v_cand_row record;
BEGIN
  SELECT * INTO v_cfg FROM app_internal.duplicate_detection_config WHERE id = true;
  SELECT * INTO v_report FROM public.hazard_reports hr WHERE hr.id = p_report_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Hazard report % was not found for duplicate matching.', p_report_id USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF v_report.submission_state <> 'submitted' THEN
    RAISE EXCEPTION 'Only finalized submitted reports can be evaluated for duplicates.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF v_report.hazard_id IS NOT NULL AND v_report.matching_status IN ('candidate_created', 'linked_existing') THEN
    RETURN QUERY
    SELECT v_report.id, v_report.matching_status,
      CASE v_report.matching_status WHEN 'linked_existing' THEN 'strong_match' ELSE 'no_suitable_candidate' END::text,
      v_report.hazard_id,
      coalesce((SELECT e.evaluation_run_id FROM app_internal.duplicate_match_evaluations e WHERE e.report_id = v_report.id AND e.is_active = true ORDER BY e.evaluated_at DESC LIMIT 1), v_run_id);
    RETURN;
  END IF;

  SELECT * INTO v_img FROM public.report_images ri WHERE ri.report_id = v_report.id AND ri.evidence_role = 'hazard_report' LIMIT 1;
  v_has_img := FOUND;

  v_uncertainty_m := app_internal.compute_effective_uncertainty_meters(
    v_report.location_source, v_report.gps_accuracy_meters,
    v_cfg.default_manual_pin_uncertainty_meters, v_cfg.default_missing_gps_uncertainty_meters,
    v_cfg.min_adjusted_gps_uncertainty_meters
  );

  PERFORM app_internal.acquire_spatial_matching_locks(v_report.category_id, v_report.reported_latitude, v_report.reported_longitude);

  UPDATE app_internal.duplicate_match_evaluations SET is_active = false
  WHERE app_internal.duplicate_match_evaluations.report_id = v_report.id AND is_active = true;

  IF v_report.moderation_state = 'rejected' OR NOT v_has_img OR v_img.validation_status IN ('rejected_format', 'rejected_policy') OR v_img.privacy_status = 'rejected_privacy' THEN
    INSERT INTO app_internal.duplicate_match_evaluations (
      evaluation_run_id, report_id, effective_uncertainty_meters, category_compatible,
      image_comparison_result, evidence_trust_state, heuristic_score, score_components,
      algorithm_version, threshold_config_version, decision, decision_reason
    )
    VALUES (
      v_run_id, v_report.id, v_uncertainty_m, false, 'not_compared',
      coalesce(v_img.fingerprint_trust_state, 'client_unverified'), 0.00, '{}'::jsonb,
      v_cfg.algorithm_version, v_cfg.threshold_config_version,
      'matching_failed', 'Report or evidence image is missing or rejected and excluded from canonical matching.'
    );
    UPDATE public.hazard_reports SET matching_status = 'matching_failed', matching_evaluated_at = v_now, matching_algorithm_version = v_cfg.algorithm_version, updated_at = v_now WHERE id = v_report.id;
    RETURN QUERY SELECT v_report.id, 'matching_failed'::text, 'matching_failed'::text, NULL::uuid, v_run_id;
    RETURN;
  END IF;

  v_trust_state := v_img.fingerprint_trust_state;
  v_active_algo := coalesce(v_img.perceptual_hash_algorithm, 'dhash_v1');
  IF v_trust_state = 'server_verified' THEN
    v_active_sha := coalesce(v_img.server_sha256_checksum, v_img.sha256_checksum);
    v_active_dhash := coalesce(v_img.server_perceptual_hash, v_img.perceptual_hash);
  ELSE
    v_active_sha := v_img.sha256_checksum;
    v_active_dhash := v_img.perceptual_hash;
  END IF;

  FOR v_cand_row IN
    SELECT
      other_hr.id AS other_report_id,
      other_hr.reporter_id AS other_reporter_id,
      other_hr.hazard_id AS other_hazard_id,
      extensions.ST_Distance(v_report.reported_location, other_hr.reported_location) AS distance_meters,
      (coalesce(other_ri.server_sha256_checksum, other_ri.sha256_checksum) = v_active_sha) AS exact_sha_match,
      CASE
        WHEN coalesce(other_ri.perceptual_hash_algorithm, 'dhash_v1') = v_active_algo
        THEN app_internal.hex64_hamming_distance(v_active_dhash, coalesce(other_ri.server_perceptual_hash, other_ri.perceptual_hash))
        ELSE NULL::integer
      END AS dhash_dist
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
          coalesce(other_ri.perceptual_hash_algorithm, 'dhash_v1') = v_active_algo
          AND v_active_dhash ~ '^[0-9a-f]{16}$'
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
        v_distant_reuse := true; v_reuse_distance_m := v_cand_row.distance_meters;
        v_reuse_dhash_dist := v_cand_row.dhash_dist; v_reuse_same_sha := v_cand_row.exact_sha_match;
        v_reuse_other_hazard := app_internal.resolve_canonical_hazard_id(v_cand_row.other_hazard_id);
        EXIT;
      ELSIF v_cand_row.exact_sha_match OR (v_cand_row.other_reporter_id = v_report.reporter_id) THEN
        v_local_reuse := true;
        v_reuse_distance_m := coalesce(v_reuse_distance_m, v_cand_row.distance_meters);
        v_reuse_dhash_dist := coalesce(v_reuse_dhash_dist, v_cand_row.dhash_dist);
        v_reuse_same_sha := v_reuse_same_sha OR v_cand_row.exact_sha_match;
        v_reuse_other_hazard := coalesce(v_reuse_other_hazard, app_internal.resolve_canonical_hazard_id(v_cand_row.other_hazard_id));
      END IF;
    END IF;
  END LOOP;

  IF v_distant_reuse THEN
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
      v_reuse_dhash_dist, v_trust_state, true, true, 0.00,
      jsonb_build_object('reuse_distance_m', round(v_reuse_distance_m::numeric, 2), 'exact_sha_match', v_reuse_same_sha),
      v_cfg.algorithm_version, v_cfg.threshold_config_version, 'possible_evidence_reuse',
      'Identical or near-identical photograph matched a distant observation (> 100 m); retained for location consistency review.'
    );
    UPDATE public.hazard_reports SET matching_status = 'pending_matching_review', matching_evaluated_at = v_now, matching_algorithm_version = v_cfg.algorithm_version, updated_at = v_now WHERE id = v_report.id;
    RETURN QUERY SELECT v_report.id, 'pending_matching_review'::text, 'possible_evidence_reuse'::text, NULL::uuid, v_run_id;
    RETURN;
  END IF;

  SELECT app_internal.resolve_canonical_hazard_id(h.id) AS resolved_id, extensions.ST_Distance(h.location, v_report.reported_location) AS dist_m
  INTO v_recurrence_hazard, v_recurrence_dist_m
  FROM public.hazards h
  WHERE h.category_id = v_report.category_id AND h.moderation_status <> 'rejected'
    AND h.lifecycle_status IN ('repair_verified', 'repair_reported', 'awaiting_verification')
    AND (h.pilot_area_id IS NULL OR v_report.pilot_area_id IS NULL OR h.pilot_area_id = v_report.pilot_area_id)
    AND extensions.ST_DWithin(h.location, v_report.reported_location, v_cfg.recurrence_radius_meters)
  ORDER BY extensions.ST_Distance(h.location, v_report.reported_location) ASC LIMIT 1;

  IF v_recurrence_hazard IS NOT NULL THEN
    INSERT INTO app_internal.duplicate_match_evaluations (
      evaluation_run_id, report_id, candidate_hazard_id, resolved_canonical_hazard_id,
      geographic_distance_meters, effective_uncertainty_meters, category_compatible,
      image_comparison_result, dhash_hamming_distance, evidence_trust_state,
      evidence_reuse_detected, location_inconsistency_detected, heuristic_score,
      score_components, algorithm_version, threshold_config_version, decision, decision_reason
    )
    VALUES (
      v_run_id, v_report.id, v_recurrence_hazard, v_recurrence_hazard, v_recurrence_dist_m, v_uncertainty_m, true,
      CASE WHEN v_trust_state = 'server_verified' THEN 'not_compared' ELSE 'client_unverified_only' END,
      NULL, v_trust_state, v_local_reuse, false, 0.00,
      jsonb_build_object('recurrence_distance_m', round(v_recurrence_dist_m::numeric, 2)),
      v_cfg.algorithm_version, v_cfg.threshold_config_version, 'possible_recurrence',
      'Observation sits near a previously repaired hazard; flagged as possible recurrence without altering existing repair history.'
    );
    UPDATE public.hazard_reports SET matching_status = 'possible_recurrence', matching_evaluated_at = v_now, matching_algorithm_version = v_cfg.algorithm_version, updated_at = v_now WHERE id = v_report.id;
    RETURN QUERY SELECT v_report.id, 'possible_recurrence'::text, 'possible_recurrence'::text, NULL::uuid, v_run_id;
    RETURN;
  END IF;

  v_search_radius_m := least(v_cfg.max_search_radius_meters, greatest(v_cfg.base_search_radius_meters, v_cfg.base_search_radius_meters + v_uncertainty_m * 0.5));
  v_score_gps := CASE
    WHEN v_uncertainty_m <= 10.0 THEN 15.00
    WHEN v_uncertainty_m <= 25.0 THEN 10.00
    WHEN v_uncertainty_m <= v_cfg.max_auto_link_uncertainty_meters THEN 5.00
    ELSE 0.00
  END;

  FOR v_cand_row IN
    WITH raw_nearby AS (
      SELECT h_raw.id, app_internal.resolve_canonical_hazard_id(h_raw.id) AS resolved_id
      FROM public.hazards h_raw
      WHERE h_raw.category_id = v_report.category_id AND h_raw.moderation_status <> 'rejected'
        AND h_raw.lifecycle_status IN ('reported', 'verified_active', 'reopened', 'stale')
        AND (h_raw.pilot_area_id IS NULL OR v_report.pilot_area_id IS NULL OR h_raw.pilot_area_id = v_report.pilot_area_id)
        AND h_raw.last_observed_at >= (v_now - make_interval(days => v_cfg.max_candidate_age_days))
        AND extensions.ST_DWithin(h_raw.location, v_report.reported_location, v_search_radius_m)
      ORDER BY extensions.ST_Distance(h_raw.location, v_report.reported_location) ASC
      LIMIT v_cfg.max_candidates_evaluated
    )
    SELECT DISTINCT ON (rn.resolved_id)
      rn.resolved_id, h.lifecycle_status, h.last_observed_at,
      extensions.ST_Distance(h.location, v_report.reported_location) AS distance_m
    FROM raw_nearby rn
    JOIN public.hazards h ON h.id = rn.resolved_id
    WHERE h.moderation_status <> 'rejected'
      AND h.lifecycle_status IN ('reported', 'verified_active', 'reopened', 'stale')
    ORDER BY rn.resolved_id, extensions.ST_Distance(h.location, v_report.reported_location) ASC
  LOOP
    v_cand_count := v_cand_count + 1;
    v_cand_sha := NULL; v_cand_dhash := NULL; v_cand_algo := 'dhash_v1'; v_cand_trust := 'client_unverified';

    SELECT
      CASE WHEN ri.fingerprint_trust_state = 'server_verified' THEN coalesce(ri.server_sha256_checksum, ri.sha256_checksum) ELSE ri.sha256_checksum END,
      CASE WHEN ri.fingerprint_trust_state = 'server_verified' THEN coalesce(ri.server_perceptual_hash, ri.perceptual_hash) ELSE ri.perceptual_hash END,
      coalesce(ri.perceptual_hash_algorithm, 'dhash_v1'),
      ri.fingerprint_trust_state
    INTO v_cand_sha, v_cand_dhash, v_cand_algo, v_cand_trust
    FROM public.hazard_reports hr_c
    JOIN public.report_images ri ON ri.report_id = hr_c.id AND ri.evidence_role = 'hazard_report'
    WHERE hr_c.hazard_id = v_cand_row.resolved_id AND hr_c.submission_state = 'submitted' AND hr_c.moderation_state <> 'rejected'
      AND ri.validation_status NOT IN ('rejected_format', 'rejected_policy') AND ri.privacy_status <> 'rejected_privacy'
    ORDER BY (ri.fingerprint_trust_state = 'server_verified') DESC, hr_c.submitted_at ASC LIMIT 1;

    v_score_dist := round((40.0 * greatest(0.0, 1.0 - (v_cand_row.distance_m / 40.0)))::numeric, 2);
    v_age_days := greatest(0.0, extract(epoch FROM (v_now - v_cand_row.last_observed_at)) / 86400.0);
    v_score_fresh := CASE WHEN v_age_days <= 7.0 THEN 15.00 WHEN v_age_days <= 30.0 THEN 11.00 WHEN v_age_days <= 90.0 THEN 6.00 ELSE 2.00 END;

    v_sha_match := (v_cand_sha IS NOT NULL AND v_active_sha IS NOT NULL AND v_cand_sha = v_active_sha);
    v_dhash_dist := CASE WHEN v_cand_algo = v_active_algo THEN app_internal.hex64_hamming_distance(v_active_dhash, v_cand_dhash) ELSE NULL::integer END;

    IF v_trust_state = 'server_verified' AND v_cand_trust = 'server_verified' THEN
      IF v_sha_match THEN
        v_img_cmp := 'exact_sha256_match'; v_score_visual := 0.00;
      ELSIF v_cand_algo <> v_active_algo THEN
        v_img_cmp := 'not_compared'; v_score_visual := 0.00;
      ELSIF v_dhash_dist IS NOT NULL AND v_dhash_dist <= 4 THEN
        v_img_cmp := 'perceptual_near_match'; v_score_visual := 30.00;
      ELSIF v_dhash_dist IS NOT NULL AND v_dhash_dist <= v_cfg.max_dhash_near_match_bits THEN
        v_img_cmp := 'perceptual_near_match'; v_score_visual := 24.00;
      ELSIF v_dhash_dist IS NOT NULL AND v_dhash_dist <= 14 THEN
        v_img_cmp := 'perceptual_different'; v_score_visual := 10.00;
      ELSIF v_dhash_dist IS NOT NULL THEN
        v_img_cmp := 'perceptual_different'; v_score_visual := 0.00;
      ELSE
        v_img_cmp := 'not_compared'; v_score_visual := 0.00;
      END IF;
    ELSE
      v_img_cmp := 'client_unverified_only'; v_score_visual := 0.00;
    END IF;

    v_total_score := least(100.00, v_score_dist + v_score_gps + v_score_visual + v_score_fresh);

    INSERT INTO app_internal.duplicate_match_evaluations (
      evaluation_run_id, report_id, candidate_hazard_id, resolved_canonical_hazard_id,
      geographic_distance_meters, effective_uncertainty_meters, category_compatible,
      image_comparison_result, dhash_hamming_distance, evidence_trust_state,
      evidence_reuse_detected, location_inconsistency_detected, heuristic_score,
      score_components, algorithm_version, threshold_config_version, decision, decision_reason
    )
    VALUES (
      v_run_id, v_report.id, v_cand_row.resolved_id, v_cand_row.resolved_id,
      v_cand_row.distance_m, v_uncertainty_m, true,
      v_img_cmp, v_dhash_dist, v_trust_state, (v_sha_match OR v_local_reuse), false, v_total_score,
      jsonb_build_object(
        'distance_score', v_score_dist, 'gps_confidence_score', v_score_gps,
        'visual_score', v_score_visual, 'freshness_score', v_score_fresh,
        'source_algo', v_active_algo, 'candidate_algo', v_cand_algo,
        'heuristic_disclaimer', 'Explainable Phase 7/11 heuristic score; not a probability.'
      ),
      v_cfg.algorithm_version, v_cfg.threshold_config_version, 'ambiguous_candidate',
      'Candidate scored; awaiting final leader evaluation.'
    );

    IF v_top1_score IS NULL OR v_total_score > v_top1_score THEN
      v_top2_score := v_top1_score;
      v_top1_score := v_total_score; v_top1_hazard := v_cand_row.resolved_id;
      v_top1_dist := v_cand_row.distance_m; v_top1_lifecycle := v_cand_row.lifecycle_status;
      v_top1_dhash_dist := v_dhash_dist; v_top1_exact_sha := v_sha_match; v_top1_cand_trust := v_cand_trust;
    ELSIF v_top2_score IS NULL OR v_total_score > v_top2_score THEN
      v_top2_score := v_total_score;
    END IF;
  END LOOP;

  IF v_cand_count = 0 THEN
    IF v_local_reuse AND v_reuse_same_sha THEN
      UPDATE public.hazard_reports SET matching_status = 'pending_matching_review', matching_evaluated_at = v_now, matching_algorithm_version = v_cfg.algorithm_version, updated_at = v_now WHERE id = v_report.id;
      RETURN QUERY SELECT v_report.id, 'pending_matching_review'::text, 'possible_evidence_reuse'::text, NULL::uuid, v_run_id;
      RETURN;
    END IF;

    INSERT INTO public.hazards (
      category_id, pilot_area_id, latitude, longitude, location, location_accuracy_meters,
      lifecycle_status, moderation_status, estimated_severity, severity_uncertainty,
      evidence_confidence, confidence_status, independent_confirmation_count, report_count,
      first_observed_at, last_observed_at
    )
    VALUES (
      v_report.category_id, v_report.pilot_area_id,
      v_report.reported_latitude, v_report.reported_longitude, v_report.reported_location, v_uncertainty_m,
      'reported'::public.hazard_lifecycle_status, 'pending_review'::public.moderation_publication_status,
      NULL, 'unassessed', NULL, 'unassessed', 0, 1, v_now, v_now
    )
    RETURNING id INTO v_new_hazard_id;

    v_assigned_hazard := v_new_hazard_id; v_decision := 'no_suitable_candidate'; v_final_status := 'candidate_created';
    v_reason := 'No nearby compatible canonical hazard existed; created a private canonical hazard candidate.';

    INSERT INTO public.hazard_events (
      hazard_id, event_type, new_lifecycle_status, actor_role_snapshot, related_report_id, summary_code, occurred_at
    )
    VALUES (
      v_new_hazard_id, 'hazard_created'::public.hazard_event_type, 'reported'::public.hazard_lifecycle_status,
      'system', v_report.id, 'phase7_private_candidate_created', v_now
    );

    INSERT INTO app_internal.hazard_report_links (
      report_id, previous_hazard_id, new_hazard_id, action_type, reason, actor_role, algorithm_version, evaluation_run_id
    )
    VALUES (v_report.id, v_report.hazard_id, v_new_hazard_id, 'initial_candidate', v_reason, 'system', v_cfg.algorithm_version, v_run_id);

    INSERT INTO app_internal.duplicate_match_evaluations (
      evaluation_run_id, report_id, resolved_canonical_hazard_id, effective_uncertainty_meters,
      category_compatible, image_comparison_result, evidence_trust_state, heuristic_score,
      score_components, algorithm_version, threshold_config_version, decision, decision_reason
    )
    VALUES (
      v_run_id, v_report.id, v_new_hazard_id, v_uncertainty_m, true, 'not_compared', v_trust_state, 0.00,
      jsonb_build_object('gps_confidence_score', v_score_gps),
      v_cfg.algorithm_version, v_cfg.threshold_config_version, v_decision, v_reason
    );
  ELSIF NOT v_local_reuse
        AND NOT v_top1_exact_sha
        AND v_trust_state = 'server_verified'
        AND v_top1_cand_trust = 'server_verified'
        AND v_uncertainty_m <= v_cfg.max_auto_link_uncertainty_meters
        AND v_top1_dist <= v_cfg.max_auto_link_distance_meters
        AND v_top1_score >= v_cfg.strong_match_min_score
        AND (v_top1_dhash_dist IS NOT NULL AND v_top1_dhash_dist <= v_cfg.max_dhash_near_match_bits)
        AND (v_top2_score IS NULL OR (v_top1_score - v_top2_score) >= v_cfg.min_leader_margin) THEN
    v_assigned_hazard := v_top1_hazard; v_decision := 'strong_match'; v_final_status := 'linked_existing';
    v_reason := 'Conservative spatial, category, GPS uncertainty, single-leader margin, and server-verified perceptual match thresholds passed.';

    UPDATE public.hazards SET report_count = report_count + 1, last_observed_at = greatest(last_observed_at, v_now), updated_at = v_now WHERE id = v_top1_hazard;
    INSERT INTO app_internal.hazard_report_links (
      report_id, previous_hazard_id, new_hazard_id, action_type, reason, actor_role, algorithm_version, evaluation_run_id
    )
    VALUES (v_report.id, v_report.hazard_id, v_top1_hazard, 'auto_linked', v_reason, 'system', v_cfg.algorithm_version, v_run_id);
  ELSIF v_top1_dist > v_cfg.ambiguity_zone_distance_meters AND v_top1_score < v_cfg.ambiguous_min_score THEN
    INSERT INTO public.hazards (
      category_id, pilot_area_id, latitude, longitude, location, location_accuracy_meters,
      lifecycle_status, moderation_status, estimated_severity, severity_uncertainty,
      evidence_confidence, confidence_status, independent_confirmation_count, report_count,
      first_observed_at, last_observed_at
    )
    VALUES (
      v_report.category_id, v_report.pilot_area_id, v_report.reported_latitude, v_report.reported_longitude, v_report.reported_location,
      v_uncertainty_m, 'reported'::public.hazard_lifecycle_status, 'pending_review'::public.moderation_publication_status,
      NULL, 'unassessed', NULL, 'unassessed', 0, 1, v_now, v_now
    )
    RETURNING id INTO v_new_hazard_id;

    v_assigned_hazard := v_new_hazard_id; v_decision := 'no_suitable_candidate'; v_final_status := 'candidate_created';
    v_reason := 'Nearby candidates fell below ambiguity score and distance bounds; created a separate private canonical candidate.';

    INSERT INTO public.hazard_events (
      hazard_id, event_type, new_lifecycle_status, actor_role_snapshot, related_report_id, summary_code, occurred_at
    )
    VALUES (v_new_hazard_id, 'hazard_created'::public.hazard_event_type, 'reported'::public.hazard_lifecycle_status, 'system', v_report.id, 'phase7_separate_candidate_created', v_now);

    INSERT INTO app_internal.hazard_report_links (
      report_id, previous_hazard_id, new_hazard_id, action_type, reason, actor_role, algorithm_version, evaluation_run_id
    )
    VALUES (v_report.id, v_report.hazard_id, v_new_hazard_id, 'initial_candidate', v_reason, 'system', v_cfg.algorithm_version, v_run_id);
  ELSE
    v_decision := 'ambiguous_candidate'; v_final_status := 'pending_matching_review';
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

  IF v_cand_count > 0 THEN
    UPDATE app_internal.duplicate_match_evaluations SET decision = v_decision, decision_reason = v_reason
    WHERE id = (SELECT e.id FROM app_internal.duplicate_match_evaluations e WHERE e.evaluation_run_id = v_run_id AND e.candidate_hazard_id = v_top1_hazard LIMIT 1);
  END IF;

  UPDATE public.hazard_reports
  SET hazard_id = coalesce(v_assigned_hazard, hazard_id), matching_status = v_final_status,
      matching_evaluated_at = v_now, matching_algorithm_version = v_cfg.algorithm_version, updated_at = v_now
  WHERE id = v_report.id;

  RETURN QUERY SELECT v_report.id, v_final_status, v_decision, v_assigned_hazard, v_run_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_manage_staff_role(
  p_target_user_id uuid,
  p_role public.app_role,
  p_operation text,
  p_reason text
)
RETURNS TABLE (
  target_user_id uuid,
  role public.app_role,
  operation text,
  active_roles text[],
  moderation_action_id uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, app_internal
AS $$
#variable_conflict use_column
DECLARE
  v_staff record;
  v_now timestamptz := timezone('utc', now());
  v_reason text := btrim(coalesce(p_reason, ''));
  v_user_exists boolean := false;
  v_mod_action_id uuid;
  v_roles text[];
BEGIN
  -- Strictly administrator-only with 30-minute recent authentication gate
  SELECT * INTO v_staff FROM app_internal.assert_staff_authorized(ARRAY['administrator'::public.app_role], 1800);

  IF p_target_user_id IS NULL THEN
    RAISE EXCEPTION 'Target user ID is required.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_role NOT IN ('citizen'::public.app_role, 'moderator'::public.app_role, 'administrator'::public.app_role) THEN
    RAISE EXCEPTION 'Invalid application role.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_operation NOT IN ('grant', 'revoke') THEN
    RAISE EXCEPTION 'Operation must be grant or revoke.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF char_length(v_reason) < 3 OR char_length(v_reason) > 500 THEN
    RAISE EXCEPTION 'Role assignment reason must be between 3 and 500 characters.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_target_user_id = v_staff.actor_user_id AND p_operation = 'revoke' AND p_role = 'administrator'::public.app_role THEN
    RAISE EXCEPTION 'Administrators cannot revoke their own administrator role.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM auth.users au
    WHERE au.id = p_target_user_id AND au.email_confirmed_at IS NOT NULL AND au.deleted_at IS NULL
  ) INTO v_user_exists;
  IF NOT v_user_exists THEN
    RAISE EXCEPTION 'Target user must exist with a confirmed, active account.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('roadsense_admin_role_guard'));

  IF p_operation = 'grant' THEN
    INSERT INTO public.user_roles (user_id, role, assigned_by, assignment_reason, assigned_at)
    VALUES (p_target_user_id, p_role, v_staff.actor_user_id, v_reason, v_now)
    ON CONFLICT (user_id, role) WHERE revoked_at IS NULL DO NOTHING;

    INSERT INTO public.moderation_actions (
      actor_user_id, actor_role, target_type, target_id, action_type, reason, previous_state, resulting_state
    )
    VALUES (
      v_staff.actor_user_id, v_staff.actor_role, 'user_account'::public.moderation_target_type, p_target_user_id,
      'grant_role', v_reason, 'role_update', p_role::text
    )
    RETURNING id INTO v_mod_action_id;
  ELSE
    UPDATE public.user_roles
    SET revoked_at = v_now
    WHERE user_id = p_target_user_id AND role = p_role AND revoked_at IS NULL;

    INSERT INTO public.moderation_actions (
      actor_user_id, actor_role, target_type, target_id, action_type, reason, previous_state, resulting_state
    )
    VALUES (
      v_staff.actor_user_id, v_staff.actor_role, 'user_account'::public.moderation_target_type, p_target_user_id,
      'revoke_role', v_reason, p_role::text, 'revoked'
    )
    RETURNING id INTO v_mod_action_id;
  END IF;

  SELECT coalesce(array_agg(ur.role::text ORDER BY ur.role::text), ARRAY[]::text[]) INTO v_roles
  FROM public.user_roles ur WHERE ur.user_id = p_target_user_id AND ur.revoked_at IS NULL;

  RETURN QUERY SELECT p_target_user_id, p_role, p_operation, v_roles, v_mod_action_id;
END;
$$;
