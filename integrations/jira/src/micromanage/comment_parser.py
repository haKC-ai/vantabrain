from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

import yaml

COMMENT_TYPES = frozenset({"CLAIM", "PROGRESS", "HANDOFF", "COMPLETE", "BLOCKED"})

HEADER_PATTERN = re.compile(
    r"^\[SESSION:(?P<identity>\S+)\s*\|\s*(?P<type>[A-Z]+)\s*@\s*(?P<ts>\S+)\]$"
)


@dataclass(frozen=True)
class ParsedComment:
    identity: str
    comment_type: str
    timestamp: str
    body: dict[str, Any]
    raw: str


class CommentParseError(Exception):
    def __init__(self, message: str, line: int | None = None) -> None:
        self.line = line
        prefix = f"line {line}: " if line is not None else ""
        super().__init__(f"{prefix}{message}")


def parse_comment(text: str) -> ParsedComment:
    lines = text.strip().splitlines()
    if not lines:
        raise CommentParseError("Empty comment block.")

    header_line = lines[0].strip()
    match = HEADER_PATTERN.match(header_line)
    if not match:
        raise CommentParseError(
            f"Malformed header. Expected [SESSION:<identity> | <TYPE> @ <timestamp>], "
            f"got: {header_line}",
            line=1,
        )

    identity = match.group("identity")
    comment_type = match.group("type")
    timestamp = match.group("ts")

    if comment_type not in COMMENT_TYPES:
        raise CommentParseError(
            f"Unknown comment type '{comment_type}'. "
            f"Must be one of: {', '.join(sorted(COMMENT_TYPES))}",
            line=1,
        )

    yaml_text = "\n".join(lines[1:]).strip()
    if not yaml_text:
        raise CommentParseError("Comment body is empty. YAML block required after header.")

    try:
        body = yaml.safe_load(yaml_text)
    except yaml.YAMLError as e:
        raise CommentParseError(f"Invalid YAML in comment body: {e}") from e

    if not isinstance(body, dict):
        raise CommentParseError("Comment body must be a YAML mapping, not a scalar or list.")

    _validate_body(comment_type, body)

    return ParsedComment(
        identity=identity,
        comment_type=comment_type,
        timestamp=timestamp,
        body=body,
        raw=text.strip(),
    )


def _validate_body(comment_type: str, body: dict[str, Any]) -> None:
    validators: dict[str, list[str]] = {
        "CLAIM": ["plan", "eta_minutes"],
        "PROGRESS": ["done", "now"],
        "HANDOFF": ["branch", "last_commit", "next_session_must"],
        "COMPLETE": ["artifacts", "verification"],
        "BLOCKED": ["blocker", "need"],
    }
    required = validators.get(comment_type, [])
    missing = [f for f in required if f not in body]
    if missing:
        raise CommentParseError(
            f"{comment_type} comment missing required fields: {', '.join(missing)}. "
            f"Add them to the YAML body."
        )

    if comment_type == "CLAIM":
        plan = body.get("plan")
        if not isinstance(plan, list) or len(plan) == 0:
            raise CommentParseError("CLAIM.plan must be a non-empty list of steps.")
        eta = body.get("eta_minutes")
        if not isinstance(eta, (int, float)) or eta <= 0:
            raise CommentParseError("CLAIM.eta_minutes must be a positive number.")

    if comment_type == "PROGRESS":
        done = body.get("done")
        if not isinstance(done, list) or len(done) == 0:
            raise CommentParseError("PROGRESS.done must be a non-empty list.")

    if comment_type == "HANDOFF":
        must = body.get("next_session_must")
        if not isinstance(must, list) or len(must) == 0:
            raise CommentParseError("HANDOFF.next_session_must must be a non-empty list.")

    if comment_type == "COMPLETE":
        artifacts = body.get("artifacts")
        if not isinstance(artifacts, list) or len(artifacts) == 0:
            raise CommentParseError("COMPLETE.artifacts must be a non-empty list.")

    if comment_type == "BLOCKED":
        need = body.get("need")
        valid_needs = {"human", "external"}
        if isinstance(need, str) and not need.startswith("DC-"):
            if need not in valid_needs:
                raise CommentParseError(
                    f"BLOCKED.need must be 'human', 'external', or a ticket key (DC-N). Got: {need}"
                )


def format_comment(
    identity: str,
    comment_type: str,
    body: dict[str, Any],
    timestamp: str | None = None,
) -> str:
    if comment_type not in COMMENT_TYPES:
        raise CommentParseError(
            f"Unknown comment type '{comment_type}'. "
            f"Must be one of: {', '.join(sorted(COMMENT_TYPES))}"
        )

    if timestamp is None:
        timestamp = datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")

    header = f"[SESSION:{identity} | {comment_type} @ {timestamp}]"
    yaml_body = yaml.dump(body, default_flow_style=False, sort_keys=False).strip()

    full = f"{header}\n{yaml_body}"

    parse_comment(full)

    return full
