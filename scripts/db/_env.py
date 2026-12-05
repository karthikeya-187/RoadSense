"""Local-only database environment loader for RoadSense scripts.

Reads DATABASE_URL exclusively from the ignored .env.database.local file in the
repository root, validates that the target matches the authorized RoadSense
Supabase endpoint, and never prints or exposes credentials.
"""

from __future__ import annotations

from pathlib import Path
from typing import Dict
from urllib.parse import parse_qs, urlparse

EXPECTED_PROJECT_REF = "faquosrouhllgxumhxlz"
EXPECTED_HOST = "aws-0-ap-south-1.pooler.supabase.com"
EXPECTED_PORT = 5432
EXPECTED_DB = "postgres"
EXPECTED_USER = f"postgres.{EXPECTED_PROJECT_REF}"

REPO_ROOT = Path(__file__).resolve().parents[2]
ENV_FILE = REPO_ROOT / ".env.database.local"
EXPECTED_CA_CERT = REPO_ROOT / "certs" / "prod-ca-2021.crt"


def load_database_url() -> str:
    """Load and validate DATABASE_URL from .env.database.local without leaking secrets."""
    if not ENV_FILE.exists():
        raise FileNotFoundError(
            "Missing .env.database.local at repository root. "
            "Configure DATABASE_URL in .env.database.local before running database scripts."
        )

    database_url = ""
    for raw_line in ENV_FILE.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("DATABASE_URL="):
            value = line[len("DATABASE_URL=") :].strip()
            if (value.startswith('"') and value.endswith('"')) or (
                value.startswith("'") and value.endswith("'")
            ):
                value = value[1:-1]
            database_url = value
            break

    if not database_url:
        raise ValueError("DATABASE_URL is missing or empty inside .env.database.local.")

    parsed = urlparse(database_url)
    if parsed.scheme not in {"postgres", "postgresql"}:
        raise ValueError("Unsupported DATABASE_URL scheme; expected postgresql://.")
    if parsed.hostname != EXPECTED_HOST:
        raise ValueError(f"Unexpected database host: {parsed.hostname}")
    if (parsed.port or 5432) != EXPECTED_PORT:
        raise ValueError(f"Unexpected database port: {parsed.port}")
    if parsed.path.lstrip("/") != EXPECTED_DB:
        raise ValueError(f"Unexpected database name: {parsed.path}")
    if parsed.username != EXPECTED_USER:
        raise ValueError("Unexpected database username; refusing unapproved target.")
    if not parsed.password:
        raise ValueError("DATABASE_URL password component is missing.")

    qs = parse_qs(parsed.query)
    sslmode = qs.get("sslmode", [""])[0]
    if sslmode != "verify-full":
        raise ValueError(
            "DATABASE_URL must specify sslmode=verify-full for verified TLS hostname and CA validation."
        )

    sslrootcert = qs.get("sslrootcert", [""])[0]
    if not sslrootcert:
        raise ValueError("DATABASE_URL must specify sslrootcert pointing to certs/prod-ca-2021.crt.")
    cert_path = Path(sslrootcert)
    if not cert_path.is_absolute():
        cert_path = (REPO_ROOT / cert_path).resolve()
    if cert_path.resolve() != EXPECTED_CA_CERT.resolve() or not cert_path.is_file():
        raise FileNotFoundError(
            f"Missing or unexpected Supabase CA certificate at {cert_path}; expected {EXPECTED_CA_CERT}."
        )

    return database_url


def sanitized_target_metadata(database_url: str) -> Dict[str, object]:
    """Return non-secret connection metadata safe for terminal logs and reports."""
    parsed = urlparse(database_url)
    qs = parse_qs(parsed.query)
    return {
        "project_ref": EXPECTED_PROJECT_REF,
        "host": parsed.hostname,
        "port": parsed.port or 5432,
        "database": parsed.path.lstrip("/"),
        "username": parsed.username,
        "sslmode": qs.get("sslmode", ["unspecified"])[0],
        "sslrootcert": "certs/prod-ca-2021.crt",
        "project_url": f"https://{EXPECTED_PROJECT_REF}.supabase.co",
    }
