from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from micromanage.jira_client import JiraClient

BAR_WIDTH = 20
DONE_STATUSES = {"done", "closed", "resolved", "complete", "completed"}


@dataclass
class EpicProgress:
    key: str
    summary: str
    status: str
    total_children: int
    done_children: int

    @property
    def progress_pct(self) -> int:
        if self.total_children == 0:
            return 0
        return min(100, int(self.done_children * 100 / self.total_children))

    @property
    def progress_bar(self) -> str:
        filled = int(BAR_WIDTH * self.progress_pct / 100)
        return "\u2588" * filled + "\u2591" * (BAR_WIDTH - filled)


def _is_done(issue: dict[str, Any]) -> bool:
    status_name: str = (
        issue.get("fields", {}).get("status", {}).get("name", "") or ""
    )
    return status_name.lower() in DONE_STATUSES


def fetch_epic_progress(
    jira: JiraClient,
    project_key: str,
    active_only: bool = True,
) -> list[EpicProgress]:
    """Fetch epics from Jira and compute child progress for each."""
    jql = f"project = {project_key} AND issuetype = Epic"
    if active_only:
        jql += " AND statusCategory != Done"
    jql += " ORDER BY created ASC"

    epics = jira.search_jql(jql, max_results=100)

    result: list[EpicProgress] = []
    for epic in epics:
        key: str = epic["key"]
        summary: str = epic.get("fields", {}).get("summary", "")
        status: str = epic.get("fields", {}).get("status", {}).get("name", "")

        children = jira.get_epic_children(key)
        total = len(children)
        done = sum(1 for c in children if _is_done(c))

        result.append(
            EpicProgress(
                key=key,
                summary=summary,
                status=status,
                total_children=total,
                done_children=done,
            )
        )

    return result


def render_roadmap(epics: list[EpicProgress]) -> str:
    """Return a formatted terminal roadmap string."""
    lines: list[str] = []
    lines.append("ROADMAP")
    lines.append("=" * 70)

    if not epics:
        lines.append("  (no epics found)")
        return "\n".join(lines)

    sorted_epics = sorted(epics, key=lambda e: e.progress_pct, reverse=True)

    for epic in sorted_epics:
        pct = epic.progress_pct
        bar = epic.progress_bar
        summary = epic.summary[:38] if len(epic.summary) > 38 else epic.summary
        children_str = f"{epic.done_children}/{epic.total_children}"
        lines.append(
            f"  {epic.key:<12} [{bar}] {pct:>3}%  {children_str:>7}  {summary}"
        )
        lines.append(f"               status: {epic.status}")

    lines.append("")
    lines.append(f"  {len(epics)} epic(s) shown.")
    return "\n".join(lines)
