from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import yaml

DEFAULT_CONFIG_PATH = Path("~/.config/micromanage/config.yaml").expanduser()


def _default_vault_path() -> str:
    xdg = os.environ.get("XDG_DATA_HOME")
    if xdg:
        return str(Path(xdg) / "vantabrain" / "vault")
    return "~/vault/vantabrain"


DEFAULT_CONFIG: dict[str, Any] = {
    "jira": {
        # Required. Set via config.yaml or JIRA_URL env. No internal default.
        "url": "",
        # Required. Set via config.yaml or JIRA_PROJECT_KEY env. No default —
        # we fail loud if unset rather than write tickets into a stranger's
        # project.
        "project_key": "",
        "env_file": "~/.env_jira",
        "allowed_statuses_for_work": ["In Progress"],
    },
    "vantabrain": {
        "neon_env_file": "~/.env_vantabrain",
        "vault_path": _default_vault_path(),
        "embedding_model": "sentence-transformers/all-MiniLM-L6-v2",
    },
    "sessions": {
        "identity_prefix": "Agent",
        "heartbeat_interval_seconds": 120,
        "idle_after_minutes": 15,
        "stale_after_minutes": 120,
        "identity_recycle_days": 30,
    },
    "duplicate_hunt": {
        "vector_similarity_threshold": 0.80,
        "jql_template": 'project = {project_key} AND text ~ "{keywords}"',
        "git_grep_days": 90,
    },
    "deployable_paths": [
        "**/terraform/**",
        "**/k8s/**",
        "deploy/**",
        "infra/**",
    ],
    "repos": [],
}


@dataclass(frozen=True)
class JiraConfig:
    url: str
    project_key: str
    env_file: str
    allowed_statuses_for_work: list[str]
    api_key: str = ""
    org_id: str = ""
    user_email: str = ""


@dataclass(frozen=True)
class VantaBrainConfig:
    neon_env_file: str
    vault_path: str
    embedding_model: str
    neon_dsn: str = ""


@dataclass(frozen=True)
class SessionConfig:
    identity_prefix: str
    heartbeat_interval_seconds: int
    idle_after_minutes: int
    stale_after_minutes: int
    identity_recycle_days: int


@dataclass(frozen=True)
class DuplicateHuntConfig:
    vector_similarity_threshold: float
    jql_template: str
    git_grep_days: int


@dataclass(frozen=True)
class RepoEntry:
    path: str


@dataclass(frozen=True)
class Config:
    jira: JiraConfig
    vantabrain: VantaBrainConfig
    sessions: SessionConfig
    duplicate_hunt: DuplicateHuntConfig
    deployable_paths: list[str]
    repos: list[RepoEntry]


def _read_env_file(path: str) -> dict[str, str]:
    expanded = Path(path).expanduser()
    if not expanded.exists():
        return {}
    env: dict[str, str] = {}
    for line in expanded.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        if "=" in line:
            key, _, value = line.partition("=")
            env[key.strip()] = value.strip()
    return env


def load_config(config_path: Path | None = None) -> Config:
    path = config_path or DEFAULT_CONFIG_PATH
    if path.exists():
        raw = yaml.safe_load(path.read_text()) or {}
    else:
        raw = {}

    merged: dict[str, Any] = {}
    for key, default_val in DEFAULT_CONFIG.items():
        if isinstance(default_val, dict):
            merged[key] = {**default_val, **(raw.get(key) or {})}
        else:
            merged[key] = raw.get(key, default_val)

    jira_env = _read_env_file(merged["jira"]["env_file"])
    vb_env = _read_env_file(merged["vantabrain"]["neon_env_file"])

    jira_url = merged["jira"]["url"] or os.environ.get("JIRA_URL", "")
    jira_project_key = merged["jira"]["project_key"] or os.environ.get("JIRA_PROJECT_KEY", "")

    jira_cfg = JiraConfig(
        url=jira_url,
        project_key=jira_project_key,
        env_file=merged["jira"]["env_file"],
        allowed_statuses_for_work=merged["jira"]["allowed_statuses_for_work"],
        api_key=jira_env.get("JIRA_API_KEY", os.environ.get("JIRA_API_KEY", "")),
        org_id=jira_env.get("JIRA_ORG_ID", os.environ.get("JIRA_ORG_ID", "")),
        user_email=jira_env.get("JIRA_USER_EMAIL", os.environ.get("JIRA_USER_EMAIL", "")),
    )

    # DATABASE_URL is the canonical name; NEON_DSN is accepted as an alias.
    neon_dsn = (
        vb_env.get("DATABASE_URL")
        or jira_env.get("DATABASE_URL")
        or os.environ.get("DATABASE_URL")
        or vb_env.get("NEON_DSN")
        or jira_env.get("NEON_DSN")
        or os.environ.get("NEON_DSN", "")
    )

    vb_cfg = VantaBrainConfig(
        neon_env_file=merged["vantabrain"]["neon_env_file"],
        vault_path=merged["vantabrain"]["vault_path"],
        embedding_model=merged["vantabrain"]["embedding_model"],
        neon_dsn=neon_dsn,
    )

    sess_cfg = SessionConfig(**merged["sessions"])
    dh_cfg = DuplicateHuntConfig(**merged["duplicate_hunt"])

    repos_raw: list[dict[str, str]] = merged.get("repos") or []
    repos = [RepoEntry(path=r["path"]) for r in repos_raw if "path" in r]

    return Config(
        jira=jira_cfg,
        vantabrain=vb_cfg,
        sessions=sess_cfg,
        duplicate_hunt=dh_cfg,
        deployable_paths=merged.get("deployable_paths", []),
        repos=repos,
    )


def write_default_config(config_path: Path | None = None) -> Path:
    path = config_path or DEFAULT_CONFIG_PATH
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(yaml.dump(DEFAULT_CONFIG, default_flow_style=False, sort_keys=False))
    return path
