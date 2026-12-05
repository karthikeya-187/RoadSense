-- Phase 8: Untrusted Client AI Road Damage Analysis & Lightweight Embedding Storage
-- Preserves all Phase 3-7 constraints, RLS policies, moderation gates, and trusted server workflows.
-- Browser AI detections and embeddings are strictly client_unverified metadata and NEVER
-- verify/publish hazards, modify reputation, confirm hazards, verify repairs, or auto-merge duplicates.

CREATE TABLE public.ai_damage_analyses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id uuid NOT NULL REFERENCES public.hazard_reports(id) ON DELETE RESTRICT,
  evidence_image_id uuid NOT NULL REFERENCES public.report_images(id) ON DELETE RESTRICT,
  reporter_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  model_version text NOT NULL CHECK (char_length(btrim(model_version)) BETWEEN 3 AND 64),
  inference_backend text NOT NULL CHECK (inference_backend IN ('wasm', 'webgpu', 'server')),
  detected_classes text[] NOT NULL DEFAULT '{}'::text[],
  confidence_values numeric(5,4)[] NOT NULL DEFAULT '{}'::numeric(5,4)[],
  normalized_bounding_boxes jsonb NOT NULL DEFAULT '[]'::jsonb,
  detections jsonb NOT NULL DEFAULT '[]'::jsonb,
  detection_count integer NOT NULL DEFAULT 0 CHECK (detection_count BETWEEN 0 AND 25),
  suggested_category_id uuid NULL REFERENCES public.hazard_categories(id) ON DELETE RESTRICT,
  user_selected_final_category_id uuid NOT NULL REFERENCES public.hazard_categories(id) ON DELETE RESTRICT,
  accepted_suggestion boolean NOT NULL DEFAULT false,
  client_analysis_timestamp timestamptz NULL,
  analysis_trust_status text NOT NULL DEFAULT 'client_unverified' CHECK (
    analysis_trust_status IN ('client_unverified', 'server_verified', 'mismatch_flagged')
  ),
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  CONSTRAINT uq_ai_damage_analyses_report_id UNIQUE (report_id),
  CONSTRAINT chk_ai_damage_analyses_payload_size CHECK (
    octet_length(detections::text) <= 32768
    AND octet_length(normalized_bounding_boxes::text) <= 16384
    AND array_length(detected_classes, 1) IS NOT DISTINCT FROM NULLIF(detection_count, 0)
    AND array_length(confidence_values, 1) IS NOT DISTINCT FROM NULLIF(detection_count, 0)
  )
);

CREATE INDEX idx_ai_damage_analyses_reporter_created
  ON public.ai_damage_analyses (reporter_id, created_at DESC)
  WHERE reporter_id IS NOT NULL;

CREATE INDEX idx_ai_damage_analyses_image_id
  ON public.ai_damage_analyses (evidence_image_id);

CREATE TRIGGER trg_ai_damage_analyses_immutable_created
  BEFORE UPDATE ON public.ai_damage_analyses
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.prevent_created_at_mutation();

CREATE TRIGGER trg_ai_damage_analyses_touch_updated
  BEFORE UPDATE ON public.ai_damage_analyses
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.touch_updated_at();

CREATE TABLE public.report_image_embeddings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id uuid NOT NULL REFERENCES public.hazard_reports(id) ON DELETE RESTRICT,
  evidence_image_id uuid NOT NULL REFERENCES public.report_images(id) ON DELETE RESTRICT,
  uploader_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  embedding_model_version text NOT NULL CHECK (
    char_length(btrim(embedding_model_version)) BETWEEN 3 AND 64
  ),
  embedding_dimension integer NOT NULL CHECK (embedding_dimension = 576),
  normalization_method text NOT NULL CHECK (normalization_method = 'l2_unit'),
  embedding extensions.vector(576) NOT NULL,
  roi_source text NOT NULL CHECK (roi_source IN ('detected_hazard_crop', 'full_image_fallback')),
  roi_bbox jsonb NULL CHECK (
    roi_bbox IS NULL OR (
      jsonb_typeof(roi_bbox) = 'array'
      AND jsonb_array_length(roi_bbox) = 4
    )
  ),
  trust_status text NOT NULL DEFAULT 'client_unverified' CHECK (
    trust_status IN ('client_unverified', 'server_verified', 'mismatch_flagged')
  ),
  client_computed_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  CONSTRAINT uq_report_image_embeddings_img_ver UNIQUE (evidence_image_id, embedding_model_version)
);

CREATE INDEX idx_report_image_embeddings_version_trust
  ON public.report_image_embeddings (embedding_model_version, trust_status, created_at DESC);

CREATE INDEX idx_report_image_embeddings_report_id
  ON public.report_image_embeddings (report_id);

CREATE TRIGGER trg_report_image_embeddings_immutable_created
  BEFORE UPDATE ON public.report_image_embeddings
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.prevent_created_at_mutation();

CREATE TRIGGER trg_report_image_embeddings_touch_updated
  BEFORE UPDATE ON public.report_image_embeddings
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.touch_updated_at();

-- Strict RLS & column/table privileges: authenticated owners can SELECT their own records only;
-- zero direct INSERT/UPDATE/DELETE so trusted status fields cannot be tampered from clients.
ALTER TABLE public.ai_damage_analyses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.report_image_embeddings ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.ai_damage_analyses, public.report_image_embeddings FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.ai_damage_analyses, public.report_image_embeddings TO authenticated;
GRANT ALL ON public.ai_damage_analyses, public.report_image_embeddings TO service_role;

CREATE POLICY ai_damage_analyses_select_owner_or_mod
  ON public.ai_damage_analyses
  FOR SELECT
  TO authenticated
  USING (
    reporter_id = auth.uid()
    OR app_internal.current_user_has_any_role(ARRAY['moderator', 'administrator']::public.app_role[])
  );

CREATE POLICY report_image_embeddings_select_owner_or_mod
  ON public.report_image_embeddings
  FOR SELECT
  TO authenticated
  USING (
    uploader_id = auth.uid()
    OR app_internal.current_user_has_any_role(ARRAY['moderator', 'administrator']::public.app_role[])
  );

-- Helper: validate normalized bounding box [x1, y1, x2, y2] strictly inside [0, 1] with positive area.
CREATE OR REPLACE FUNCTION app_internal.validate_normalized_bbox(p_box jsonb)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  v_x1 double precision;
  v_y1 double precision;
  v_x2 double precision;
  v_y2 double precision;
BEGIN
  IF p_box IS NULL OR jsonb_typeof(p_box) <> 'array' OR jsonb_array_length(p_box) <> 4 THEN
    RETURN false;
  END IF;

  v_x1 := (p_box ->> 0)::double precision;
  v_y1 := (p_box ->> 1)::double precision;
  v_x2 := (p_box ->> 2)::double precision;
  v_y2 := (p_box ->> 3)::double precision;

  IF v_x1 IS NULL OR v_y1 IS NULL OR v_x2 IS NULL OR v_y2 IS NULL THEN
    RETURN false;
  END IF;

  IF v_x1 < 0.0 OR v_y1 < 0.0 OR v_x2 > 1.0 OR v_y2 > 1.0 THEN
    RETURN false;
  END IF;

  IF v_x2 <= v_x1 OR v_y2 <= v_y1 THEN
    RETURN false;
  END IF;

  RETURN true;
EXCEPTION
  WHEN OTHERS THEN
    RETURN false;
END;
$$;

REVOKE ALL ON FUNCTION app_internal.validate_normalized_bbox(jsonb) FROM PUBLIC, anon, authenticated;

-- Owner-scoped RPC to record client_unverified AI road damage metadata and optional 576-d embedding.
CREATE OR REPLACE FUNCTION public.record_my_report_ai_analysis(
  p_report_id uuid,
  p_evidence_image_id uuid,
  p_model_version text,
  p_inference_backend text,
  p_detections jsonb,
  p_suggested_category_id uuid,
  p_user_selected_final_category_id uuid,
  p_client_analysis_timestamp timestamptz DEFAULT NULL,
  p_embedding double precision[] DEFAULT NULL,
  p_embedding_model_version text DEFAULT NULL,
  p_roi_source text DEFAULT 'full_image_fallback',
  p_roi_bbox jsonb DEFAULT NULL
)
RETURNS TABLE (
  analysis_id uuid,
  report_id uuid,
  detection_count integer,
  analysis_trust_status text,
  embedding_saved boolean
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions, app_internal
AS $$
DECLARE
  v_user_id uuid;
  v_now timestamptz := timezone('utc', now());
  v_report public.hazard_reports%ROWTYPE;
  v_img public.report_images%ROWTYPE;
  v_model text := btrim(coalesce(p_model_version, ''));
  v_backend text := lower(btrim(coalesce(p_inference_backend, 'wasm')));
  v_det jsonb;
  v_det_class text;
  v_det_cat text;
  v_det_conf double precision;
  v_det_box jsonb;
  v_classes text[] := '{}'::text[];
  v_confs numeric(5,4)[] := '{}'::numeric(5,4)[];
  v_boxes jsonb := '[]'::jsonb;
  v_clean_dets jsonb := '[]'::jsonb;
  v_cnt integer := 0;
  v_accepted boolean := false;
  v_analysis_id uuid;
  v_vec_sq_sum double precision := 0.0;
  v_val double precision;
  v_i integer;
  v_norm double precision;
  v_normed_vec double precision[];
  v_emb_saved boolean := false;
  v_emb_ver text := btrim(coalesce(p_embedding_model_version, ''));
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication is required to save AI analysis metadata.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_report_id IS NULL OR p_evidence_image_id IS NULL THEN
    RAISE EXCEPTION 'Report ID and evidence image ID are required.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF char_length(v_model) < 3 OR char_length(v_model) > 64 THEN
    RAISE EXCEPTION 'Valid model version (3..64 chars) is required.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF v_backend NOT IN ('wasm', 'webgpu') THEN
    RAISE EXCEPTION 'Client analysis backend must be wasm or webgpu.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT * INTO v_report
  FROM public.hazard_reports hr
  WHERE hr.id = p_report_id
    AND hr.reporter_id = v_user_id
    AND hr.submission_state = 'submitted'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Submitted hazard report % not found or not owned by caller.', p_report_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT * INTO v_img
  FROM public.report_images ri
  WHERE ri.id = p_evidence_image_id
    AND ri.report_id = v_report.id
    AND ri.evidence_role = 'hazard_report';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Evidence image % does not belong to report %.', p_evidence_image_id, p_report_id
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_user_selected_final_category_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.hazard_categories hc WHERE hc.id = p_user_selected_final_category_id AND hc.is_active = true
  ) THEN
    RAISE EXCEPTION 'Selected final category is missing or inactive.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_suggested_category_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.hazard_categories hc WHERE hc.id = p_suggested_category_id AND hc.is_active = true
  ) THEN
    RAISE EXCEPTION 'Suggested category reference is invalid.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_detections IS NULL OR jsonb_typeof(p_detections) <> 'array' THEN
    RAISE EXCEPTION 'Detections payload must be a JSON array.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF octet_length(p_detections::text) > 32768 OR jsonb_array_length(p_detections) > 25 THEN
    RAISE EXCEPTION 'Detections payload exceeds maximum limit (25 detections / 32 KB).'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  FOR v_det IN SELECT * FROM jsonb_array_elements(p_detections)
  LOOP
    IF jsonb_typeof(v_det) <> 'object' THEN
      RAISE EXCEPTION 'Each detection entry must be a JSON object.'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;

    v_det_class := upper(btrim(coalesce(v_det ->> 'class_code', '')));
    IF v_det_class NOT IN ('D00', 'D10', 'D20', 'D40') THEN
      RAISE EXCEPTION 'Unsupported RDD class_code: %.', v_det_class
        USING ERRCODE = 'invalid_parameter_value';
    END IF;

    v_det_cat := CASE WHEN v_det_class = 'D40' THEN 'pothole' ELSE 'road_crack' END;

    BEGIN
      v_det_conf := (v_det ->> 'confidence')::double precision;
    EXCEPTION
      WHEN OTHERS THEN
        v_det_conf := NULL;
    END;

    IF v_det_conf IS NULL OR v_det_conf < 0.0 OR v_det_conf > 1.0 THEN
      RAISE EXCEPTION 'Detection confidence must lie within [0.0, 1.0].'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;

    v_det_box := v_det -> 'bbox_norm';
    IF NOT app_internal.validate_normalized_bbox(v_det_box) THEN
      RAISE EXCEPTION 'Detection bbox_norm must contain 4 finite normalized coords 0 <= x1 < x2 <= 1.'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;

    v_cnt := v_cnt + 1;
    v_classes := array_append(v_classes, v_det_class);
    v_confs := array_append(v_confs, round(v_det_conf::numeric, 4)::numeric(5,4));
    v_boxes := v_boxes || jsonb_build_array(v_det_box);
    v_clean_dets := v_clean_dets || jsonb_build_array(
      jsonb_build_object(
        'class_code', v_det_class,
        'roadsense_category', v_det_cat,
        'confidence', round(v_det_conf::numeric, 4),
        'bbox_norm', v_det_box
      )
    );
  END LOOP;

  v_accepted := (
    p_suggested_category_id IS NOT NULL
    AND p_suggested_category_id = p_user_selected_final_category_id
  );

  INSERT INTO public.ai_damage_analyses (
    report_id,
    evidence_image_id,
    reporter_id,
    model_version,
    inference_backend,
    detected_classes,
    confidence_values,
    normalized_bounding_boxes,
    detections,
    detection_count,
    suggested_category_id,
    user_selected_final_category_id,
    accepted_suggestion,
    client_analysis_timestamp,
    analysis_trust_status,
    created_at,
    updated_at
  )
  VALUES (
    v_report.id,
    v_img.id,
    v_user_id,
    v_model,
    v_backend,
    v_classes,
    v_confs,
    v_boxes,
    v_clean_dets,
    v_cnt,
    p_suggested_category_id,
    p_user_selected_final_category_id,
    v_accepted,
    least(coalesce(p_client_analysis_timestamp, v_now), v_now + interval '5 minutes'),
    'client_unverified',
    v_now,
    v_now
  )
  ON CONFLICT ON CONSTRAINT uq_ai_damage_analyses_report_id
  DO UPDATE SET
    evidence_image_id = EXCLUDED.evidence_image_id,
    model_version = EXCLUDED.model_version,
    inference_backend = EXCLUDED.inference_backend,
    detected_classes = EXCLUDED.detected_classes,
    confidence_values = EXCLUDED.confidence_values,
    normalized_bounding_boxes = EXCLUDED.normalized_bounding_boxes,
    detections = EXCLUDED.detections,
    detection_count = EXCLUDED.detection_count,
    suggested_category_id = EXCLUDED.suggested_category_id,
    user_selected_final_category_id = EXCLUDED.user_selected_final_category_id,
    accepted_suggestion = EXCLUDED.accepted_suggestion,
    client_analysis_timestamp = EXCLUDED.client_analysis_timestamp,
    analysis_trust_status = 'client_unverified',
    updated_at = v_now
  RETURNING id INTO v_analysis_id;

  IF p_embedding IS NOT NULL THEN
    IF array_length(p_embedding, 1) IS DISTINCT FROM 576 THEN
      RAISE EXCEPTION 'Expected exactly 576 embedding components when submitting image vector.'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;

    IF char_length(v_emb_ver) < 3 OR char_length(v_emb_ver) > 64 THEN
      RAISE EXCEPTION 'Valid embedding model version is required with embedding vector.'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;

    IF coalesce(p_roi_source, 'full_image_fallback') NOT IN ('detected_hazard_crop', 'full_image_fallback') THEN
      RAISE EXCEPTION 'Invalid roi_source value.'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;

    IF p_roi_bbox IS NOT NULL AND NOT app_internal.validate_normalized_bbox(p_roi_bbox) THEN
      RAISE EXCEPTION 'Invalid roi_bbox coordinates.'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;

    FOR v_i IN 1..576 LOOP
      v_val := p_embedding[v_i];
      IF v_val IS NULL OR v_val = 'NaN'::double precision OR abs(v_val) = 'Infinity'::double precision THEN
        RAISE EXCEPTION 'Embedding vector contains non-finite component.'
          USING ERRCODE = 'invalid_parameter_value';
      END IF;
      v_vec_sq_sum := v_vec_sq_sum + (v_val * v_val);
    END LOOP;

    v_norm := sqrt(v_vec_sq_sum);
    IF v_norm < 0.90 OR v_norm > 1.10 THEN
      RAISE EXCEPTION 'Embedding vector must already be approximately unit L2-normalized.'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;

    v_normed_vec := ARRAY(
      SELECT p_embedding[idx] / v_norm FROM generate_series(1, 576) AS idx
    );

    INSERT INTO public.report_image_embeddings (
      report_id,
      evidence_image_id,
      uploader_id,
      embedding_model_version,
      embedding_dimension,
      normalization_method,
      embedding,
      roi_source,
      roi_bbox,
      trust_status,
      client_computed_at,
      created_at,
      updated_at
    )
    VALUES (
      v_report.id,
      v_img.id,
      v_user_id,
      v_emb_ver,
      576,
      'l2_unit',
      v_normed_vec::real[]::extensions.vector(576),
      coalesce(p_roi_source, 'full_image_fallback'),
      p_roi_bbox,
      'client_unverified',
      least(coalesce(p_client_analysis_timestamp, v_now), v_now + interval '5 minutes'),
      v_now,
      v_now
    )
    ON CONFLICT ON CONSTRAINT uq_report_image_embeddings_img_ver
    DO UPDATE SET
      embedding = EXCLUDED.embedding,
      roi_source = EXCLUDED.roi_source,
      roi_bbox = EXCLUDED.roi_bbox,
      trust_status = 'client_unverified',
      client_computed_at = EXCLUDED.client_computed_at,
      updated_at = v_now;

    v_emb_saved := true;
  END IF;

  RETURN QUERY SELECT v_analysis_id, v_report.id, v_cnt, 'client_unverified'::text, v_emb_saved;
END;
$$;

REVOKE ALL ON FUNCTION public.record_my_report_ai_analysis(
  uuid, uuid, text, text, jsonb, uuid, uuid, timestamptz, double precision[], text, text, jsonb
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_my_report_ai_analysis(
  uuid, uuid, text, text, jsonb, uuid, uuid, timestamptz, double precision[], text, text, jsonb
) TO authenticated;

-- Owner-scoped read helper for advisory AI analysis displayed cleanly on /my-reports/:reportId.
CREATE OR REPLACE FUNCTION public.get_my_report_ai_analysis(p_report_id uuid)
RETURNS TABLE (
  analysis_id uuid,
  report_id uuid,
  model_version text,
  inference_backend text,
  detection_count integer,
  detections jsonb,
  suggested_category_id uuid,
  user_selected_final_category_id uuid,
  accepted_suggestion boolean,
  analysis_trust_status text,
  client_analysis_timestamp timestamptz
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
    RAISE EXCEPTION 'Authentication required.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  SELECT
    a.id AS analysis_id,
    a.report_id,
    a.model_version,
    a.inference_backend,
    a.detection_count,
    a.detections,
    a.suggested_category_id,
    a.user_selected_final_category_id,
    a.accepted_suggestion,
    a.analysis_trust_status,
    a.client_analysis_timestamp
  FROM public.ai_damage_analyses a
  WHERE a.report_id = p_report_id
    AND a.reporter_id = v_user_id
  LIMIT 1;
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_report_ai_analysis(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_report_ai_analysis(uuid) TO authenticated;

-- Bounded internal PostGIS + compatible-version pgvector cosine similarity helper (never global scan,
-- never auto-merges or auto-confirms, isolated to service_role inside app_internal).
CREATE OR REPLACE FUNCTION app_internal.find_similar_candidate_embeddings(
  p_report_id uuid,
  p_model_version text,
  p_limit integer DEFAULT 10
)
RETURNS TABLE (
  similar_report_id uuid,
  similar_image_id uuid,
  cosine_similarity double precision,
  distance_meters double precision,
  roi_source text,
  trust_status text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions, app_internal
AS $$
DECLARE
  v_src_report public.hazard_reports%ROWTYPE;
  v_src_emb extensions.vector(576);
  v_lim integer := greatest(1, least(coalesce(p_limit, 10), 25));
BEGIN
  SELECT * INTO v_src_report
  FROM public.hazard_reports hr
  WHERE hr.id = p_report_id;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  SELECT rie.embedding INTO v_src_emb
  FROM public.report_image_embeddings rie
  WHERE rie.report_id = p_report_id
    AND rie.embedding_model_version = p_model_version
  LIMIT 1;

  IF v_src_emb IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    other_hr.id AS similar_report_id,
    other_rie.evidence_image_id AS similar_image_id,
    round((1.0 - (v_src_emb <=> other_rie.embedding))::numeric, 4)::double precision AS cosine_similarity,
    extensions.ST_Distance(v_src_report.reported_location, other_hr.reported_location) AS distance_meters,
    other_rie.roi_source,
    other_rie.trust_status
  FROM public.report_image_embeddings other_rie
  JOIN public.hazard_reports other_hr ON other_hr.id = other_rie.report_id
  JOIN public.report_images other_ri ON other_ri.id = other_rie.evidence_image_id
  WHERE other_rie.report_id <> p_report_id
    AND other_rie.embedding_model_version = p_model_version
    AND other_hr.submission_state = 'submitted'
    AND other_hr.moderation_state <> 'rejected'
    AND other_hr.category_id = v_src_report.category_id
    AND other_ri.validation_status NOT IN ('rejected_format', 'rejected_policy')
    AND other_ri.privacy_status <> 'rejected_privacy'
    AND extensions.ST_DWithin(v_src_report.reported_location, other_hr.reported_location, 100.0)
  ORDER BY (v_src_emb <=> other_rie.embedding) ASC
  LIMIT v_lim;
END;
$$;

REVOKE ALL ON FUNCTION app_internal.find_similar_candidate_embeddings(uuid, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_internal.find_similar_candidate_embeddings(uuid, text, integer) TO service_role;
