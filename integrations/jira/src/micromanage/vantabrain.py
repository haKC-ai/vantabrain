from __future__ import annotations

import hashlib
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import psycopg

from micromanage.config import Config


class VaultError(Exception):
    pass


class VantaBrainWriter:
    def __init__(self, config: Config) -> None:
        self._config = config
        self._vault_path = Path(config.vantabrain.vault_path).expanduser()
        self._dsn = config.vantabrain.neon_dsn

    def _connect(self) -> psycopg.Connection[Any]:
        if not self._dsn:
            raise VaultError(
                "No Neon DSN configured. Set NEON_DSN in your env file or environment."
            )
        return psycopg.connect(self._dsn)

    def ensure_vault_dirs(self) -> None:
        self._vault_path.mkdir(parents=True, exist_ok=True)
        (self._vault_path / "_meta").mkdir(exist_ok=True)
        (self._vault_path / "_sessions").mkdir(exist_ok=True)

    def ticket_dir(self, ticket_key: str) -> Path:
        d = self._vault_path / ticket_key
        d.mkdir(parents=True, exist_ok=True)
        return d

    def session_vault_path(
        self,
        ticket_key: str,
        identity: str,
        date: str | None = None,
    ) -> Path:
        if date is None:
            date = datetime.now(UTC).strftime("%Y%m%d")
        d = self.ticket_dir(ticket_key)
        return d / f"session-{identity}-{date}.md"

    def write_claim(
        self,
        ticket_key: str,
        identity: str,
        plan: list[str],
        eta_minutes: int,
        timestamp: str | None = None,
    ) -> Path:
        if timestamp is None:
            timestamp = datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")

        vault_file = self.session_vault_path(ticket_key, identity)
        date_display = datetime.now(UTC).strftime("%Y-%m-%d")
        plan_text = "\n".join(f"  - {step}" for step in plan)

        content = (
            f"# {ticket_key} / {identity} / {date_display}\n\n"
            f"## Claim\n"
            f"- ts: {timestamp}\n"
            f"- plan:\n{plan_text}\n"
            f"- eta: {eta_minutes}m\n"
        )
        vault_file.write_text(content)
        return vault_file

    def append_progress(
        self,
        ticket_key: str,
        identity: str,
        entry: str,
    ) -> Path:
        vault_file = self.session_vault_path(ticket_key, identity)
        now = datetime.now(UTC).strftime("%H:%M")

        if not vault_file.exists():
            raise VaultError(f"No vault file for {ticket_key}/{identity}. Claim the ticket first.")

        existing = vault_file.read_text()
        if "\n## Progress log\n" not in existing:
            existing += "\n## Progress log\n"

        existing += f"- {now} {entry}\n"
        vault_file.write_text(existing)
        return vault_file

    def write_completion(
        self,
        ticket_key: str,
        identity: str,
        artifacts: list[str],
        verification: str,
    ) -> Path:
        vault_file = self.session_vault_path(ticket_key, identity)
        if not vault_file.exists():
            raise VaultError(f"No vault file for {ticket_key}/{identity}. Claim the ticket first.")

        existing = vault_file.read_text()
        artifacts_text = "\n".join(f"  - {a}" for a in artifacts)
        existing += (
            f"\n## Completion\n- artifacts:\n{artifacts_text}\n- verification: {verification}\n"
        )
        vault_file.write_text(existing)
        return vault_file

    def write_handoff(
        self,
        ticket_key: str,
        identity: str,
        branch: str,
        last_commit: str,
        next_must: list[str],
        gotchas: list[str],
    ) -> Path:
        vault_file = self.session_vault_path(ticket_key, identity)
        if not vault_file.exists():
            raise VaultError(f"No vault file for {ticket_key}/{identity}. Claim the ticket first.")

        existing = vault_file.read_text()
        next_text = "\n".join(f"  - {item}" for item in next_must)
        gotcha_text = "\n".join(f"  - {g}" for g in gotchas) if gotchas else "  - none"
        existing += (
            f"\n## Handoff\n"
            f"- branch: {branch}\n"
            f"- last_commit: {last_commit}\n"
            f"- next_session_must:\n{next_text}\n"
            f"- gotchas:\n{gotcha_text}\n"
        )
        vault_file.write_text(existing)
        return vault_file

    def index_session_log(
        self,
        identity: str,
        ticket_key: str,
        vault_path: Path,
        embedding: list[float] | None = None,
    ) -> None:
        content = vault_path.read_text()
        content_hash = hashlib.sha256(content.encode()).hexdigest()

        with self._connect() as conn:
            if embedding:
                conn.execute(
                    """
                    INSERT INTO vantabrain_session_logs
                        (session_identity, ticket_key, vault_path, content_hash, embedding)
                    VALUES (%s, %s, %s, %s, %s::vector)
                    """,
                    (identity, ticket_key, str(vault_path), content_hash, str(embedding)),
                )
            else:
                conn.execute(
                    """
                    INSERT INTO vantabrain_session_logs
                        (session_identity, ticket_key, vault_path, content_hash)
                    VALUES (%s, %s, %s, %s)
                    """,
                    (identity, ticket_key, str(vault_path), content_hash),
                )

    def compute_embedding(self, text: str) -> list[float]:
        try:
            from sentence_transformers import SentenceTransformer
        except ImportError as e:
            raise VaultError(
                "sentence-transformers not installed. Run: pip install sentence-transformers"
            ) from e

        model = SentenceTransformer(self._config.vantabrain.embedding_model)
        embedding: list[float] = model.encode(text).tolist()
        return embedding
