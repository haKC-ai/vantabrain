from __future__ import annotations

import re
from dataclasses import dataclass, field
from fnmatch import fnmatch
from typing import Any

LAZY_TITLE_PATTERN = re.compile(
    r"^(fix|update|improve|refactor|cleanup|tweak|adjust|handle)\s+[a-z]+$",
    re.IGNORECASE,
)


@dataclass(frozen=True)
class ValidationError:
    field: str
    message: str


@dataclass(frozen=True)
class ValidationResult:
    valid: bool
    errors: list[ValidationError]


@dataclass
class TicketFields:
    title: str = ""
    problem_statement: str = ""
    acceptance_criteria: list[str] = field(default_factory=list)
    prior_art: str = ""
    scope_in: list[str] = field(default_factory=list)
    scope_out: list[str] = field(default_factory=list)
    artifacts: list[str] = field(default_factory=list)
    definition_of_done: str = ""
    rollback_plan: str = ""
    file_paths: list[str] = field(default_factory=list)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> TicketFields:
        return cls(
            title=data.get("title", ""),
            problem_statement=data.get("problem_statement", ""),
            acceptance_criteria=data.get("acceptance_criteria", []),
            prior_art=data.get("prior_art", ""),
            scope_in=data.get("scope_in", []),
            scope_out=data.get("scope_out", []),
            artifacts=data.get("artifacts", []),
            definition_of_done=data.get("definition_of_done", ""),
            rollback_plan=data.get("rollback_plan", ""),
            file_paths=data.get("file_paths", []),
        )


def validate_ticket(
    fields: TicketFields,
    deployable_paths: list[str] | None = None,
) -> ValidationResult:
    errors: list[ValidationError] = []

    _validate_title(fields.title, errors)
    _validate_problem_statement(fields.problem_statement, errors)
    _validate_acceptance_criteria(fields.acceptance_criteria, errors)
    _validate_prior_art(fields.prior_art, errors)
    _validate_scope(fields.scope_in, fields.scope_out, errors)
    _validate_definition_of_done(fields.definition_of_done, errors)
    _validate_rollback_plan(fields, deployable_paths or [], errors)

    return ValidationResult(valid=len(errors) == 0, errors=errors)


def _validate_title(title: str, errors: list[ValidationError]) -> None:
    if not title:
        errors.append(ValidationError("title", "Title is required."))
        return

    length = len(title)
    if length < 15:
        errors.append(
            ValidationError(
                "title",
                f"Title too short ({length} chars). Minimum 15 characters. "
                f"Use an imperative verb and a specific object.",
            )
        )
    elif length > 80:
        errors.append(
            ValidationError(
                "title",
                f"Title too long ({length} chars). Maximum 80 characters.",
            )
        )

    if LAZY_TITLE_PATTERN.match(title.strip()):
        errors.append(
            ValidationError(
                "title",
                f"Title matches a lazy pattern: '{title.strip()}'. "
                f"Add a specific noun phrase after the verb. "
                f"Example: 'Fix session heartbeat timeout calculation' not 'Fix timeout'.",
            )
        )


def _validate_problem_statement(statement: str, errors: list[ValidationError]) -> None:
    if not statement:
        errors.append(
            ValidationError(
                "problem_statement",
                "Problem statement is required. Describe what is broken or missing, "
                "why it matters, and the current impact.",
            )
        )
        return
    if len(statement) < 100:
        errors.append(
            ValidationError(
                "problem_statement",
                f"Problem statement too short ({len(statement)} chars). Minimum 100. "
                f"Include: what is broken, why it matters, current impact.",
            )
        )


def _validate_acceptance_criteria(criteria: list[str], errors: list[ValidationError]) -> None:
    if len(criteria) < 2:
        errors.append(
            ValidationError(
                "acceptance_criteria",
                f"Need at least 2 acceptance criteria, got {len(criteria)}. "
                f"Each must be binary pass/fail and observable.",
            )
        )


def _validate_prior_art(prior_art: str, errors: list[ValidationError]) -> None:
    if not prior_art:
        errors.append(
            ValidationError(
                "prior_art",
                "Prior art field is required. Run 'dc hunt' first. "
                "If no duplicates found, record 'no prior art found' with the timestamp and query.",
            )
        )


def _validate_scope(
    scope_in: list[str],
    scope_out: list[str],
    errors: list[ValidationError],
) -> None:
    if not scope_in:
        errors.append(
            ValidationError(
                "scope_in",
                "scope_in is required. List what this ticket will accomplish.",
            )
        )
    if not scope_out:
        errors.append(
            ValidationError(
                "scope_out",
                "scope_out is required with at least one item. "
                "Forces you to think about non-goals. What will this ticket NOT do?",
            )
        )


def _validate_definition_of_done(dod: str, errors: list[ValidationError]) -> None:
    if not dod:
        errors.append(
            ValidationError(
                "definition_of_done",
                "Definition of done is required. Describe the observable end state.",
            )
        )


def _validate_rollback_plan(
    fields: TicketFields,
    deployable_paths: list[str],
    errors: list[ValidationError],
) -> None:
    if not deployable_paths or not fields.file_paths:
        return

    touches_deployable = any(
        fnmatch(fp, pattern) for fp in fields.file_paths for pattern in deployable_paths
    )

    if touches_deployable and not fields.rollback_plan:
        matched = [fp for fp in fields.file_paths if any(fnmatch(fp, p) for p in deployable_paths)]
        errors.append(
            ValidationError(
                "rollback_plan",
                f"Rollback plan required. This ticket touches deployable paths: "
                f"{', '.join(matched[:3])}{'...' if len(matched) > 3 else ''}. "
                f"Describe how to revert if the deploy fails.",
            )
        )


def format_validation_errors(result: ValidationResult) -> str:
    if result.valid:
        return ""
    lines = [f"Ticket validation failed with {len(result.errors)} error(s):\n"]
    for i, err in enumerate(result.errors, 1):
        lines.append(f"  {i}. [{err.field}] {err.message}")
    return "\n".join(lines)
