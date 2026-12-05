-- Migration 08: Phase 4 transactional account provisioning and narrow profile update grants.
-- Automatically provisions one profile, one default citizen role, and one neutral
-- user_reputation row upon auth.users insertion without trusting client role/reputation metadata.

-- SECURITY DEFINER trigger function: executes inside auth.users INSERT event with locked search_path
-- and strict schema qualification because auth.users triggers invoke table writes across schemas
-- regardless of invoker permissions, while ordinary callers have EXECUTE revoked completely.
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
    v_clean_name := pg_catalog.btrim(
      pg_catalog.regexp_replace(
        pg_catalog.regexp_replace(v_raw_name, E'[\\x00-\\x1F\\x7F]', '', 'g'),
        E'\\s+',
        ' ',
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

DROP TRIGGER IF EXISTS trg_auth_users_provision_account ON auth.users;
CREATE TRIGGER trg_auth_users_provision_account
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.handle_new_auth_user();

-- Narrow column-level UPDATE privileges on public.profiles: authenticated users may update ONLY
-- their own display_name and preferred_language (id, created_at, updated_at remain non-writable directly).
GRANT UPDATE (display_name, preferred_language) ON TABLE public.profiles TO authenticated;

CREATE POLICY profiles_update_own
  ON public.profiles
  FOR UPDATE
  TO authenticated
  USING ((SELECT auth.uid()) = id)
  WITH CHECK ((SELECT auth.uid()) = id);
