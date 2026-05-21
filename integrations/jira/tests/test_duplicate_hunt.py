from __future__ import annotations

from micromanage.duplicate_hunt import (
    PriorArtHit,
    PriorArtReport,
    extract_keywords,
    format_report,
)


class TestExtractKeywords:
    def test_removes_stop_words(self) -> None:
        keywords = extract_keywords("the session is not responding to heartbeat calls")
        lower_kws = [k.lower() for k in keywords]
        assert "the" not in lower_kws
        assert "is" not in lower_kws
        assert "not" not in lower_kws
        assert "session" in lower_kws
        assert "responding" in lower_kws
        assert "heartbeat" in lower_kws

    def test_removes_short_tokens(self) -> None:
        keywords = extract_keywords("a b c foo bar")
        lower_kws = [k.lower() for k in keywords]
        assert "a" not in lower_kws
        assert "b" not in lower_kws
        assert "foo" in lower_kws
        assert "bar" in lower_kws

    def test_deduplicates(self) -> None:
        keywords = extract_keywords("session session session heartbeat heartbeat")
        assert len(keywords) == 2

    def test_preserves_paths(self) -> None:
        keywords = extract_keywords("error in src/micromanage/session.py line 42")
        text = " ".join(keywords)
        assert "src/micromanage/session.py" in text

    def test_preserves_ticket_keys(self) -> None:
        keywords = extract_keywords("related to PROJ-123 and PROJ-456")
        text = " ".join(keywords)
        assert "PROJ-123" in text
        assert "PROJ-456" in text

    def test_empty_input(self) -> None:
        assert extract_keywords("") == []


class TestPriorArtReport:
    def test_no_hits(self) -> None:
        report = PriorArtReport(query_text="test query")
        assert report.hits_count == 0
        assert not report.requires_disambiguation

    def test_with_hits(self) -> None:
        report = PriorArtReport(
            hits=[
                PriorArtHit(source="jira", key_or_ref="PROJ-100", title_or_summary="Test"),
                PriorArtHit(
                    source="vector",
                    key_or_ref="PROJ-50",
                    title_or_summary="Similar",
                    similarity=0.85,
                ),
            ],
            requires_disambiguation=True,
            query_text="test query",
        )
        assert report.hits_count == 2
        assert report.requires_disambiguation


class TestFormatReport:
    def test_no_hits_format(self) -> None:
        report = PriorArtReport(query_text="test something long enough to display")
        output = format_report(report)
        assert "No prior art found" in output
        assert "Jira JQL" in output

    def test_hits_format(self) -> None:
        report = PriorArtReport(
            hits=[
                PriorArtHit(source="jira", key_or_ref="PROJ-100", title_or_summary="Fix bug"),
            ],
            requires_disambiguation=True,
            query_text="test",
        )
        output = format_report(report)
        assert "1 prior art hit" in output
        assert "PROJ-100" in output
        assert "Disambiguation required" in output

    def test_vector_similarity_shown(self) -> None:
        report = PriorArtReport(
            hits=[
                PriorArtHit(
                    source="vector",
                    key_or_ref="PROJ-50",
                    title_or_summary="Something",
                    similarity=0.92,
                ),
            ],
            requires_disambiguation=True,
            query_text="test",
        )
        output = format_report(report)
        assert "0.92" in output
