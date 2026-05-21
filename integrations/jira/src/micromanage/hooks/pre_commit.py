from __future__ import annotations

import os
import re
import sys
from typing import Any

from micromanage.comment_parser import CommentParseError, parse_comment
from micromanage.config import load_config
from micromanage.jira_client import JiraClient

BRANCH_TICKET_PATTERN = re.compile(r".*/DC-(\d+)-.*")

EXIT_NO_SESSION = 10
EXIT_NO_CLAIM = 11
EXIT_TICKET_NOT_HELD = 12
EXIT_JIRA_ERROR = 13


def extract_ticket_from_branch(branch: str) -> str | None:
    match = BRANCH_TICKET_PATTERN.match(branch)
    if match:
        return f"DC-{match.group(1)}"
    return None


def get_current_branch() -> str:
    import subprocess

    result = subprocess.run(
        ["git", "rev-parse", "--abbrev-ref", "HEAD"],
        capture_output=True,
        text=True,
    )
    return result.stdout.strip()


def check_claim_comment(
    jira: JiraClient,
    issue_key: str,
    session_identity: str,
) -> bool:
    try:
        comments = jira.get_issue_comments(issue_key)
    except Exception:
        return False

    for comment in comments:
        body_text = _extract_comment_text(comment)
        if not body_text:
            continue

        try:
            parsed = parse_comment(body_text)
            if parsed.comment_type == "CLAIM" and parsed.identity == session_identity:
                return True
        except CommentParseError:
            continue

    return False


def _extract_comment_text(comment: dict[str, Any]) -> str:
    body = comment.get("body", {})
    if isinstance(body, str):
        return body

    if isinstance(body, dict):
        texts: list[str] = []
        _walk_adf(body, texts)
        return "\n".join(texts)
    return ""


def _walk_adf(node: dict[str, Any], texts: list[str]) -> None:
    if node.get("type") == "text":
        text = node.get("text", "")
        if text:
            texts.append(text)
    for child in node.get("content", []):
        if isinstance(child, dict):
            _walk_adf(child, texts)


def run_pre_commit() -> int:
    session_identity = os.environ.get("DC_SESSION_IDENTITY", "")
    if not session_identity:
        print(
            "ERROR: DC_SESSION_IDENTITY not set.\n"
            "Start a session first: dc session start\n"
            "Then export the identity: export DC_SESSION_IDENTITY=<identity>",
            file=sys.stderr,
        )
        return EXIT_NO_SESSION

    branch = get_current_branch()
    ticket_key = extract_ticket_from_branch(branch)

    if ticket_key is None:
        return 0

    config = load_config()
    jira = JiraClient(config.jira)

    try:
        holder = None
        try:
            from micromanage.session import SessionManager

            mgr = SessionManager(config)
            holder = mgr.get_ticket_holder(ticket_key)
        except Exception:
            pass

        if holder and holder != session_identity:
            print(
                f"ERROR: Ticket {ticket_key} held by '{holder}', not '{session_identity}'.\n"
                f"Either claim the ticket or switch to the correct session.",
                file=sys.stderr,
            )
            return EXIT_TICKET_NOT_HELD

        has_claim = check_claim_comment(jira, ticket_key, session_identity)
        if not has_claim:
            print(
                f"ERROR: No CLAIM comment from {session_identity} on {ticket_key}.\n"
                f"Post a claim first: dc ticket comment {ticket_key} CLAIM",
                file=sys.stderr,
            )
            return EXIT_NO_CLAIM

    except Exception as e:
        print(f"ERROR: Jira check failed: {e}", file=sys.stderr)
        return EXIT_JIRA_ERROR
    finally:
        jira.close()

    return 0


def main() -> None:
    sys.exit(run_pre_commit())


if __name__ == "__main__":
    main()
