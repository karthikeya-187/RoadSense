-- Migration 01: Enable approved PostgreSQL extensions and create isolated internal schema.
-- Extensions are installed in the Supabase-managed `extensions` schema without
-- relocating existing extensions or exposing extension objects in `public`.

CREATE SCHEMA IF NOT EXISTS extensions;
CREATE SCHEMA IF NOT EXISTS app_internal;

REVOKE ALL ON SCHEMA app_internal FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA app_internal TO service_role;

CREATE EXTENSION IF NOT EXISTS postgis WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA extensions;

-- Common trigger: maintain UTC updated_at on mutable domain rows.
CREATE OR REPLACE FUNCTION app_internal.touch_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  NEW.updated_at := timezone('utc', now());
  RETURN NEW;
END;
$$;

-- Common trigger: prevent retroactive mutation of created_at timestamps.
CREATE OR REPLACE FUNCTION app_internal.prevent_created_at_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'created_at is immutable once recorded.'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION app_internal.touch_updated_at() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_internal.prevent_created_at_mutation() FROM PUBLIC, anon, authenticated;
