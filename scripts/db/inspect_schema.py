"""Post-migration read-only verification script for RoadSense Phase 3.

Verifies applied migrations, extensions, tables, views, indexes, constraints,
table/column grants, RLS enablement, RLS policies, private storage buckets,
and clean zero-fixture row counts without exposing credentials or PII.
"""

from __future__ import annotations

import json
from typing import Any, Dict, List

import psycopg2

from _env import load_database_url, sanitized_target_metadata


def fetch_dicts(cur: Any, query: str) -> List[Dict[str, Any]]:
    cur.execute(query)
    cols = [desc[0] for desc in cur.description]
    return [dict(zip(cols, row)) for row in cur.fetchall()]


def main() -> int:
    dsn = load_database_url()
    meta = sanitized_target_metadata(dsn)

    conn = psycopg2.connect(dsn, connect_timeout=15)
    try:
        conn.set_session(readonly=True, autocommit=True)
        with conn.cursor() as cur:
            extensions = fetch_dicts(
                cur,
                """
                SELECT e.extname, e.extversion, n.nspname AS schema_name
                FROM pg_extension e
                JOIN pg_namespace n ON n.oid = e.extnamespace
                WHERE e.extname IN ('postgis', 'vector', 'pgcrypto', 'uuid-ossp', 'pg_stat_statements')
                ORDER BY e.extname
                """,
            )

            migration_history = fetch_dicts(
                cur,
                """
                SELECT version, name
                FROM supabase_migrations.schema_migrations
                ORDER BY version
                """,
            )

            tables_rls = fetch_dicts(
                cur,
                """
                SELECT
                  n.nspname AS schema_name,
                  c.relname AS table_name,
                  c.relrowsecurity AS rls_enabled,
                  c.relforcerowsecurity AS force_rls
                FROM pg_class c
                JOIN pg_namespace n ON n.oid = c.relnamespace
                WHERE n.nspname = 'public'
                  AND c.relkind = 'r'
                  AND c.relname NOT IN ('spatial_ref_sys')
                ORDER BY c.relname
                """,
            )

            views = fetch_dicts(
                cur,
                """
                SELECT
                  table_schema,
                  table_name AS view_name,
                  security_invoker
                FROM (
                  SELECT
                    n.nspname AS table_schema,
                    c.relname AS table_name,
                    COALESCE('security_invoker=true' = ANY(c.reloptions), false) AS security_invoker
                  FROM pg_class c
                  JOIN pg_namespace n ON n.oid = c.relnamespace
                  WHERE n.nspname = 'public'
                    AND c.relkind = 'v'
                    AND c.relname NOT IN ('geometry_columns', 'geography_columns')
                ) v
                ORDER BY view_name
                """,
            )

            indexes = fetch_dicts(
                cur,
                """
                SELECT
                  tablename,
                  indexname,
                  indexdef
                FROM pg_indexes
                WHERE schemaname = 'public'
                  AND tablename NOT IN ('spatial_ref_sys')
                ORDER BY tablename, indexname
                """,
            )

            constraints = fetch_dicts(
                cur,
                """
                SELECT
                  tc.table_name,
                  tc.constraint_name,
                  tc.constraint_type
                FROM information_schema.table_constraints tc
                WHERE tc.table_schema = 'public'
                  AND tc.table_name NOT IN ('spatial_ref_sys')
                  AND tc.constraint_name NOT LIKE '%%_not_null'
                ORDER BY tc.table_name, tc.constraint_type, tc.constraint_name
                """,
            )

            policies = fetch_dicts(
                cur,
                """
                SELECT
                  schemaname,
                  tablename,
                  policyname,
                  permissive,
                  roles,
                  cmd
                FROM pg_policies
                WHERE schemaname IN ('public', 'storage')
                ORDER BY schemaname, tablename, policyname
                """,
            )

            table_grants = fetch_dicts(
                cur,
                """
                SELECT
                  table_name,
                  grantee,
                  privilege_type
                FROM information_schema.role_table_grants
                WHERE table_schema = 'public'
                  AND grantee IN ('anon', 'authenticated', 'PUBLIC')
                  AND table_name NOT IN ('spatial_ref_sys', 'geometry_columns', 'geography_columns')
                ORDER BY table_name, grantee, privilege_type
                """,
            )

            column_grants = fetch_dicts(
                cur,
                """
                SELECT
                  table_name,
                  grantee,
                  COUNT(*) AS granted_column_count,
                  string_agg(column_name, ', ' ORDER BY column_name) AS granted_columns
                FROM information_schema.column_privileges
                WHERE table_schema = 'public'
                  AND grantee IN ('anon', 'authenticated', 'PUBLIC')
                  AND table_name NOT IN ('spatial_ref_sys', 'geometry_columns', 'geography_columns')
                GROUP BY table_name, grantee
                ORDER BY table_name, grantee
                """,
            )

            storage_buckets = fetch_dicts(
                cur,
                """
                SELECT id, name, public, file_size_limit, allowed_mime_types
                FROM storage.buckets
                ORDER BY id
                """,
            )

            storage_rls = fetch_dicts(
                cur,
                """
                SELECT c.relname AS table_name, c.relrowsecurity AS rls_enabled
                FROM pg_class c
                JOIN pg_namespace n ON n.oid = c.relnamespace
                WHERE n.nspname = 'storage' AND c.relname IN ('objects', 'buckets')
                ORDER BY c.relname
                """,
            )

            fixture_counts = fetch_dicts(
                cur,
                """
                SELECT 'hazard_categories' AS table_name, COUNT(*) AS row_count FROM public.hazard_categories
                UNION ALL SELECT 'pilot_areas', COUNT(*) FROM public.pilot_areas
                UNION ALL SELECT 'profiles', COUNT(*) FROM public.profiles
                UNION ALL SELECT 'user_roles', COUNT(*) FROM public.user_roles
                UNION ALL SELECT 'user_reputation', COUNT(*) FROM public.user_reputation
                UNION ALL SELECT 'hazards', COUNT(*) FROM public.hazards
                UNION ALL SELECT 'hazard_reports', COUNT(*) FROM public.hazard_reports
                UNION ALL SELECT 'report_images', COUNT(*) FROM public.report_images
                UNION ALL SELECT 'hazard_confirmations', COUNT(*) FROM public.hazard_confirmations
                UNION ALL SELECT 'repair_claims', COUNT(*) FROM public.repair_claims
                UNION ALL SELECT 'repair_verifications', COUNT(*) FROM public.repair_verifications
                UNION ALL SELECT 'hazard_events', COUNT(*) FROM public.hazard_events
                UNION ALL SELECT 'moderation_actions', COUNT(*) FROM public.moderation_actions
                UNION ALL SELECT 'auth.users', COUNT(*) FROM auth.users
                ORDER BY table_name
                """,
            )

        output = {
            "target": meta,
            "extensions": extensions,
            "migration_history": migration_history,
            "tables_rls": tables_rls,
            "views": views,
            "indexes": indexes,
            "constraints": constraints,
            "policies": policies,
            "table_grants": table_grants,
            "column_grants": column_grants,
            "storage_buckets": storage_buckets,
            "storage_rls": storage_rls,
            "row_counts": fixture_counts,
        }
        print(json.dumps(output, indent=2, default=str))
        return 0
    finally:
        conn.close()


if __name__ == "__main__":
    raise SystemExit(main())
