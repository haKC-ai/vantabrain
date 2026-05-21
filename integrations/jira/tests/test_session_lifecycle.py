from __future__ import annotations

from unittest.mock import MagicMock, patch

import pytest

from micromanage.config import (
    Config,
    DuplicateHuntConfig,
    JiraConfig,
    SessionConfig,
    VantaBrainConfig,
)
from micromanage.session import SessionError, SessionManager


@pytest.fixture
def config() -> Config:
    return Config(
        jira=JiraConfig(
            url="https://example.atlassian.net",
            project_key="PROJ",
            env_file="~/.env_jira",
            allowed_statuses_for_work=["In Progress"],
        ),
        vantabrain=VantaBrainConfig(
            neon_env_file="~/.env_vantabrain",
            vault_path="/tmp/test-vault",
            embedding_model="sentence-transformers/all-MiniLM-L6-v2",
            neon_dsn="postgresql://test:test@localhost/test",
        ),
        sessions=SessionConfig(
            identity_prefix="Agent",
            heartbeat_interval_seconds=120,
            idle_after_minutes=15,
            stale_after_minutes=120,
            identity_recycle_days=30,
        ),
        duplicate_hunt=DuplicateHuntConfig(
            vector_similarity_threshold=0.80,
            jql_template='project = {project_key} AND text ~ "{keywords}"',
            git_grep_days=90,
        ),
        deployable_paths=[],
        repos=[],
    )


class TestGenerateIdentity:
    def test_format(self, config: Config) -> None:
        mgr = SessionManager(config)
        mock_conn = MagicMock()
        mock_conn.execute.return_value.fetchall.return_value = []
        mock_conn.__enter__ = MagicMock(return_value=mock_conn)
        mock_conn.__exit__ = MagicMock(return_value=False)

        with patch.object(mgr, "_connect", return_value=mock_conn):
            identity = mgr.generate_identity()

        assert identity.startswith("Agent")
        num_part = identity.replace("Agent", "")
        assert num_part.isdigit()
        assert 1 <= int(num_part) <= 9999

    def test_avoids_active_identities(self, config: Config) -> None:
        mgr = SessionManager(config)
        mock_conn = MagicMock()
        active = [(f"Agent{i}",) for i in range(1, 9000)]
        mock_conn.execute.return_value.fetchall.return_value = active
        mock_conn.__enter__ = MagicMock(return_value=mock_conn)
        mock_conn.__exit__ = MagicMock(return_value=False)

        with patch.object(mgr, "_connect", return_value=mock_conn):
            identity = mgr.generate_identity()
            num = int(identity.replace("Agent", ""))
            assert num >= 9000


class TestSessionNoDb:
    def test_no_dsn_raises(self) -> None:
        config = Config(
            jira=JiraConfig(
                url="https://example.atlassian.net",
                project_key="PROJ",
                env_file="~/.env_jira",
                allowed_statuses_for_work=["In Progress"],
            ),
            vantabrain=VantaBrainConfig(
                neon_env_file="~/.env_vantabrain",
                vault_path="/tmp/test-vault",
                embedding_model="sentence-transformers/all-MiniLM-L6-v2",
                neon_dsn="",
            ),
            sessions=SessionConfig(
                identity_prefix="Agent",
                heartbeat_interval_seconds=120,
                idle_after_minutes=15,
                stale_after_minutes=120,
                identity_recycle_days=30,
            ),
            duplicate_hunt=DuplicateHuntConfig(
                vector_similarity_threshold=0.80,
                jql_template='project = {project_key} AND text ~ "{keywords}"',
                git_grep_days=90,
            ),
            deployable_paths=[],
            repos=[],
        )
        mgr = SessionManager(config)
        with pytest.raises(SessionError, match="No Neon DSN"):
            mgr.start_session("TestSession")


class TestEndSession:
    def test_invalid_status_rejected(self, config: Config) -> None:
        mgr = SessionManager(config)
        with pytest.raises(SessionError, match="'completed' or 'handoff'"):
            mgr.end_session("Agent1", "invalid")


class TestStateTransitions:
    def test_heartbeat_updates_status(self, config: Config) -> None:
        mgr = SessionManager(config)
        mock_conn = MagicMock()
        mock_result = MagicMock()
        mock_result.rowcount = 1
        mock_conn.execute.return_value = mock_result
        mock_conn.__enter__ = MagicMock(return_value=mock_conn)
        mock_conn.__exit__ = MagicMock(return_value=False)

        with patch.object(mgr, "_connect", return_value=mock_conn):
            mgr.heartbeat("Agent42")

        call_args = mock_conn.execute.call_args
        assert "SET last_heartbeat" in call_args[0][0]
        assert "status = 'active'" in call_args[0][0]

    def test_heartbeat_not_found(self, config: Config) -> None:
        mgr = SessionManager(config)
        mock_conn = MagicMock()
        mock_result = MagicMock()
        mock_result.rowcount = 0
        mock_conn.execute.return_value = mock_result
        mock_conn.__enter__ = MagicMock(return_value=mock_conn)
        mock_conn.__exit__ = MagicMock(return_value=False)

        with (
            patch.object(mgr, "_connect", return_value=mock_conn),
            pytest.raises(SessionError, match="not found"),
        ):
            mgr.heartbeat("AgentGhost")
