from __future__ import annotations

import pytest

from micromanage.comment_parser import (
    CommentParseError,
    format_comment,
    parse_comment,
)


class TestParseComment:
    def test_valid_claim(self) -> None:
        text = (
            "[SESSION:Agent42 | CLAIM @ 2026-04-18T15:30:00Z]\n"
            "plan:\n"
            "  - step one\n"
            "  - step two\n"
            "dependencies: [PROJ-104]\n"
            "eta_minutes: 45\n"
        )
        parsed = parse_comment(text)
        assert parsed.identity == "Agent42"
        assert parsed.comment_type == "CLAIM"
        assert parsed.timestamp == "2026-04-18T15:30:00Z"
        assert parsed.body["plan"] == ["step one", "step two"]
        assert parsed.body["eta_minutes"] == 45

    def test_valid_progress(self) -> None:
        text = (
            "[SESSION:Agent7 | PROGRESS @ 2026-04-18T16:00:00Z]\n"
            "done:\n"
            "  - implemented validator\n"
            "now: writing tests\n"
            "blockers: none\n"
        )
        parsed = parse_comment(text)
        assert parsed.comment_type == "PROGRESS"
        assert parsed.body["done"] == ["implemented validator"]
        assert parsed.body["now"] == "writing tests"

    def test_valid_handoff(self) -> None:
        text = (
            "[SESSION:Agent99 | HANDOFF @ 2026-04-18T17:00:00Z]\n"
            "branch: feat/PROJ-123-foo\n"
            "last_commit: abc1234\n"
            "next_session_must:\n"
            "  - finish tests\n"
            "gotchas:\n"
            "  - flaky CI on ARM\n"
            "vantabrain_log: /vault/<project>/PROJ-123/session.md\n"
        )
        parsed = parse_comment(text)
        assert parsed.comment_type == "HANDOFF"
        assert parsed.body["branch"] == "feat/PROJ-123-foo"
        assert parsed.body["next_session_must"] == ["finish tests"]

    def test_valid_complete(self) -> None:
        text = (
            "[SESSION:Agent1 | COMPLETE @ 2026-04-18T18:00:00Z]\n"
            "artifacts:\n"
            "  - abc1234\n"
            "  - /path/to/file.py\n"
            "verification: ran pytest, all pass\n"
            "followups: [PROJ-125]\n"
        )
        parsed = parse_comment(text)
        assert parsed.comment_type == "COMPLETE"
        assert len(parsed.body["artifacts"]) == 2

    def test_valid_blocked(self) -> None:
        text = (
            "[SESSION:Agent5 | BLOCKED @ 2026-04-18T19:00:00Z]\n"
            "blocker: waiting on API key from vendor\n"
            "need: external\n"
            "pinged: []\n"
        )
        parsed = parse_comment(text)
        assert parsed.comment_type == "BLOCKED"
        assert parsed.body["need"] == "external"

    def test_empty_input(self) -> None:
        with pytest.raises(CommentParseError, match="Empty comment"):
            parse_comment("")

    def test_malformed_header(self) -> None:
        with pytest.raises(CommentParseError, match="Malformed header"):
            parse_comment("not a valid header\nfoo: bar\n")

    def test_unknown_type(self) -> None:
        with pytest.raises(CommentParseError, match="Unknown comment type"):
            parse_comment("[SESSION:Test1 | INVALID @ 2026-04-18T00:00:00Z]\nfoo: bar\n")

    def test_missing_yaml_body(self) -> None:
        with pytest.raises(CommentParseError, match="body is empty"):
            parse_comment("[SESSION:Test1 | CLAIM @ 2026-04-18T00:00:00Z]\n")

    def test_claim_missing_plan(self) -> None:
        text = "[SESSION:Test1 | CLAIM @ 2026-04-18T00:00:00Z]\neta_minutes: 30\n"
        with pytest.raises(CommentParseError, match="missing required fields.*plan"):
            parse_comment(text)

    def test_claim_empty_plan(self) -> None:
        text = "[SESSION:Test1 | CLAIM @ 2026-04-18T00:00:00Z]\nplan: []\neta_minutes: 30\n"
        with pytest.raises(CommentParseError, match="non-empty list"):
            parse_comment(text)

    def test_claim_negative_eta(self) -> None:
        text = (
            "[SESSION:Test1 | CLAIM @ 2026-04-18T00:00:00Z]\nplan:\n  - step one\neta_minutes: -5\n"
        )
        with pytest.raises(CommentParseError, match="positive number"):
            parse_comment(text)

    def test_blocked_invalid_need(self) -> None:
        text = (
            "[SESSION:Test1 | BLOCKED @ 2026-04-18T00:00:00Z]\n"
            "blocker: something\n"
            "need: pizza\n"
            "pinged: []\n"
        )
        with pytest.raises(CommentParseError, match="'human', 'external', or a ticket key"):
            parse_comment(text)

    def test_blocked_ticket_key_need_accepted(self) -> None:
        text = (
            "[SESSION:Test1 | BLOCKED @ 2026-04-18T00:00:00Z]\n"
            "blocker: waiting on PROJ-50\n"
            "need: PROJ-50\n"
            "pinged: []\n"
        )
        parsed = parse_comment(text)
        assert parsed.body["need"] == "PROJ-50"


class TestFormatComment:
    def test_roundtrip_claim(self) -> None:
        body = {"plan": ["step one", "step two"], "dependencies": [], "eta_minutes": 45}
        text = format_comment("Agent42", "CLAIM", body)
        parsed = parse_comment(text)
        assert parsed.identity == "Agent42"
        assert parsed.comment_type == "CLAIM"
        assert parsed.body["plan"] == ["step one", "step two"]

    def test_roundtrip_progress(self) -> None:
        body = {"done": ["thing one"], "now": "thing two", "blockers": "none"}
        text = format_comment("Agent7", "PROGRESS", body)
        parsed = parse_comment(text)
        assert parsed.comment_type == "PROGRESS"

    def test_invalid_type_rejected(self) -> None:
        with pytest.raises(CommentParseError, match="Unknown comment type"):
            format_comment("Test1", "INVALID", {})
