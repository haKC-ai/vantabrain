from __future__ import annotations

from micromanage.ticket_validator import (
    TicketFields,
    ValidationResult,
    format_validation_errors,
    validate_ticket,
)


def _valid_fields(**overrides: object) -> TicketFields:
    defaults = {
        "title": "Implement session heartbeat monitoring endpoint",
        "problem_statement": (
            "Sessions currently have no way to signal liveness. Without heartbeat tracking, "
            "the sweeper cannot distinguish abandoned sessions from slow ones. This leads to "
            "false stale warnings and manual intervention."
        ),
        "acceptance_criteria": [
            "Heartbeat endpoint returns 200 and updates last_heartbeat in DB",
            "Sessions with no heartbeat for 15 min are marked idle",
        ],
        "prior_art": "no prior art found (2026-04-18, query: session heartbeat)",
        "scope_in": ["Heartbeat endpoint", "DB update logic"],
        "scope_out": ["Sweeper daemon changes"],
        "definition_of_done": "Heartbeat updates DB and sweeper respects the timestamp.",
        "rollback_plan": "",
    }
    defaults.update(overrides)
    return TicketFields(**defaults)  # type: ignore[arg-type]


class TestValidTicket:
    def test_all_fields_present(self) -> None:
        result = validate_ticket(_valid_fields())
        assert result.valid
        assert len(result.errors) == 0


class TestTitleValidation:
    def test_missing_title(self) -> None:
        result = validate_ticket(_valid_fields(title=""))
        assert not result.valid
        assert any(e.field == "title" for e in result.errors)

    def test_title_too_short(self) -> None:
        result = validate_ticket(_valid_fields(title="Fix bug"))
        assert not result.valid
        assert any("too short" in e.message for e in result.errors)

    def test_title_too_long(self) -> None:
        result = validate_ticket(_valid_fields(title="x" * 81))
        assert not result.valid
        assert any("too long" in e.message for e in result.errors)

    def test_lazy_title_rejected(self) -> None:
        result = validate_ticket(_valid_fields(title="fix timeout"))
        assert not result.valid
        assert any("lazy pattern" in e.message for e in result.errors)

    def test_lazy_title_with_noun_phrase_accepted(self) -> None:
        result = validate_ticket(_valid_fields(title="Fix heartbeat timeout in sweeper daemon"))
        assert result.valid

    def test_specific_verb_noun_accepted(self) -> None:
        title = "Add vector similarity search to duplicate hunt"
        result = validate_ticket(_valid_fields(title=title))
        assert result.valid


class TestProblemStatement:
    def test_missing(self) -> None:
        result = validate_ticket(_valid_fields(problem_statement=""))
        assert not result.valid
        assert any(e.field == "problem_statement" for e in result.errors)

    def test_too_short(self) -> None:
        result = validate_ticket(_valid_fields(problem_statement="It is broken."))
        assert not result.valid
        assert any("too short" in e.message for e in result.errors)


class TestAcceptanceCriteria:
    def test_fewer_than_two(self) -> None:
        result = validate_ticket(_valid_fields(acceptance_criteria=["one"]))
        assert not result.valid
        assert any("at least 2" in e.message for e in result.errors)

    def test_empty(self) -> None:
        result = validate_ticket(_valid_fields(acceptance_criteria=[]))
        assert not result.valid


class TestPriorArt:
    def test_missing(self) -> None:
        result = validate_ticket(_valid_fields(prior_art=""))
        assert not result.valid
        assert any(e.field == "prior_art" for e in result.errors)


class TestScope:
    def test_missing_scope_in(self) -> None:
        result = validate_ticket(_valid_fields(scope_in=[]))
        assert not result.valid
        assert any(e.field == "scope_in" for e in result.errors)

    def test_missing_scope_out(self) -> None:
        result = validate_ticket(_valid_fields(scope_out=[]))
        assert not result.valid
        assert any(e.field == "scope_out" for e in result.errors)


class TestRollbackPlan:
    def test_required_for_deployable_paths(self) -> None:
        fields = _valid_fields(
            file_paths=["infra/main.tf"],
            rollback_plan="",
        )
        result = validate_ticket(
            fields,
            deployable_paths=["infra/**"],
        )
        assert not result.valid
        assert any(e.field == "rollback_plan" for e in result.errors)

    def test_not_required_for_non_deployable(self) -> None:
        fields = _valid_fields(
            file_paths=["src/micromanage/session.py"],
            rollback_plan="",
        )
        result = validate_ticket(
            fields,
            deployable_paths=["infra/**"],
        )
        assert result.valid

    def test_present_for_deployable_passes(self) -> None:
        fields = _valid_fields(
            file_paths=["infra/main.tf"],
            rollback_plan="Revert the terraform apply with terraform plan -destroy.",
        )
        result = validate_ticket(
            fields,
            deployable_paths=["infra/**"],
        )
        assert result.valid


class TestFormatErrors:
    def test_no_errors(self) -> None:
        result = ValidationResult(valid=True, errors=[])
        assert format_validation_errors(result) == ""

    def test_formats_errors(self) -> None:
        result = validate_ticket(_valid_fields(title="", problem_statement=""))
        output = format_validation_errors(result)
        assert "title" in output
        assert "problem_statement" in output
