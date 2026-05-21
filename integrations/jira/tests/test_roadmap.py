from __future__ import annotations

from unittest.mock import MagicMock

import pytest

from micromanage.roadmap import (
    BAR_WIDTH,
    EpicProgress,
    fetch_epic_progress,
    render_roadmap,
)


def _make_issue(
    key: str,
    summary: str,
    status_name: str,
    issue_type: str = "Task",
) -> dict:
    return {
        "key": key,
        "fields": {
            "summary": summary,
            "status": {"name": status_name},
            "issuetype": {"name": issue_type},
        },
    }


class TestEpicProgressPct:
    def test_zero_children_is_zero_pct(self) -> None:
        ep = EpicProgress(key="PROJ-1", summary="Epic", status="In Progress", total_children=0, done_children=0)
        assert ep.progress_pct == 0

    def test_half_done_is_50_pct(self) -> None:
        ep = EpicProgress(key="PROJ-1", summary="Epic", status="In Progress", total_children=10, done_children=5)
        assert ep.progress_pct == 50

    def test_all_done_is_100_pct(self) -> None:
        ep = EpicProgress(key="PROJ-1", summary="Epic", status="Done", total_children=4, done_children=4)
        assert ep.progress_pct == 100

    def test_rounds_down(self) -> None:
        ep = EpicProgress(key="PROJ-1", summary="Epic", status="In Progress", total_children=3, done_children=1)
        # 1/3 = 33.33 -> 33
        assert ep.progress_pct == 33

    def test_never_exceeds_100(self) -> None:
        ep = EpicProgress(key="PROJ-1", summary="Epic", status="Done", total_children=2, done_children=99)
        assert ep.progress_pct == 100


class TestEpicProgressBar:
    def test_zero_pct_bar_is_all_empty(self) -> None:
        ep = EpicProgress(key="PROJ-1", summary="Epic", status="To Do", total_children=5, done_children=0)
        bar = ep.progress_bar
        assert len(bar) == BAR_WIDTH
        assert "\u2588" not in bar
        assert bar == "\u2591" * BAR_WIDTH

    def test_100_pct_bar_is_all_filled(self) -> None:
        ep = EpicProgress(key="PROJ-1", summary="Epic", status="Done", total_children=5, done_children=5)
        bar = ep.progress_bar
        assert len(bar) == BAR_WIDTH
        assert "\u2591" not in bar
        assert bar == "\u2588" * BAR_WIDTH

    def test_50_pct_bar_is_half_filled(self) -> None:
        ep = EpicProgress(key="PROJ-1", summary="Epic", status="In Progress", total_children=2, done_children=1)
        bar = ep.progress_bar
        assert len(bar) == BAR_WIDTH
        half = BAR_WIDTH // 2
        assert bar == "\u2588" * half + "\u2591" * half

    def test_bar_length_is_always_bar_width(self) -> None:
        for pct_done in range(0, 11):
            ep = EpicProgress(key="PROJ-1", summary="E", status="s", total_children=10, done_children=pct_done)
            assert len(ep.progress_bar) == BAR_WIDTH


class TestRenderRoadmap:
    def test_empty_epics_shows_placeholder(self) -> None:
        output = render_roadmap([])
        assert "no epics found" in output
        assert "ROADMAP" in output

    def test_single_epic_shows_key_and_summary(self) -> None:
        ep = EpicProgress(key="PROJ-10", summary="Build auth module", status="In Progress", total_children=4, done_children=2)
        output = render_roadmap([ep])
        assert "PROJ-10" in output
        assert "Build auth module" in output
        assert "50%" in output
        assert "2/4" in output
        assert "In Progress" in output

    def test_multiple_epics_sorted_by_progress_descending(self) -> None:
        epics = [
            EpicProgress(key="PROJ-1", summary="Alpha", status="To Do", total_children=10, done_children=1),
            EpicProgress(key="PROJ-2", summary="Beta", status="In Progress", total_children=10, done_children=9),
            EpicProgress(key="PROJ-3", summary="Gamma", status="In Progress", total_children=10, done_children=5),
        ]
        output = render_roadmap(epics)
        beta_pos = output.index("PROJ-2")
        gamma_pos = output.index("PROJ-3")
        alpha_pos = output.index("PROJ-1")
        assert beta_pos < gamma_pos < alpha_pos

    def test_count_line_shown(self) -> None:
        epics = [
            EpicProgress(key="PROJ-1", summary="A", status="To Do", total_children=0, done_children=0),
            EpicProgress(key="PROJ-2", summary="B", status="To Do", total_children=0, done_children=0),
        ]
        output = render_roadmap(epics)
        assert "2 epic(s)" in output

    def test_long_summary_truncated(self) -> None:
        long_summary = "A" * 80
        ep = EpicProgress(key="PROJ-1", summary=long_summary, status="To Do", total_children=0, done_children=0)
        output = render_roadmap([ep])
        # Only 38 chars of summary should appear on the bar line
        lines = output.splitlines()
        bar_line = next(l for l in lines if "PROJ-1" in l)
        # The summary portion is after the bar; count occurrences of 'A'
        assert bar_line.count("A") <= 38


class TestFetchEpicProgress:
    def _make_jira(
        self,
        epics: list[dict],
        children_map: dict[str, list[dict]] | None = None,
    ) -> MagicMock:
        jira = MagicMock()
        jira.search_jql.return_value = epics
        if children_map is not None:
            def _get_children(key: str) -> list[dict]:
                return children_map.get(key, [])
            jira.get_epic_children.side_effect = _get_children
        else:
            jira.get_epic_children.return_value = []
        return jira

    def test_returns_empty_when_no_epics(self) -> None:
        jira = self._make_jira([])
        result = fetch_epic_progress(jira, "DC")
        assert result == []

    def test_single_epic_no_children(self) -> None:
        epics = [_make_issue("PROJ-10", "My Epic", "In Progress", "Epic")]
        jira = self._make_jira(epics, {"PROJ-10": []})
        result = fetch_epic_progress(jira, "DC")
        assert len(result) == 1
        ep = result[0]
        assert ep.key == "PROJ-10"
        assert ep.summary == "My Epic"
        assert ep.status == "In Progress"
        assert ep.total_children == 0
        assert ep.done_children == 0
        assert ep.progress_pct == 0

    def test_counts_done_children_correctly(self) -> None:
        epics = [_make_issue("PROJ-20", "Feature Epic", "In Progress", "Epic")]
        children = [
            _make_issue("PROJ-21", "Task 1", "Done"),
            _make_issue("PROJ-22", "Task 2", "In Progress"),
            _make_issue("PROJ-23", "Task 3", "Done"),
        ]
        jira = self._make_jira(epics, {"PROJ-20": children})
        result = fetch_epic_progress(jira, "DC")
        ep = result[0]
        assert ep.total_children == 3
        assert ep.done_children == 2
        assert ep.progress_pct == 66

    def test_done_status_variants_counted(self) -> None:
        epics = [_make_issue("PROJ-30", "Epic", "In Progress", "Epic")]
        children = [
            _make_issue("PROJ-31", "T1", "Done"),
            _make_issue("PROJ-32", "T2", "Closed"),
            _make_issue("PROJ-33", "T3", "Resolved"),
            _make_issue("PROJ-34", "T4", "Complete"),
            _make_issue("PROJ-35", "T5", "Completed"),
            _make_issue("PROJ-36", "T6", "In Progress"),
        ]
        jira = self._make_jira(epics, {"PROJ-30": children})
        result = fetch_epic_progress(jira, "DC")
        ep = result[0]
        assert ep.done_children == 5
        assert ep.total_children == 6

    def test_active_only_true_includes_statusCategory_filter_in_jql(self) -> None:
        jira = self._make_jira([])
        fetch_epic_progress(jira, "DC", active_only=True)
        jql_used: str = jira.search_jql.call_args[0][0]
        assert "statusCategory != Done" in jql_used

    def test_active_only_false_omits_statusCategory_filter(self) -> None:
        jira = self._make_jira([])
        fetch_epic_progress(jira, "DC", active_only=False)
        jql_used: str = jira.search_jql.call_args[0][0]
        assert "statusCategory" not in jql_used

    def test_multiple_epics_all_returned(self) -> None:
        epics = [
            _make_issue("PROJ-40", "Epic A", "In Progress", "Epic"),
            _make_issue("PROJ-41", "Epic B", "To Do", "Epic"),
        ]
        children_map = {
            "PROJ-40": [_make_issue("PROJ-42", "Task", "Done")],
            "PROJ-41": [],
        }
        jira = self._make_jira(epics, children_map)
        result = fetch_epic_progress(jira, "DC")
        assert len(result) == 2
        keys = {ep.key for ep in result}
        assert keys == {"PROJ-40", "PROJ-41"}

    def test_get_epic_children_called_per_epic(self) -> None:
        epics = [
            _make_issue("PROJ-50", "Epic A", "In Progress", "Epic"),
            _make_issue("PROJ-51", "Epic B", "In Progress", "Epic"),
        ]
        jira = self._make_jira(epics, {"PROJ-50": [], "PROJ-51": []})
        fetch_epic_progress(jira, "DC")
        assert jira.get_epic_children.call_count == 2
        called_keys = {call.args[0] for call in jira.get_epic_children.call_args_list}
        assert called_keys == {"PROJ-50", "PROJ-51"}
