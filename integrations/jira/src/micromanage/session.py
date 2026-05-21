from __future__ import annotations

import os
import random
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

import psycopg

from micromanage.config import Config


@dataclass
class SessionInfo:
    identity: str
    session_uuid: str
    started_at: datetime
    last_heartbeat: datetime
    status: str
    current_ticket: str | None
    host: str
    started_by: str | None
    project_path: str | None = None


class SessionError(Exception):
    pass


class SessionManager:
    def __init__(self, config: Config) -> None:
        self._config = config
        self._dsn = config.vantabrain.neon_dsn

    def _connect(self) -> psycopg.Connection[Any]:
        if not self._dsn:
            raise SessionError(
                "No Neon DSN configured. Set NEON_DSN in your env file or environment. "
                "Run 'dc doctor' to verify connectivity."
            )
        return psycopg.connect(self._dsn)

    def generate_identity(self) -> str:
        prefix = self._config.sessions.identity_prefix
        with self._connect() as conn:
            active_ids = {
                row[0]
                for row in conn.execute(
                    "SELECT identity FROM vantabrain_sessions "
                    "WHERE status IN ('active', 'idle', 'stale')"
                ).fetchall()
            }

        for _ in range(1000):
            n = random.randint(1, 9999)
            candidate = f"{prefix}{n}"
            if candidate not in active_ids:
                return candidate

        raise SessionError(
            "Could not generate a unique identity after 1000 attempts. "
            "Release some stale sessions first."
        )

    def start_session(
        self, identity: str | None = None, project_path: str | None = None,
    ) -> SessionInfo:
        if identity is None:
            identity = self.generate_identity()

        now = datetime.now(UTC)
        session_uuid = str(uuid.uuid4())
        host = os.uname().nodename
        started_by = os.environ.get("USER", "unknown")

        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO vantabrain_sessions
                    (identity, session_uuid, started_at, last_heartbeat, status,
                     current_ticket, claude_code_pid, host, started_by, project_path)
                VALUES (%s, %s, %s, %s, 'active', NULL, %s, %s, %s, %s)
                """,
                (identity, session_uuid, now, now, os.getpid(), host, started_by, project_path),
            )

        return SessionInfo(
            identity=identity,
            session_uuid=session_uuid,
            started_at=now,
            last_heartbeat=now,
            status="active",
            current_ticket=None,
            host=host,
            started_by=started_by,
            project_path=project_path,
        )

    def heartbeat(self, identity: str) -> None:
        now = datetime.now(UTC)
        with self._connect() as conn:
            result = conn.execute(
                """
                UPDATE vantabrain_sessions
                SET last_heartbeat = %s, status = 'active'
                WHERE identity = %s AND status IN ('active', 'idle')
                """,
                (now, identity),
            )
            if result.rowcount == 0:
                raise SessionError(
                    f"Session '{identity}' not found or not in active/idle state. "
                    f"Run 'dc session list' to check status."
                )

    def end_session(self, identity: str, status: str = "completed") -> None:
        valid_end = {"completed", "handoff"}
        if status not in valid_end:
            raise SessionError(f"End status must be 'completed' or 'handoff', got '{status}'.")

        now = datetime.now(UTC)
        with self._connect() as conn:
            result = conn.execute(
                """
                UPDATE vantabrain_sessions
                SET status = %s, ended_at = %s
                WHERE identity = %s AND status IN ('active', 'idle', 'stale')
                """,
                (status, now, identity),
            )
            if result.rowcount == 0:
                raise SessionError(f"Session '{identity}' not found or already ended.")

            if status == "completed":
                conn.execute(
                    """
                    UPDATE vantabrain_sessions SET current_ticket = NULL
                    WHERE identity = %s
                    """,
                    (identity,),
                )
                conn.execute(
                    """
                    UPDATE vantabrain_ticket_claims
                    SET released_at = %s, release_reason = %s
                    WHERE held_by = %s AND released_at IS NULL
                    """,
                    (now, "session completed — work done", identity),
                )

    def release_session(self, identity: str) -> None:
        now = datetime.now(UTC)
        with self._connect() as conn:
            conn.execute(
                """
                UPDATE vantabrain_sessions
                SET status = 'orphaned', ended_at = %s
                WHERE identity = %s AND status IN ('active', 'idle', 'stale', 'dirty')
                """,
                (now, identity),
            )
            conn.execute(
                """
                UPDATE vantabrain_ticket_claims
                SET released_at = %s, release_reason = 'session released manually'
                WHERE held_by = %s AND released_at IS NULL
                """,
                (now, identity),
            )

    def revive_session(self, identity: str) -> None:
        now = datetime.now(UTC)
        with self._connect() as conn:
            result = conn.execute(
                """
                UPDATE vantabrain_sessions
                SET status = 'active', last_heartbeat = %s, ended_at = NULL
                WHERE identity = %s AND status IN ('stale', 'dirty')
                """,
                (now, identity),
            )
            if result.rowcount == 0:
                raise SessionError(f"Session '{identity}' not found or not in stale/dirty state.")

    def claim_ticket(self, identity: str, ticket_key: str) -> None:
        now = datetime.now(UTC)
        with self._connect() as conn:
            existing = conn.execute(
                "SELECT held_by FROM vantabrain_ticket_claims "
                "WHERE ticket_key = %s AND released_at IS NULL",
                (ticket_key,),
            ).fetchone()

            if existing:
                raise SessionError(
                    f"Ticket {ticket_key} already held by '{existing[0]}'. "
                    f"Release it first with 'dc ticket force-release {ticket_key}'."
                )

            conn.execute(
                """
                INSERT INTO vantabrain_ticket_claims (ticket_key, held_by, claimed_at)
                VALUES (%s, %s, %s)
                ON CONFLICT (ticket_key) DO UPDATE
                SET held_by = %s, claimed_at = %s, released_at = NULL, release_reason = NULL
                """,
                (ticket_key, identity, now, identity, now),
            )
            conn.execute(
                "UPDATE vantabrain_sessions SET current_ticket = %s WHERE identity = %s",
                (ticket_key, identity),
            )

    def force_release_ticket(self, ticket_key: str, reason: str = "") -> None:
        now = datetime.now(UTC)
        release_reason = reason or "force released"
        with self._connect() as conn:
            result = conn.execute(
                """
                UPDATE vantabrain_ticket_claims
                SET released_at = %s, release_reason = %s
                WHERE ticket_key = %s AND released_at IS NULL
                """,
                (now, release_reason, ticket_key),
            )
            if result.rowcount == 0:
                raise SessionError(f"Ticket {ticket_key} is not currently held by any session.")

            conn.execute(
                "UPDATE vantabrain_sessions SET current_ticket = NULL WHERE current_ticket = %s",
                (ticket_key,),
            )

    def list_sessions(
        self,
        status_filter: str | None = None,
    ) -> list[SessionInfo]:
        query = (
            "SELECT identity, session_uuid, started_at, last_heartbeat, "
            "status, current_ticket, host, started_by, project_path FROM vantabrain_sessions"
        )
        params: list[Any] = []

        if status_filter:
            query += " WHERE status = %s"
            params.append(status_filter)

        query += " ORDER BY last_heartbeat DESC"

        with self._connect() as conn:
            rows = conn.execute(query, params).fetchall()

        return [
            SessionInfo(
                identity=r[0],
                session_uuid=r[1],
                started_at=r[2],
                last_heartbeat=r[3],
                status=r[4],
                current_ticket=r[5],
                host=r[6],
                started_by=r[7],
                project_path=r[8],
            )
            for r in rows
        ]

    def get_stale_and_dirty(self) -> list[SessionInfo]:
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT identity, session_uuid, started_at, last_heartbeat, status,
                       current_ticket, host, started_by, project_path
                FROM vantabrain_sessions
                WHERE status IN ('stale', 'dirty')
                ORDER BY last_heartbeat ASC
                """,
            ).fetchall()

        return [
            SessionInfo(
                identity=r[0],
                session_uuid=r[1],
                started_at=r[2],
                last_heartbeat=r[3],
                status=r[4],
                current_ticket=r[5],
                host=r[6],
                started_by=r[7],
                project_path=r[8],
            )
            for r in rows
        ]

    def reap_stale_sessions(self, stale_threshold_minutes: int = 30) -> list[SessionInfo]:
        now = datetime.now(UTC)
        cutoff = now - timedelta(minutes=stale_threshold_minutes)
        reaped: list[SessionInfo] = []

        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT identity, session_uuid, started_at, last_heartbeat, status,
                       current_ticket, host, started_by, project_path
                FROM vantabrain_sessions
                WHERE status IN ('active', 'idle') AND last_heartbeat < %s
                ORDER BY last_heartbeat ASC
                """,
                (cutoff,),
            ).fetchall()

            for r in rows:
                info = SessionInfo(
                    identity=r[0], session_uuid=r[1], started_at=r[2],
                    last_heartbeat=r[3], status=r[4], current_ticket=r[5],
                    host=r[6], started_by=r[7], project_path=r[8],
                )
                conn.execute(
                    "UPDATE vantabrain_sessions SET status = 'stale', ended_at = %s WHERE identity = %s",
                    (now, info.identity),
                )
                conn.execute(
                    """
                    UPDATE vantabrain_ticket_claims
                    SET released_at = %s, release_reason = 'auto-reaped: no heartbeat for %s+ minutes'
                    WHERE held_by = %s AND released_at IS NULL
                    """,
                    (now, str(stale_threshold_minutes), info.identity),
                )
                conn.execute(
                    "UPDATE vantabrain_sessions SET current_ticket = NULL WHERE identity = %s",
                    (info.identity,),
                )
                reaped.append(info)

        return reaped

    def get_collisions(self, project_path: str, exclude_identity: str) -> list[SessionInfo]:
        if not project_path:
            return []
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT identity, session_uuid, started_at, last_heartbeat, status,
                       current_ticket, host, started_by, project_path
                FROM vantabrain_sessions
                WHERE project_path = %s
                  AND identity != %s
                  AND status IN ('active', 'idle')
                ORDER BY last_heartbeat DESC
                """,
                (project_path, exclude_identity),
            ).fetchall()
        return [
            SessionInfo(
                identity=r[0], session_uuid=r[1], started_at=r[2],
                last_heartbeat=r[3], status=r[4], current_ticket=r[5],
                host=r[6], started_by=r[7], project_path=r[8],
            )
            for r in rows
        ]

    def get_ticket_holder(self, ticket_key: str) -> str | None:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT held_by FROM vantabrain_ticket_claims "
                "WHERE ticket_key = %s AND released_at IS NULL",
                (ticket_key,),
            ).fetchone()
        return row[0] if row else None
