"""Configures RoadSense Supabase Vault secrets for automated pg_cron -> Edge Function dispatch.

Reads the caller-generated shared secret from the temporary process environment variable
`EVIDENCE_WORKER_SECRET` without printing or persisting any secret material locally.
"""

from __future__ import annotations

import json
import os
import sys

import psycopg2

from _env import load_database_url, sanitized_target_metadata


def upsert_vault_secret(cur: psycopg2.extensions.cursor, name: str, secret_value: str, description: str) -> None:
    cur.execute("SELECT id::text FROM vault.secrets WHERE name = %s LIMIT 1;", (name,))
    row = cur.fetchone()
    if row is None:
        cur.execute(
            "SELECT vault.create_secret(%s, %s, %s, NULL);",
            (secret_value, name, description),
        )
    else:
        cur.execute(
            "SELECT vault.update_secret(%s::uuid, %s, %s, %s, NULL);",
            (row[0], secret_value, name, description),
        )


def main() -> int:
    worker_secret = os.environ.get("EVIDENCE_WORKER_SECRET", "").strip()
    if len(worker_secret) < 24:
        sys.stderr.write(
            "Error: EVIDENCE_WORKER_SECRET environment variable must be set (at least 24 characters).\n"
        )
        return 1

    dsn = load_database_url()
    meta = sanitized_target_metadata(dsn)
    project_url = str(meta["project_url"])

    conn = psycopg2.connect(dsn, connect_timeout=15)
    try:
        conn.autocommit = False
        with conn.cursor() as cur:
            upsert_vault_secret(
                cur,
                "project_url",
                project_url,
                "RoadSense hosted Supabase project URL for scheduled pg_net dispatch",
            )
            upsert_vault_secret(
                cur,
                "evidence_worker_secret",
                worker_secret,
                "Shared authentication header secret for process-evidence-queue Edge Function",
            )
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()

    print(
        json.dumps(
            {
                "status": "ok",
                "project_url": project_url,
                "vault_secrets_configured": ["project_url", "evidence_worker_secret"],
            },
            indent=2,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
