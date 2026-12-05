-- Migration 22 (Phase 10 hotfix): Fix v_hazard %ROWTYPE assignment in
-- app_internal.compare_and_assess_repair_claim() by querying hazard_categories.code cleanly.

CREATE OR REPLACE FUNCTION app_internal.compare_and_assess_repair_claim(p_repair_claim_id uuid)
RETURNS TABLE (
  repair_claim_id uuid,
  evidence_assessment_status text,
  evidence_assessment_reasons text[],
  moderation_queued boolean
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions, app_internal
AS $$
DECLARE
  v_now timestamptz := timezone('utc', now());
  v_claim public.repair_claims%ROWTYPE;
  v_hazard public.hazards%ROWTYPE;
  v_cat_code text := NULL;
  v_after public.report_images%ROWTYPE;
  v_before public.report_images%ROWTYPE;
  v_has_after boolean := false;
  v_has_before boolean := false;
  v_after_sha text := NULL;
  v_after_dhash text := NULL;
  v_before_sha text := NULL;
  v_before_dhash text := NULL;
  v_before_after_dist integer := NULL;
  v_distance_meters double precision := NULL;
  v_within_prox boolean := NULL;
  v_same_before_reuse boolean := false;
  v_external_sha_reuse boolean := false;
  v_external_dhash_near boolean := false;
  v_reasons text[] := ARRAY[]::text[];
  v_status text := 'pending_processing';
  v_needs_mod boolean := false;
  v_mod_prio text := 'normal';
  v_comparison jsonb;
BEGIN
  SELECT * INTO v_claim
  FROM public.repair_claims rc
  WHERE rc.id = p_repair_claim_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Repair claim % not found for assessment.', p_repair_claim_id
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT * INTO v_hazard
  FROM public.hazards h
  WHERE h.id = v_claim.hazard_id;

  SELECT hc.code INTO v_cat_code
  FROM public.hazard_categories hc
  WHERE hc.id = v_hazard.category_id;

  SELECT * INTO v_after
  FROM public.report_images ri
  WHERE ri.id = v_claim.after_image_id
     OR (ri.repair_claim_id = v_claim.id AND ri.evidence_role = 'repair_after')
  ORDER BY (ri.id = v_claim.after_image_id) DESC
  LIMIT 1;
  v_has_after := FOUND;

  IF v_claim.before_image_id IS NOT NULL THEN
    SELECT * INTO v_before FROM public.report_images ri WHERE ri.id = v_claim.before_image_id;
    v_has_before := FOUND;
  END IF;

  IF NOT v_has_before THEN
    SELECT ri.* INTO v_before
    FROM public.hazard_reports hr
    JOIN public.report_images ri
      ON ri.report_id = hr.id
     AND ri.evidence_role = 'hazard_report'
    WHERE hr.hazard_id = v_claim.hazard_id
      AND hr.submission_state = 'submitted'
    ORDER BY (ri.fingerprint_trust_state = 'server_verified') DESC, hr.submitted_at DESC NULLS LAST
    LIMIT 1;
    v_has_before := FOUND;
  END IF;

  IF v_claim.observed_location IS NOT NULL AND v_hazard.location IS NOT NULL THEN
    v_distance_meters := round(extensions.ST_Distance(v_claim.observed_location, v_hazard.location)::numeric, 2)::double precision;
    v_within_prox := (v_distance_meters <= 60.0);
    IF NOT v_within_prox THEN
      v_reasons := array_append(v_reasons, 'location_far_from_hazard');
    END IF;
  END IF;

  IF v_has_after THEN
    v_after_sha := coalesce(v_after.server_sha256_checksum, v_after.sha256_checksum);
    v_after_dhash := coalesce(v_after.server_perceptual_hash, v_after.perceptual_hash);

    IF coalesce(v_after.exif_metadata_detected, false) THEN
      v_reasons := array_append(v_reasons, 'exif_metadata_present');
    END IF;
    IF coalesce(v_after.exif_gps_detected, false) THEN
      v_reasons := array_append(v_reasons, 'exif_gps_present');
    END IF;
    IF v_after.server_decoded_width_px IS NOT NULL AND v_after.width_px IS NOT NULL
       AND (abs(v_after.server_decoded_width_px - v_after.width_px) > 2
            OR abs(v_after.server_decoded_height_px - v_after.height_px) > 2) THEN
      v_reasons := array_append(v_reasons, 'client_dimensions_mismatch');
    END IF;

    IF v_has_before THEN
      v_before_sha := coalesce(v_before.server_sha256_checksum, v_before.sha256_checksum);
      v_before_dhash := coalesce(v_before.server_perceptual_hash, v_before.perceptual_hash);

      IF v_before_dhash ~ '^[0-9a-f]{16}$' AND v_after_dhash ~ '^[0-9a-f]{16}$' THEN
        v_before_after_dist := app_internal.hex64_hamming_distance(v_before_dhash, v_after_dhash);
      END IF;

      IF (v_before_sha IS NOT NULL AND v_after_sha = v_before_sha)
         OR (v_before_after_dist IS NOT NULL AND v_before_after_dist <= 2) THEN
        v_same_before_reuse := true;
        v_reasons := array_append(v_reasons, 'possible_before_photo_reuse');
      END IF;
    END IF;

    SELECT EXISTS (
      SELECT 1
      FROM public.report_images other_ri
      LEFT JOIN public.hazard_reports other_hr ON other_hr.id = other_ri.report_id
      LEFT JOIN public.repair_claims other_rc ON other_rc.id = other_ri.repair_claim_id
      WHERE other_ri.id <> v_after.id
        AND coalesce(other_ri.server_sha256_checksum, other_ri.sha256_checksum) = v_after_sha
        AND coalesce(other_hr.submission_state, other_rc.submission_state) = 'submitted'
    ) INTO v_external_sha_reuse;

    IF v_external_sha_reuse AND NOT v_same_before_reuse THEN
      v_reasons := array_append(v_reasons, 'duplicate_evidence_reuse_detected');
    END IF;

    IF v_after_dhash ~ '^[0-9a-f]{16}$' THEN
      SELECT EXISTS (
        SELECT 1
        FROM public.report_images other_ri
        LEFT JOIN public.hazard_reports other_hr ON other_hr.id = other_ri.report_id
        LEFT JOIN public.repair_claims other_rc ON other_rc.id = other_ri.repair_claim_id
        WHERE other_ri.id <> v_after.id
          AND other_ri.repair_claim_id IS DISTINCT FROM v_claim.id
          AND coalesce(other_hr.submission_state, other_rc.submission_state) = 'submitted'
          AND coalesce(other_ri.server_perceptual_hash, other_ri.perceptual_hash) ~ '^[0-9a-f]{16}$'
          AND (
            substr(coalesce(other_ri.server_perceptual_hash, other_ri.perceptual_hash), 1, 4) = substr(v_after_dhash, 1, 4)
            OR substr(coalesce(other_ri.server_perceptual_hash, other_ri.perceptual_hash), 5, 4) = substr(v_after_dhash, 5, 4)
            OR substr(coalesce(other_ri.server_perceptual_hash, other_ri.perceptual_hash), 9, 4) = substr(v_after_dhash, 9, 4)
            OR substr(coalesce(other_ri.server_perceptual_hash, other_ri.perceptual_hash), 13, 4) = substr(v_after_dhash, 13, 4)
          )
          AND app_internal.hex64_hamming_distance(
            coalesce(other_ri.server_perceptual_hash, other_ri.perceptual_hash),
            v_after_dhash
          ) <= 4
          AND coalesce(other_hr.hazard_id, other_rc.hazard_id) IS DISTINCT FROM v_claim.hazard_id
      ) INTO v_external_dhash_near;

      IF v_external_dhash_near THEN
        v_reasons := array_append(v_reasons, 'cross_hazard_near_identical_image');
      END IF;
    END IF;
  END IF;

  IF NOT v_has_after OR v_after.validation_status IN ('rejected_format', 'rejected_policy')
     OR v_claim.evidence_processing_status = 'rejected' THEN
    v_reasons := array_append(v_reasons, 'invalid_image_binary');
    v_status := 'technically_invalid';
    v_needs_mod := true;
    v_mod_prio := 'high';
  ELSIF v_claim.evidence_processing_status = 'failed' THEN
    v_reasons := array_append(v_reasons, 'fingerprint_processing_failed');
    v_status := 'processing_failed';
    v_needs_mod := true;
    v_mod_prio := 'normal';
  ELSIF v_after.validation_status = 'pending' OR v_after.fingerprint_trust_state = 'client_unverified' THEN
    v_reasons := array_append(v_reasons, 'fingerprint_pending');
    v_status := 'pending_processing';
  ELSE
    IF v_after.fingerprint_trust_state = 'mismatch_flagged' THEN
      v_reasons := array_append(v_reasons, 'fingerprint_mismatch');
    END IF;

    IF 'fingerprint_mismatch' = ANY(v_reasons)
       OR 'location_far_from_hazard' = ANY(v_reasons)
       OR 'possible_before_photo_reuse' = ANY(v_reasons)
       OR 'duplicate_evidence_reuse_detected' = ANY(v_reasons)
       OR 'cross_hazard_near_identical_image' = ANY(v_reasons)
       OR 'exif_metadata_present' = ANY(v_reasons)
       OR 'client_dimensions_mismatch' = ANY(v_reasons) THEN
      v_status := 'review_required';
      v_needs_mod := true;
      v_mod_prio := CASE
        WHEN 'fingerprint_mismatch' = ANY(v_reasons)
          OR 'possible_before_photo_reuse' = ANY(v_reasons)
          OR 'duplicate_evidence_reuse_detected' = ANY(v_reasons)
        THEN 'high'
        ELSE 'normal'
      END;
    ELSE
      v_reasons := array_append(v_reasons, 'evidence_validated');
      v_status := 'evidence_validated';
    END IF;
  END IF;

  v_comparison := jsonb_build_object(
    'comparison_version', 'deterministic_v1',
    'hazard_category_code', v_cat_code,
    'has_before_reference', v_has_before,
    'has_after_evidence', v_has_after,
    'distance_from_hazard_meters', v_distance_meters,
    'within_proximity_threshold', v_within_prox,
    'before_after_dhash_hamming', v_before_after_dist,
    'possible_before_photo_reuse', v_same_before_reuse,
    'external_sha_reuse_detected', v_external_sha_reuse,
    'external_near_image_match', v_external_dhash_near,
    'after_fingerprint_trust_state', CASE WHEN v_has_after THEN v_after.fingerprint_trust_state ELSE 'missing' END,
    'assessed_at', v_now
  );

  SELECT coalesce(array_agg(DISTINCT r ORDER BY r), ARRAY[]::text[]) INTO v_reasons FROM unnest(v_reasons) AS r;

  UPDATE public.repair_claims
  SET
    before_image_id = coalesce(before_image_id, CASE WHEN v_has_before THEN v_before.id ELSE NULL END),
    evidence_assessment_status = v_status,
    evidence_assessment_reasons = v_reasons,
    evidence_assessed_at = v_now,
    before_after_comparison = v_comparison,
    review_state = CASE
      WHEN v_status = 'technically_invalid' AND review_state = 'pending_verification'
        THEN 'disputed'::public.repair_claim_review_state
      WHEN v_status = 'review_required' AND review_state = 'pending_verification'
        AND ('possible_before_photo_reuse' = ANY(v_reasons) OR 'fingerprint_mismatch' = ANY(v_reasons) OR 'duplicate_evidence_reuse_detected' = ANY(v_reasons))
        THEN 'under_review'::public.repair_claim_review_state
      ELSE review_state
    END,
    updated_at = v_now
  WHERE id = v_claim.id;

  IF v_needs_mod AND v_claim.submission_state = 'submitted' THEN
    PERFORM app_internal.enqueue_moderation_review(
      'repair_claim'::public.moderation_target_type,
      v_claim.id,
      NULL,
      v_claim.hazard_id,
      v_mod_prio,
      v_reasons,
      'Repair claim evidence assessment status: ' || v_status || '.',
      v_claim.evidence_processing_status::text
    );
  END IF;

  RETURN QUERY SELECT v_claim.id, v_status, v_reasons, v_needs_mod;
END;
$$;

REVOKE ALL ON FUNCTION app_internal.compare_and_assess_repair_claim(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_internal.compare_and_assess_repair_claim(uuid) TO service_role;
