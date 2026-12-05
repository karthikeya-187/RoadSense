-- Phase 8C: Safely retire AI damage analysis tables, RPCs, neural vector columns, and inactive pgvector extension
-- Forward-only non-destructive retirement migration.
-- Preserves all citizen hazard reports, evidence image records, Phase 7 fingerprints, and user accounts.
-- Never uses DROP CASCADE.

-- 1. Retire AI-specific RPCs and bbox helper cleanly (zero retained callers depend on them).
REVOKE ALL ON FUNCTION app_internal.find_similar_candidate_embeddings(uuid, text, integer) FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION IF EXISTS app_internal.find_similar_candidate_embeddings(uuid, text, integer);

REVOKE ALL ON FUNCTION public.record_my_report_ai_analysis(
  uuid,
  uuid,
  text,
  text,
  jsonb,
  uuid,
  uuid,
  timestamptz,
  double precision[],
  text,
  text,
  jsonb
) FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION IF EXISTS public.record_my_report_ai_analysis(
  uuid,
  uuid,
  text,
  text,
  jsonb,
  uuid,
  uuid,
  timestamptz,
  double precision[],
  text,
  text,
  jsonb
);

REVOKE ALL ON FUNCTION public.get_my_report_ai_analysis(uuid) FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION IF EXISTS public.get_my_report_ai_analysis(uuid);

REVOKE ALL ON FUNCTION app_internal.validate_normalized_bbox(jsonb) FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION IF EXISTS app_internal.validate_normalized_bbox(jsonb);

-- 2. Lock down AI tables first, then drop them only if confirmed completely empty (0 rows).
--    If historical rows exist, retain them locked as inaccessible legacy storage without deleting rows.
DO $$
DECLARE
  v_emb_rows bigint := 0;
  v_ai_rows bigint := 0;
  v_img_vec_nonnull bigint := 0;
  v_remaining_vector_cols integer := 0;
BEGIN
  IF to_regclass('public.report_image_embeddings') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON TABLE public.report_image_embeddings FROM PUBLIC, anon, authenticated, service_role';
    DROP POLICY IF EXISTS report_image_embeddings_select_owner_or_mod ON public.report_image_embeddings;
    DROP TRIGGER IF EXISTS trg_report_image_embeddings_immutable_created ON public.report_image_embeddings;
    DROP TRIGGER IF EXISTS trg_report_image_embeddings_touch_updated ON public.report_image_embeddings;

    EXECUTE 'SELECT count(*) FROM public.report_image_embeddings' INTO v_emb_rows;
    IF v_emb_rows = 0 THEN
      DROP TABLE public.report_image_embeddings;
    ELSE
      RAISE NOTICE 'Retaining non-empty public.report_image_embeddings (% rows) with all role grants revoked.', v_emb_rows;
    END IF;
  END IF;

  IF to_regclass('public.ai_damage_analyses') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON TABLE public.ai_damage_analyses FROM PUBLIC, anon, authenticated, service_role';
    DROP POLICY IF EXISTS ai_damage_analyses_select_owner_or_mod ON public.ai_damage_analyses;
    DROP TRIGGER IF EXISTS trg_ai_damage_analyses_immutable_created ON public.ai_damage_analyses;
    DROP TRIGGER IF EXISTS trg_ai_damage_analyses_touch_updated ON public.ai_damage_analyses;

    EXECUTE 'SELECT count(*) FROM public.ai_damage_analyses' INTO v_ai_rows;
    IF v_ai_rows = 0 THEN
      DROP TABLE public.ai_damage_analyses;
    ELSE
      RAISE NOTICE 'Retaining non-empty public.ai_damage_analyses (% rows) with all role grants revoked.', v_ai_rows;
    END IF;
  END IF;

  -- Drop unused NULL neural embedding column on public.report_images if empty (preserves all report_images rows).
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'report_images'
      AND column_name = 'embedding'
  ) THEN
    EXECUTE 'SELECT count(*) FROM public.report_images WHERE embedding IS NOT NULL' INTO v_img_vec_nonnull;
    IF v_img_vec_nonnull = 0 THEN
      ALTER TABLE public.report_images DROP COLUMN embedding;
    ELSE
      RAISE NOTICE 'Retaining non-empty public.report_images.embedding (% non-null rows).', v_img_vec_nonnull;
    END IF;
  END IF;

  -- Drop vector extension cleanly (without CASCADE) only if zero remaining table columns depend on it.
  SELECT count(*)
  INTO v_remaining_vector_cols
  FROM pg_attribute a
  JOIN pg_type t ON t.oid = a.atttypid
  WHERE t.typname = 'vector'
    AND a.attnum > 0
    AND NOT a.attisdropped;

  IF v_remaining_vector_cols = 0 THEN
    DROP EXTENSION IF EXISTS vector;
  ELSE
    RAISE NOTICE 'Retaining inactive pgvector extension because % legacy vector column(s) remain.', v_remaining_vector_cols;
  END IF;
END;
$$;

-- Refresh PostgREST schema cache cleanly after retiring AI objects.
NOTIFY pgrst, 'reload schema';
