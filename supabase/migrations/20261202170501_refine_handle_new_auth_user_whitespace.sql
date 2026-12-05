-- Migration 09: Preserve word boundaries when replacing tabs/newlines in OAuth/signup display_name metadata.

CREATE OR REPLACE FUNCTION app_internal.handle_new_auth_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_raw_name text;
  v_clean_name text := NULL;
  v_lang text := 'en';
BEGIN
  v_raw_name := COALESCE(
    NEW.raw_user_meta_data ->> 'display_name',
    NEW.raw_user_meta_data ->> 'full_name',
    NEW.raw_user_meta_data ->> 'name'
  );

  IF v_raw_name IS NOT NULL THEN
    -- First collapse whitespace runs (spaces, tabs, newlines) to a single space,
    -- then strip remaining ASCII control characters so word boundaries stay intact.
    v_clean_name := pg_catalog.btrim(
      pg_catalog.regexp_replace(
        pg_catalog.regexp_replace(v_raw_name, E'\\s+', ' ', 'g'),
        E'[\\x00-\\x1F\\x7F]',
        '',
        'g'
      )
    );
    IF pg_catalog.char_length(v_clean_name) > 80 THEN
      v_clean_name := pg_catalog.btrim(pg_catalog.left(v_clean_name, 80));
    END IF;
    IF pg_catalog.char_length(v_clean_name) < 2 THEN
      v_clean_name := NULL;
    END IF;
  END IF;

  IF (NEW.raw_user_meta_data ->> 'preferred_language') IN ('en', 'te') THEN
    v_lang := NEW.raw_user_meta_data ->> 'preferred_language';
  END IF;

  INSERT INTO public.profiles (id, display_name, preferred_language)
  VALUES (NEW.id, v_clean_name, v_lang)
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.user_roles (user_id, role, assignment_reason)
  VALUES (
    NEW.id,
    'citizen'::public.app_role,
    'Automatic initial citizen role on account creation'
  )
  ON CONFLICT (user_id, role) WHERE revoked_at IS NULL DO NOTHING;

  INSERT INTO public.user_reputation (user_id, reputation_score, reputation_state)
  VALUES (NEW.id, 0.00, 'neutral')
  ON CONFLICT (user_id) DO NOTHING;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION app_internal.handle_new_auth_user() FROM PUBLIC, anon, authenticated;
