from __future__ import annotations

from pathlib import Path

import yaml

DEFAULT_FIELD_MAP_PATH = Path("~/.config/micromanage/field_map.yaml").expanduser()


def save_field_map(mapping: dict[str, str], path: Path | None = None) -> None:
    target = path or DEFAULT_FIELD_MAP_PATH
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(yaml.dump({"custom_fields": mapping}, default_flow_style=False, sort_keys=False))


def load_field_map(path: Path | None = None) -> dict[str, str]:
    target = path or DEFAULT_FIELD_MAP_PATH
    if not target.exists():
        return {}
    data = yaml.safe_load(target.read_text()) or {}
    return data.get("custom_fields", {})


def resolve_field(name: str, path: Path | None = None) -> str:
    mapping = load_field_map(path)
    if name not in mapping:
        raise KeyError(f"Unknown custom field: {name}")
    return mapping[name]
