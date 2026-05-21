from __future__ import annotations

import pytest

from micromanage.config import (
    Config,
    DuplicateHuntConfig,
    JiraConfig,
    SessionConfig,
    VantaBrainConfig,
)


@pytest.fixture
def sample_config() -> Config:
    return Config(
        jira=JiraConfig(
            url="https://example.atlassian.net",
            project_key="PROJ",
            env_file="~/.env_jira",
            allowed_statuses_for_work=["In Progress"],
            api_key="test-key",
            org_id="test-org",
            user_email="test@example.com",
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
        deployable_paths=["**/terraform/**", "**/k8s/**", "deploy/**", "infra/**"],
        repos=[],
    )
