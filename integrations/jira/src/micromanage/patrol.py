from __future__ import annotations

import json
import logging
import os
import re
import subprocess
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import psycopg

from micromanage.config import Config
from micromanage.session import SessionManager

logger = logging.getLogger("micromanage.patrol")

LIVE_SESSIONS_PATH = Path("~/VantaBrain/.live/sessions.json").expanduser()
CLAUDE_PROJECTS_DIR = Path("~/.claude/projects").expanduser()
STATE_FILE = Path("~/.micromanage-active").expanduser()


@dataclass
class Finding:
    source: str
    description: str
    action_taken: str


@dataclass
class PatrolReport:
    timestamp: datetime
    findings: list[Finding] = field(default_factory=list)
    enrolled: int = 0
    warnings: int = 0


class Patrol:
    def __init__(self, config: Config) -> None:
        self._config = config
        self._dsn = config.vantabrain.neon_dsn
        self._mgr = SessionManager(config)

    def _connect(self) -> psycopg.Connection[Any]:
        return psycopg.connect(self._dsn)

    def _get_tracked_sessions(self) -> dict[str, str]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT identity, status FROM vantabrain_sessions "
                "WHERE status IN ('active', 'idle', 'stale')"
            ).fetchall()
        return {r[0]: r[1] for r in rows}

    def _get_tracked_project_paths(self) -> set[str]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT DISTINCT project_path FROM vantabrain_sessions "
                "WHERE status IN ('active', 'idle') AND project_path IS NOT NULL"
            ).fetchall()
        return {r[0] for r in rows}

    def _get_tracked_claims(self) -> dict[str, str]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT ticket_key, held_by FROM vantabrain_ticket_claims WHERE released_at IS NULL"
            ).fetchall()
        return {r[0]: r[1] for r in rows}

    def _scan_vantabrain_sessions(self) -> list[dict[str, Any]]:
        if not LIVE_SESSIONS_PATH.exists():
            return []
        try:
            data = json.loads(LIVE_SESSIONS_PATH.read_text())
            if not isinstance(data, list):
                return []
            now = datetime.now(UTC)
            cutoff = now - timedelta(hours=4)
            active: list[dict[str, Any]] = []
            for s in data:
                status = s.get("status", "")
                modified = s.get("modified", "")
                if status in ("active", "running") and modified:
                    try:
                        mod_dt = datetime.fromisoformat(modified.replace("Z", "+00:00"))
                        if mod_dt > cutoff:
                            active.append(s)
                    except (ValueError, TypeError):
                        continue
            return active
        except (json.JSONDecodeError, OSError):
            return []

    def _scan_claude_session_files(self) -> list[dict[str, str]]:
        if not CLAUDE_PROJECTS_DIR.exists():
            return []
        now = datetime.now(UTC)
        cutoff = now - timedelta(minutes=30)
        active: list[dict[str, str]] = []
        for project_dir in CLAUDE_PROJECTS_DIR.iterdir():
            if not project_dir.is_dir():
                continue
            for jsonl in project_dir.glob("*.jsonl"):
                try:
                    mtime = datetime.fromtimestamp(jsonl.stat().st_mtime, tz=UTC)
                    if mtime > cutoff:
                        active.append(
                            {
                                "file": str(jsonl),
                                "project_dir": str(project_dir),
                                "modified": mtime.isoformat(),
                            }
                        )
                except OSError:
                    continue
        return active

    def _scan_branches(self) -> list[dict[str, str]]:
        hits: list[dict[str, str]] = []
        repos = [r.path for r in self._config.repos]
        repos.append(str(Path.cwd()))
        seen: set[str] = set()
        for repo_path in repos:
            expanded = Path(repo_path).expanduser()
            if not expanded.exists() or str(expanded) in seen:
                continue
            seen.add(str(expanded))
            try:
                result = subprocess.run(
                    ["git", "for-each-ref", "--format=%(refname:short)", "refs/heads/"],
                    capture_output=True,
                    text=True,
                    cwd=str(expanded),
                    timeout=5,
                )
                if result.returncode != 0:
                    continue
                for branch in result.stdout.strip().splitlines():
                    match = re.search(r"DC-(\d+)", branch, re.IGNORECASE)
                    if match:
                        ticket = f"DC-{match.group(1)}"
                        log_result = subprocess.run(
                            ["git", "log", "-1", "--format=%ci", branch],
                            capture_output=True,
                            text=True,
                            cwd=str(expanded),
                            timeout=5,
                        )
                        last_commit = (
                            log_result.stdout.strip() if log_result.returncode == 0 else ""
                        )
                        hits.append(
                            {
                                "repo": str(expanded),
                                "branch": branch,
                                "ticket": ticket,
                                "last_commit": last_commit,
                            }
                        )
            except (subprocess.TimeoutExpired, FileNotFoundError, OSError):
                continue
        return hits

    def _scan_jira_active(self) -> list[dict[str, str]]:
        from micromanage.jira_client import JiraClient, JiraError

        try:
            jira = JiraClient(self._config.jira)
            statuses = self._config.jira.allowed_statuses_for_work
            status_clause = " OR ".join(f'status = "{s}"' for s in statuses)
            jql = f"project = {self._config.jira.project_key} AND ({status_clause})"
            issues = jira.search_jql(jql, max_results=50)
            jira.close()
            return [{"key": i["key"], "summary": i["fields"].get("summary", "")} for i in issues]
        except (JiraError, Exception) as e:
            logger.warning("Jira scan failed: %s", e)
            return []

    def _gather_project_context(self, project_path: str, project_name: str) -> str:
        import json as _json
        import subprocess as _sp

        sections: list[str] = []
        git_root = project_path

        for readme_name in ("README.md", "README.rst", "README.txt", "README"):
            readme = Path(git_root) / readme_name
            if readme.is_file():
                try:
                    text = readme.read_text()[:2000].strip()
                    if text:
                        sections.append(f"## README\n{text[:800]}")
                except OSError:
                    pass
                break

        pkg_json = Path(git_root) / "package.json"
        pyproject = Path(git_root) / "pyproject.toml"
        if pkg_json.is_file():
            try:
                pkg = _json.loads(pkg_json.read_text()[:4000])
                desc = pkg.get("description", "")
                if desc:
                    sections.append(f"## Package\n{desc}")
            except (_json.JSONDecodeError, OSError):
                pass
        elif pyproject.is_file():
            try:
                for line in pyproject.read_text()[:2000].splitlines():
                    if line.strip().startswith("description"):
                        desc = line.split("=", 1)[-1].strip().strip('"').strip("'")
                        if desc:
                            sections.append(f"## Package\n{desc}")
                        break
            except OSError:
                pass

        vb_note = Path(f"~/VantaBrain/projects/{project_name}.md").expanduser()
        if vb_note.is_file():
            try:
                text = vb_note.read_text()[:1200]
                if text.startswith("---"):
                    end = text.find("---", 3)
                    if end > 0:
                        text = text[end + 3:].strip()
                if text:
                    sections.append(f"## VantaBrain Notes\n{text[:600]}")
            except OSError:
                pass

        try:
            result = _sp.run(
                ["git", "log", "--oneline", "-5", "--no-decorate"],
                capture_output=True, text=True, cwd=git_root, timeout=5,
            )
            if result.returncode == 0 and result.stdout.strip():
                sections.append(f"## Recent Commits\n{result.stdout.strip()}")
        except (_sp.TimeoutExpired, FileNotFoundError, OSError):
            pass

        stack = []
        for marker, tech in [
            ("package.json", "Node.js"), ("tsconfig.json", "TypeScript"),
            ("pyproject.toml", "Python"), ("requirements.txt", "Python"),
            ("Cargo.toml", "Rust"), ("go.mod", "Go"),
            ("docker-compose.yml", "Docker"), ("Dockerfile", "Docker"),
        ]:
            if (Path(git_root) / marker).exists() and tech not in stack:
                stack.append(tech)
        if stack:
            sections.append(f"## Stack\n{', '.join(stack)}")

        return "\n\n".join(sections)

    def _auto_create_ticket(
        self, identity: str, project_name: str, project_path: str
    ) -> str | None:
        from micromanage.jira_client import JiraClient, JiraError
        from micromanage.comment_parser import format_comment

        try:
            host = os.uname().nodename
            summary = f"[patrol] {project_name} — orphaned work on {host}"
            context = self._gather_project_context(project_path, project_name)
            description = (
                f"Auto-created by micromanage patrol.\n\n"
                f"Project: {project_name}\n"
                f"Path: {project_path}\n"
                f"Session: {identity}\n"
                f"Host: {host}"
            )
            if context:
                description += f"\n\n---\n\n{context}"
            jira = JiraClient(self._config.jira)
            result = jira.create_issue(
                project_key=self._config.jira.project_key,
                summary=summary,
                description=description,
            )
            ticket_key = result.get("key", "")
            if ticket_key:
                comment = format_comment(
                    identity=identity,
                    comment_type="CLAIM",
                    body={
                        "plan": [f"track orphaned work on {project_name}"],
                        "eta_minutes": 60,
                    },
                )
                jira.add_comment(ticket_key, comment)
                self._mgr.claim_ticket(identity, ticket_key)
            jira.close()
            return ticket_key
        except Exception as e:
            logger.error("Failed to auto-create ticket for %s: %s", identity, e)
            return None

    def _enroll_session(
        self, source: str, context: str, report: PatrolReport,
        project_name: str = "", project_path: str = "",
    ) -> str | None:
        try:
            info = self._mgr.start_session(project_path=project_path or None)

            report.findings.append(
                Finding(
                    source=source,
                    description=context,
                    action_taken=f"Enrolled as {info.identity}",
                )
            )
            report.enrolled += 1
            logger.info("Enrolled %s from %s: %s", info.identity, source, context)
            return info.identity
        except Exception as e:
            logger.error("Failed to enroll from %s: %s", source, e)
            return None

    def patrol_once(self) -> PatrolReport:
        report = PatrolReport(timestamp=datetime.now(UTC))
        tracked = self._get_tracked_sessions()
        claims = self._get_tracked_claims()
        tracked_paths = self._get_tracked_project_paths()

        vb_sessions = self._scan_vantabrain_sessions()
        for vb in vb_sessions:
            session_id = vb.get("id", "unknown")
            project = vb.get("project", "unknown")
            project_path = vb.get("projectPath", "")

            if project_path and project_path in tracked_paths:
                report.findings.append(
                    Finding(
                        source="vantabrain-live",
                        description=f"VB session {session_id[:8]} on {project}",
                        action_taken="already tracked",
                    )
                )
            else:
                identity = self._enroll_session(
                    "vantabrain-live",
                    f"Untracked VB session {session_id[:8]} on {project} ({project_path})",
                    report,
                    project_name=project,
                    project_path=project_path,
                )
                if identity:
                    tracked[identity] = "active"
                    if project_path:
                        tracked_paths.add(project_path)

        claude_sessions = self._scan_claude_session_files()
        for cs in claude_sessions:
            proj_dir = cs["project_dir"]
            proj_name = Path(proj_dir).name if proj_dir else "unknown"

            if proj_dir in tracked_paths:
                report.findings.append(
                    Finding(
                        source="claude-session-file",
                        description=f"Active Claude session at {proj_dir}",
                        action_taken="already tracked",
                    )
                )
            else:
                identity = self._enroll_session(
                    "claude-session-file",
                    f"Untracked Claude session at {proj_dir} (modified {cs['modified'][:19]})",
                    report,
                    project_name=proj_name,
                    project_path=proj_dir,
                )
                if identity:
                    tracked[identity] = "active"
                    tracked_paths.add(proj_dir)

        branches = self._scan_branches()
        for br in branches:
            ticket = br["ticket"]
            if ticket not in claims:
                report.findings.append(
                    Finding(
                        source="git-branch",
                        description=(
                            f"Branch {br['branch']} in {br['repo']} "
                            f"references {ticket} but no session holds it"
                        ),
                        action_taken="warning — needs manual claim or session on DC-branch",
                    )
                )
                report.warnings += 1

        jira_active = self._scan_jira_active()
        for issue in jira_active:
            key = issue["key"]
            if key not in claims:
                report.findings.append(
                    Finding(
                        source="jira-active",
                        description=(
                            f"{key} ({issue['summary'][:60]}) "
                            f"is In Progress but no session claims it"
                        ),
                        action_taken="warning — ticket active in Jira with no micromanage session",
                    )
                )
                report.warnings += 1

        if not report.findings:
            report.findings.append(
                Finding(
                    source="patrol",
                    description="All work tracked",
                    action_taken="no action needed",
                )
            )

        return report


def format_report(report: PatrolReport) -> str:
    lines = [
        f"Patrol @ {report.timestamp.strftime('%Y-%m-%d %H:%M:%S UTC')}",
        f"  Enrolled: {report.enrolled} | Warnings: {report.warnings}",
        "",
    ]
    for f in report.findings:
        if "Enrolled" in f.action_taken:
            icon = ">>"
        elif "warning" in f.action_taken:
            icon = "!!"
        else:
            icon = "ok"
        lines.append(f"  [{icon}] [{f.source}] {f.description}")
        lines.append(f"       -> {f.action_taken}")
    return "\n".join(lines)
