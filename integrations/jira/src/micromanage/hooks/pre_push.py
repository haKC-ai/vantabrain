from __future__ import annotations

import os
import re
import subprocess
import sys
from datetime import UTC, datetime, timedelta
from typing import Any

from micromanage.comment_parser import CommentParseError, parse_comment
from micromanage.config import load_config
from micromanage.jira_client import JiraClient

BRANCH_TICKET_PATTERN = re.compile(r".*/DC-(\d+)-.*")

EXIT_NO_PROGRESS = 20
EXIT_JIRA_ERROR = 21


def extract_ticket_from_branch(branch: str) -> str | None:
    match = BRANCH_TICKET_PATTERN.match(branch)
    if match:
        return f"DC-{match.group(1)}"
    return None


def get_current_branch() -> str:
    result = subprocess.run(
        ["git", "rev-parse", "--abbrev-ref", "HEAD"],
        capture_output=True,
        text=True,
    )
    return result.stdout.strip()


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


def has_progress_or_complete(
    jira: JiraClient,
    issue_key: str,
    session_identity: str,
) -> tuple[bool, datetime | None]:
    try:
        comments = jira.get_issue_comments(issue_key)
    except Exception:
        return False, None

    latest_ts: datetime | None = None
    found = False

    for comment in comments:
        body_text = _extract_comment_text(comment)
        if not body_text:
            continue
        try:
            parsed = parse_comment(body_text)
            if parsed.identity == session_identity and parsed.comment_type in (
                "PROGRESS",
                "COMPLETE",
            ):
                found = True
                try:
                    ts = datetime.fromisoformat(parsed.timestamp.replace("Z", "+00:00"))
                    if latest_ts is None or ts > latest_ts:
                        latest_ts = ts
                except ValueError:
                    pass
        except CommentParseError:
            continue

    return found, latest_ts


def run_pre_push() -> int:
    session_identity = os.environ.get("DC_SESSION_IDENTITY", "")
    branch = get_current_branch()
    ticket_key = extract_ticket_from_branch(branch)

    if ticket_key is None or not session_identity:
        return 0

    config = load_config()
    jira = JiraClient(config.jira)

    try:
        found, latest_ts = has_progress_or_complete(jira, ticket_key, session_identity)

        if not found:
            print(
                f"WARNING: No PROGRESS or COMPLETE comment from {session_identity} "
                f"on {ticket_key} since last push.\n"
                f"Post an update: dc ticket comment {ticket_key} PROGRESS",
                file=sys.stderr,
            )
            return EXIT_NO_PROGRESS

        if latest_ts is not None:
            age = datetime.now(UTC) - latest_ts
            if age > timedelta(minutes=30):
                minutes = int(age.total_seconds() / 60)
                print(
                    f"WARNING: Last progress update on {ticket_key} was {minutes} minutes ago.\n"
                    f"Consider posting a fresh update: dc ticket comment {ticket_key} PROGRESS",
                    file=sys.stderr,
                )

    except Exception as e:
        print(f"WARNING: Jira check failed during pre-push: {e}", file=sys.stderr)
    finally:
        jira.close()

    return 0


def main() -> None:
    sys.exit(run_pre_push())


if __name__ == "__main__":
    main()
