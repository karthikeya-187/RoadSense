"""Read-only database preflight inspection for RoadSense Phase 3.

Verifies connectivity, TLS transport, PostgreSQL version, available/installed
extensions, existing schemas, tables, migration history, and core role grants
without mutating state or reading private user data.
"""

from __future__ import annotations

import json
from typing import Any, Dict, List

import psycopg2

from _env import load_database_url, sanitized_target_metadata


def fetch_dicts(cur: Any, query: str, params: tuple[Any, ...] | None = None) -> List[Dict[str, Any]]:
    if params:
        cur.execute(query, params)
    else:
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
            identity = fetch_dicts(
                cur,
                """
                SELECT
                  current_database() AS database_name,
                  current_user AS current_user,
                  session_user AS session_user,
                  version() AS postgres_version,
                  inet_server_port() AS server_port,
                  current_setting('ssl') AS server_ssl_setting
                """,
            )[0]

            ssl_status = fetch_dicts(
                cur,
                """
                SELECT ssl, version AS tls_version, cipher
                FROM pg_stat_ssl
                WHERE pid = pg_backend_pid()
                """,
            )

            schemas = fetch_dicts(
                cur,
                """
                SELECT nspname AS schema_name, pg_get_userbyid(nspowner) AS owner
                FROM pg_namespace
                WHERE nspname NOT LIKE 'pg_%' AND nspname <> 'information_schema'
                ORDER BY nspname
                """,
            )

            installed_extensions = fetch_dicts(
                cur,
                """
                SELECT
                  e.extname AS name,
                  e.extversion AS installed_version,
                  n.nspname AS schema_name
                FROM pg_extension e
                JOIN pg_namespace n ON n.oid = e.extnamespace
                ORDER BY e.extname
                """,
            )

            available_extensions = fetch_dicts(
                cur,
                """
                SELECT name, default_version, installed_version, comment
                FROM pg_available_extensions
                WHERE name IN ('postgis', 'vector', 'pgcrypto', 'uuid-ossp', 'pg_stat_statements')
                ORDER BY name
                """,
            )

            non_managed_tables = fetch_dicts(
                cur,
                """
                SELECT table_schema, table_name, table_type
                FROM information_schema.tables
                WHERE table_schema IN ('public', 'private', 'app_internal')
                   OR (table_schema NOT IN (
                        'pg_catalog', 'information_schema', 'auth', 'storage',
                        'realtime', 'vault', 'supabase_functions', 'supabase_migrations',
                        'extensions', 'graphql', 'graphql_public', 'pgsodium', 'pgsodium_masks',
                        'cron', 'net', '_realtime', '_analytics'
                      ) AND table_schema NOT LIKE 'pg_%')
                ORDER BY table_schema, table_name
                """,
            )

            managed_migrations = fetch_dicts(
                cur,
                """
                SELECT version, name
                FROM supabase_migrations.schema_migrations
                ORDER BY version
                """,
            ) if any(s["schema_name"] == "supabase_migrations" for s in schemas) else []

            roles = fetch_dicts(
                cur,
                """
                SELECT
                  rolname,
                  rolsuper,
                  rolinherit,
                  rolcreaterole,
                  rolcreatedb,
                  rolcanlogin,
                  rolbypassrls
                FROM pg_roles
                WHERE rolname IN ('anon', 'authenticated', 'service_role', 'postgres', 'authenticator')
                ORDER BY rolname
                """,
            )

            public_schema_grants = fetch_dicts(
                cur,
                """
                SELECT
                  grantee,
                  privilege_type
                FROM information_schema.usage_privileges
                WHERE object_schema = 'public'
                  AND object_type = 'SCHEMA'
                ORDER BY grantee, privilege_type
                """,
            )

            schema_acls = fetch_dicts(
                cur,
                """
                SELECT
                  n.nspname AS schema_name,
                  COALESCE(r.rolname, 'PUBLIC') AS grantee,
                  privilege_type
                FROM pg_namespace n
                CROSS JOIN LATERAL aclexplode(COALESCE(n.nspacl, acldefault('n', n.nspowner))) a
                LEFT JOIN pg_roles r ON r.oid = a.grantee
                WHERE n.nspname IN ('public', 'extensions', 'storage', 'auth')
                ORDER BY n.nspname, grantee, privilege_type
                """,
            )

        report = {
            "target": meta,
            "verify_full_enforced": True,
            "identity": identity,
            "ssl_status": ssl_status,
            "schemas": schemas,
            "installed_extensions": installed_extensions,
            "available_target_extensions": available_extensions,
            "non_managed_tables": non_managed_tables,
            "supabase_migrations_history": managed_migrations,
            "roles": roles,
            "public_usage_grants": public_schema_grants,
            "schema_acls": schema_acls,
        }
        print(json.dumps(report, indent=2, default=str))
        return 0
    finally:
        conn.close()


if __name__ == "__main__":
    raise SystemExit(main())
