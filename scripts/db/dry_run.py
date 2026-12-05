"""Transactional dry-run verifier for RoadSense SQL migrations.

Executes every migration under supabase/migrations/ inside a single rolled-back
PostgreSQL transaction against the configured RoadSense Supabase database so
DDL syntax, PostGIS check constraints, RLS policies, grants, and storage seed
permissions can be validated before any real migration commit.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import List

import psycopg2

from _env import REPO_ROOT, load_database_url, sanitized_target_metadata

MIGRATIONS_DIR = REPO_ROOT / "supabase" / "migrations"


def main() -> int:
    dsn = load_database_url()
    meta = sanitized_target_metadata(dsn)
    migration_files: List[Path] = sorted(MIGRATIONS_DIR.glob("*.sql"))

    if not migration_files:
        raise FileNotFoundError(f"No SQL migrations found in {MIGRATIONS_DIR}")

    conn = psycopg2.connect(dsn, connect_timeout=15)
    conn.autocommit = False
    results = []
    try:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT to_regclass('supabase_migrations.schema_migrations') IS NOT NULL
                """
            )
            has_history = bool(cur.fetchone()[0])
            applied_versions = set()
            if has_history:
                cur.execute("SELECT version FROM supabase_migrations.schema_migrations")
                applied_versions = {str(r[0]) for r in cur.fetchall()}

            for sql_file in migration_files:
                version = sql_file.name.split("_", 1)[0]
                if version in applied_versions:
                    results.append({"migration": sql_file.name, "dry_run_status": "already_applied"})
                    continue
                sql = sql_file.read_text(encoding="utf-8")
                cur.execute(sql)
                results.append({"migration": sql_file.name, "dry_run_status": "ok"})

            # Verify expected tables and views inside the uncommitted transaction
            cur.execute(
                """
                SELECT table_name, table_type
                FROM information_schema.tables
                WHERE table_schema = 'public'
                  AND table_name NOT IN ('geography_columns', 'geometry_columns', 'spatial_ref_sys')
                ORDER BY table_name
                """
            )
            objects = [{"name": row[0], "type": row[1]} for row in cur.fetchall()]
        conn.rollback()
        print(
            json.dumps(
                {
                    "target": meta,
                    "rolled_back": True,
                    "migrations_checked": results,
                    "public_objects_preview": objects,
                },
                indent=2,
            )
        )
        return 0
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


if __name__ == "__main__":
    raise SystemExit(main())
