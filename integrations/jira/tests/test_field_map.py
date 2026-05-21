from __future__ import annotations

from pathlib import Path

from micromanage.field_map import load_field_map, resolve_field, save_field_map

SAMPLE_MAP = {
    "goal": "customfield_10041",
    "in_scope": "customfield_10042",
    "out_of_scope": "customfield_10043",
    "acceptance_criteria": "customfield_10044",
    "definition_of_done": "customfield_10045",
    "branch": "customfield_10046",
    "context": "customfield_10047",
    "repro_steps": "customfield_10048",
    "expected_behavior": "customfield_10049",
    "actual_behavior": "customfield_10050",
    "logs": "customfield_10051",
}


class TestSaveAndLoad:
    def test_round_trip(self, tmp_path: Path):
        path = tmp_path / "field_map.yaml"
        save_field_map(SAMPLE_MAP, path)
        loaded = load_field_map(path)
        assert loaded == SAMPLE_MAP

    def test_load_missing_file_returns_empty(self, tmp_path: Path):
        path = tmp_path / "nonexistent.yaml"
        loaded = load_field_map(path)
        assert loaded == {}

    def test_creates_parent_dirs(self, tmp_path: Path):
        path = tmp_path / "sub" / "dir" / "field_map.yaml"
        save_field_map(SAMPLE_MAP, path)
        assert path.exists()


class TestResolveField:
    def test_resolves_known_field(self, tmp_path: Path):
        path = tmp_path / "field_map.yaml"
        save_field_map(SAMPLE_MAP, path)
        assert resolve_field("goal", path) == "customfield_10041"

    def test_unknown_field_raises(self, tmp_path: Path):
        path = tmp_path / "field_map.yaml"
        save_field_map(SAMPLE_MAP, path)
        try:
            resolve_field("nonexistent", path)
            assert False, "Should have raised KeyError"
        except KeyError:
            pass
