"""Safe project-local Supabase CLI wrapper for RoadSense Phase 3.

Loads DATABASE_URL strictly from ignored .env.database.local, validates the
target RoadSense endpoint, invokes the project-local Supabase CLI binary inside
node_modules, and redacts any URI password from captured output.
"""

from __future__ import annotations

import argparse
import os
import subprocess
import sys
from pathlib import Path
from urllib.parse import urlparse

from _env import EXPECTED_CA_CERT, REPO_ROOT, load_database_url, sanitized_target_metadata


def resolve_supabase_bin() -> str:
    direct_exe = REPO_ROOT / "node_modules" / "supabase" / "bin" / "supabase.exe"
    bin_dir = REPO_ROOT / "node_modules" / ".bin"
    candidates = (
        [direct_exe, bin_dir / "supabase.exe", bin_dir / "supabase.cmd", bin_dir / "supabase"]
        if os.name == "nt"
        else [REPO_ROOT / "node_modules" / "supabase" / "bin" / "supabase", bin_dir / "supabase"]
    )
    for candidate in candidates:
        if candidate.exists():
            return str(candidate)
    raise FileNotFoundError(
        "Project-local Supabase CLI not found in node_modules. Run npm install first."
    )


def redact_secrets(text: str, dsn: str) -> str:
    parsed = urlparse(dsn)
    base_dsn = dsn.split("?")[0]
    redacted = text.replace(dsn, "<REDACTED_DATABASE_URL>").replace(
        base_dsn, "<REDACTED_DATABASE_URL>"
    )
    if parsed.password:
        redacted = redacted.replace(parsed.password, "<REDACTED>")
    return redacted


def run_cli(cli_args: list[str], capture_stdout_file: Path | None = None) -> int:
    dsn = load_database_url()
    meta = sanitized_target_metadata(dsn)
    supabase_bin = resolve_supabase_bin()

    child_env = os.environ.copy()
    child_env["PGSSLMODE"] = "verify-full"
    child_env["PGSSLROOTCERT"] = str(EXPECTED_CA_CERT)

    cmd = [supabase_bin, *cli_args]
    result = subprocess.run(
        cmd,
        cwd=str(REPO_ROOT),
        env=child_env,
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )

    if capture_stdout_file is not None and result.returncode == 0:
        capture_stdout_file.parent.mkdir(parents=True, exist_ok=True)
        capture_stdout_file.write_text(result.stdout, encoding="utf-8")
        print(
            f"[supabase_cli] Target={meta['project_ref']} ({meta['host']}) "
            f"wrote {capture_stdout_file.relative_to(REPO_ROOT)}"
        )
    else:
        if result.stdout:
            print(redact_secrets(result.stdout, dsn))

    if result.stderr:
        print(redact_secrets(result.stderr, dsn), file=sys.stderr)

    return result.returncode


def main() -> int:
    parser = argparse.ArgumentParser(description="RoadSense project-local Supabase CLI runner")
    sub = parser.add_subparsers(dest="command", required=True)

    push_parser = sub.add_parser("push", help="Run supabase db push against RoadSense DB")
    push_parser.add_argument("--dry-run", action="store_true", help="Preview migrations only")

    gen_parser = sub.add_parser("gen-types", help="Generate TypeScript database types")
    gen_parser.add_argument(
        "--out",
        default="src/types/database.generated.ts",
        help="Output path relative to repo root",
    )

    args = parser.parse_args()
    dsn = load_database_url()
    cli_remote_dsn = f"{dsn.split('?')[0]}?sslmode=verify-full"

    if args.command == "push":
        cli_args = [
            "db",
            "push",
            f"--remote={cli_remote_dsn}",
            "--skip-vault",
            "--yes",
        ]
        if args.dry_run:
            cli_args.append("--dry-run")
        return run_cli(cli_args)

    if args.command == "gen-types":
        out_path = REPO_ROOT / args.out
        cli_args = [
            "gen",
            "types",
            "--lang",
            "typescript",
            "--schema",
            "public",
            f"--remote={cli_remote_dsn}",
            "--yes",
        ]
        return run_cli(cli_args, capture_stdout_file=out_path)

    return 1


if __name__ == "__main__":
    raise SystemExit(main())
