-- Migration 25 (Phase 11): service_role PostgREST wrappers for hosted Edge Functions
-- (redact-evidence-image, public-hazard-photo) and safe legacy dhash_v1 -> dhash_v2 queue upgrade.

CREATE OR REPLACE FUNCTION public.worker_get_image_for_redaction(p_image_id uuid)
RETURNS TABLE (
  image_id uuid,
  storage_bucket text,
  storage_object_path text,
  mime_type text,
  file_size_bytes bigint,
  expected_sha256 text,
  validation_status public.image_validation_status,
  privacy_status public.image_privacy_status
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    ri.id,
    ri.storage_bucket,
    ri.storage_object_path,
    ri.mime_type,
    ri.file_size_bytes,
    coalesce(ri.server_sha256_checksum, ri.sha256_checksum) AS expected_sha256,
    ri.validation_status,
    ri.privacy_status
  FROM public.report_images ri
  WHERE ri.id = p_image_id
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.worker_register_redaction_derivative(
  p_image_id uuid,
  p_actor_user_id uuid,
  p_actor_role public.app_role,
  p_storage_object_path text,
  p_mime_type text,
  p_file_size_bytes bigint,
  p_width_px integer,
  p_height_px integer,
  p_derivative_sha256 text,
  p_source_sha256 text,
  p_redaction_regions jsonb,
  p_exif_verified_stripped boolean
)
RETURNS TABLE (
  derivative_id uuid,
  image_id uuid,
  derivative_version integer,
  approval_state text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
BEGIN
  RETURN QUERY
  SELECT *
  FROM app_internal.register_redaction_derivative(
    p_image_id,
    p_actor_user_id,
    p_actor_role,
    p_storage_object_path,
    p_mime_type,
    p_file_size_bytes,
    p_width_px,
    p_height_px,
    p_derivative_sha256,
    p_source_sha256,
    p_redaction_regions,
    p_exif_verified_stripped
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.worker_resolve_approved_public_derivative(
  p_hazard_id uuid,
  p_image_id uuid
)
RETURNS TABLE (
  image_id uuid,
  derivative_id uuid,
  storage_bucket text,
  storage_object_path text,
  mime_type text,
  derivative_sha256_checksum text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
  SELECT * FROM app_internal.resolve_approved_public_derivative(p_hazard_id, p_image_id);
$$;

CREATE OR REPLACE FUNCTION app_internal.enqueue_legacy_dhash_v2_reprocessing(p_limit integer DEFAULT 20)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
DECLARE
  v_row record;
  v_enqueued integer := 0;
  v_next_ver integer;
BEGIN
  FOR v_row IN
    SELECT
      ri.id AS image_id,
      ri.report_id,
      ri.repair_claim_id,
      ri.evidence_role,
      ri.storage_bucket,
      ri.storage_object_path,
      ri.mime_type,
      ri.file_size_bytes,
      coalesce(ri.server_sha256_checksum, ri.sha256_checksum) AS expected_sha
    FROM public.report_images ri
    WHERE ri.validation_status = 'validated'::public.image_validation_status
      AND ri.storage_bucket = 'private-evidence-originals'
      AND coalesce(ri.perceptual_hash_algorithm, 'dhash_v1') = 'dhash_v1'
    ORDER BY ri.created_at ASC
    LIMIT least(greatest(coalesce(p_limit, 20), 1), 100)
  LOOP
    SELECT coalesce(max(epj.image_version), 1) + 1 INTO v_next_ver
    FROM app_internal.evidence_processing_jobs epj
    WHERE epj.image_id = v_row.image_id;

    INSERT INTO app_internal.evidence_processing_jobs (
      report_id, repair_claim_id, job_kind, image_id,
      storage_bucket, storage_object_path, expected_mime_type,
      expected_file_size_bytes, expected_sha256, image_version, status
    )
    VALUES (
      v_row.report_id,
      v_row.repair_claim_id,
      CASE WHEN v_row.repair_claim_id IS NOT NULL THEN 'repair_evidence' ELSE 'hazard_report' END,
      v_row.image_id,
      v_row.storage_bucket,
      v_row.storage_object_path,
      v_row.mime_type,
      v_row.file_size_bytes,
      v_row.expected_sha,
      v_next_ver,
      'queued'
    )
    ON CONFLICT ON CONSTRAINT uq_epj_image_version DO NOTHING;

    IF FOUND THEN
      v_enqueued := v_enqueued + 1;
    END IF;
  END LOOP;

  RETURN v_enqueued;
END;
$$;

REVOKE ALL ON FUNCTION public.worker_get_image_for_redaction(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.worker_get_image_for_redaction(uuid) TO service_role;

REVOKE ALL ON FUNCTION public.worker_register_redaction_derivative(uuid, uuid, public.app_role, text, text, bigint, integer, integer, text, text, jsonb, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.worker_register_redaction_derivative(uuid, uuid, public.app_role, text, text, bigint, integer, integer, text, text, jsonb, boolean) TO service_role;

REVOKE ALL ON FUNCTION public.worker_resolve_approved_public_derivative(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.worker_resolve_approved_public_derivative(uuid, uuid) TO service_role;

REVOKE ALL ON FUNCTION app_internal.enqueue_legacy_dhash_v2_reprocessing(integer) FROM PUBLIC, anon, authenticated;
