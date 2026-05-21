from __future__ import annotations

from pathlib import Path
from typing import Any

import psycopg

MIGRATIONS_DIR = Path(__file__).resolve().parent.parent.parent / "sql" / "migrations"


def _ensure_schema_migrations(conn: psycopg.Connection[Any]) -> None:
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS schema_migrations (
            version TEXT PRIMARY KEY,
            applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )
        """
    )


def _get_applied(conn: psycopg.Connection[Any]) -> set[str]:
    rows = conn.execute("SELECT version FROM schema_migrations").fetchall()
    return {row[0] for row in rows}


def run_migrations(dsn: str) -> list[str]:
    applied_list: list[str] = []
    sql_files = sorted(MIGRATIONS_DIR.glob("*.sql"))

    if not sql_files:
        return applied_list

    with psycopg.connect(dsn) as conn:
        _ensure_schema_migrations(conn)
        already_applied = _get_applied(conn)

        for sql_file in sql_files:
            version = sql_file.stem
            if version in already_applied:
                continue

            sql = sql_file.read_text()
            conn.execute(sql)
            conn.execute(
                "INSERT INTO schema_migrations (version) VALUES (%s)",
                (version,),
            )
            applied_list.append(version)

    return applied_list
