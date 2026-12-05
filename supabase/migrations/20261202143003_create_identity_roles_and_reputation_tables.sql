-- Migration 03: User profiles, separated trusted authorization roles, and reputation foundation.
-- Authorization roles are stored outside user-editable profile records and never seeded with a default admin.

CREATE TABLE public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  display_name text NULL CHECK (
    display_name IS NULL OR char_length(btrim(display_name)) BETWEEN 2 AND 80
  ),
  preferred_language text NOT NULL DEFAULT 'en' CHECK (preferred_language IN ('en', 'te')),
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE TRIGGER trg_profiles_immutable_created
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.prevent_created_at_mutation();

CREATE TRIGGER trg_profiles_touch_updated
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.touch_updated_at();

CREATE TABLE public.user_roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role public.app_role NOT NULL,
  assigned_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  assignment_reason text NULL CHECK (
    assignment_reason IS NULL OR char_length(btrim(assignment_reason)) BETWEEN 3 AND 500
  ),
  assigned_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  revoked_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  CONSTRAINT chk_user_roles_revoked_after_assigned CHECK (
    revoked_at IS NULL OR revoked_at >= assigned_at
  )
);

CREATE UNIQUE INDEX uq_user_roles_active_user_role
  ON public.user_roles (user_id, role)
  WHERE revoked_at IS NULL;

CREATE INDEX idx_user_roles_user_id_active
  ON public.user_roles (user_id)
  WHERE revoked_at IS NULL;

CREATE TRIGGER trg_user_roles_immutable_created
  BEFORE UPDATE ON public.user_roles
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.prevent_created_at_mutation();

CREATE TABLE public.user_reputation (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  reputation_score numeric(8, 2) NOT NULL DEFAULT 0.00,
  reputation_state text NOT NULL DEFAULT 'neutral' CHECK (
    reputation_state IN ('neutral', 'restricted', 'active')
  ),
  verified_reports_count integer NOT NULL DEFAULT 0 CHECK (verified_reports_count >= 0),
  verified_repairs_count integer NOT NULL DEFAULT 0 CHECK (verified_repairs_count >= 0),
  last_recalculated_at timestamptz NULL,
  last_verification_event_id uuid NULL,
  last_moderation_action_id uuid NULL,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE TRIGGER trg_user_reputation_immutable_created
  BEFORE UPDATE ON public.user_reputation
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.prevent_created_at_mutation();

CREATE TRIGGER trg_user_reputation_touch_updated
  BEFORE UPDATE ON public.user_reputation
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.touch_updated_at();

-- SECURITY DEFINER role predicate used strictly inside RLS policies to avoid recursive
-- RLS evaluation on public.user_roles while exposing zero role rows to ordinary callers.
CREATE OR REPLACE FUNCTION app_internal.current_user_has_any_role(required_roles public.app_role[])
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $$
  SELECT CASE
    WHEN auth.uid() IS NULL THEN false
    ELSE EXISTS (
      SELECT 1
      FROM public.user_roles ur
      WHERE ur.user_id = auth.uid()
        AND ur.revoked_at IS NULL
        AND ur.role = ANY(required_roles)
    )
  END;
$$;

REVOKE ALL ON FUNCTION app_internal.current_user_has_any_role(public.app_role[]) FROM PUBLIC, anon;
GRANT USAGE ON SCHEMA app_internal TO authenticated;
GRANT EXECUTE ON FUNCTION app_internal.current_user_has_any_role(public.app_role[]) TO authenticated, service_role;
