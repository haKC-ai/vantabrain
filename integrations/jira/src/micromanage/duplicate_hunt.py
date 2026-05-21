from __future__ import annotations

import re
import subprocess
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import psycopg

from micromanage.config import Config
from micromanage.jira_client import JiraClient


@dataclass(frozen=True)
class PriorArtHit:
    source: str
    key_or_ref: str
    title_or_summary: str
    similarity: float | None = None


@dataclass
class PriorArtReport:
    hits: list[PriorArtHit] = field(default_factory=list)
    requires_disambiguation: bool = False
    query_text: str = ""
    context: str = ""

    @property
    def hits_count(self) -> int:
        return len(self.hits)


class DuplicateHuntError(Exception):
    pass


def extract_keywords(text: str) -> list[str]:
    text = re.sub(r"[^\w\s/._-]", " ", text)
    tokens = text.split()

    stop_words = {
        "the",
        "a",
        "an",
        "is",
        "are",
        "was",
        "were",
        "be",
        "been",
        "being",
        "have",
        "has",
        "had",
        "do",
        "does",
        "did",
        "will",
        "would",
        "could",
        "should",
        "may",
        "might",
        "can",
        "shall",
        "to",
        "of",
        "in",
        "for",
        "on",
        "with",
        "at",
        "by",
        "from",
        "as",
        "into",
        "through",
        "during",
        "before",
        "after",
        "above",
        "below",
        "between",
        "and",
        "but",
        "or",
        "not",
        "no",
        "this",
        "that",
        "these",
        "those",
        "it",
        "its",
        "we",
        "they",
        "them",
        "their",
        "our",
        "your",
        "my",
        "i",
        "you",
        "he",
        "she",
    }

    keywords: list[str] = []
    seen: set[str] = set()
    for token in tokens:
        lower = token.lower()
        if lower in stop_words or len(lower) < 3:
            continue
        if lower not in seen:
            seen.add(lower)
            keywords.append(token)

    return keywords


def hunt_jira(
    jira: JiraClient,
    project_key: str,
    keywords: list[str],
    jql_template: str,
) -> list[PriorArtHit]:
    if not keywords:
        return []

    keyword_clause = " ".join(keywords[:10])
    jql = jql_template.format(project_key=project_key, keywords=keyword_clause)

    try:
        issues = jira.search_jql(jql, max_results=20)
    except Exception:
        return []

    hits: list[PriorArtHit] = []
    for issue in issues:
        key: str = issue.get("key", "")
        summary: str = issue.get("fields", {}).get("summary", "")
        hits.append(PriorArtHit(source="jira", key_or_ref=key, title_or_summary=summary))

    return hits


def hunt_vector(
    dsn: str,
    query_embedding: list[float],
    threshold: float,
) -> list[PriorArtHit]:
    if not dsn:
        return []

    try:
        with psycopg.connect(dsn) as conn:
            rows = conn.execute(
                """
                SELECT ticket_key, vault_path,
                       1 - (embedding <=> %s::vector) AS similarity
                FROM vantabrain_session_logs
                WHERE embedding IS NOT NULL
                ORDER BY embedding <=> %s::vector
                LIMIT 10
                """,
                (str(query_embedding), str(query_embedding)),
            ).fetchall()
    except Exception:
        return []

    hits: list[PriorArtHit] = []
    for row in rows:
        sim: float = row[2]
        if sim >= threshold:
            hits.append(
                PriorArtHit(
                    source="vector",
                    key_or_ref=row[0],
                    title_or_summary=str(row[1]),
                    similarity=round(sim, 3),
                )
            )
    return hits


def hunt_git(
    repos: list[Path],
    keywords: list[str],
    days: int,
) -> list[PriorArtHit]:
    if not keywords or not repos:
        return []

    since_date = (datetime.now(UTC) - timedelta(days=days)).strftime("%Y-%m-%d")
    hits: list[PriorArtHit] = []
    seen_shas: set[str] = set()

    for repo_path in repos:
        expanded = repo_path.expanduser()
        if not (expanded / ".git").exists():
            continue

        for kw in keywords[:5]:
            try:
                result = subprocess.run(
                    [
                        "git",
                        "log",
                        f"--since={since_date}",
                        "--oneline",
                        f"--grep={kw}",
                        "-i",
                        "--max-count=5",
                    ],
                    cwd=str(expanded),
                    capture_output=True,
                    text=True,
                    timeout=10,
                )
            except (subprocess.TimeoutExpired, FileNotFoundError):
                continue

            for line in result.stdout.strip().splitlines():
                if not line:
                    continue
                parts = line.split(maxsplit=1)
                sha = parts[0]
                msg = parts[1] if len(parts) > 1 else ""
                if sha not in seen_shas:
                    seen_shas.add(sha)
                    hits.append(
                        PriorArtHit(
                            source="git",
                            key_or_ref=f"{expanded.name}@{sha}",
                            title_or_summary=msg,
                        )
                    )

    return hits


def run_hunt(
    config: Config,
    jira: JiraClient,
    problem_statement: str,
    context: str = "ticket_create",
    compute_embedding_fn: Any = None,
) -> PriorArtReport:
    keywords = extract_keywords(problem_statement)
    report = PriorArtReport(query_text=problem_statement, context=context)

    jira_hits = hunt_jira(
        jira,
        config.jira.project_key,
        keywords,
        config.duplicate_hunt.jql_template,
    )
    report.hits.extend(jira_hits)

    if compute_embedding_fn is not None:
        try:
            embedding = compute_embedding_fn(problem_statement)
            vector_hits = hunt_vector(
                config.vantabrain.neon_dsn,
                embedding,
                config.duplicate_hunt.vector_similarity_threshold,
            )
            report.hits.extend(vector_hits)
        except Exception:
            pass

    repo_paths = [Path(r.path) for r in config.repos]
    git_hits = hunt_git(repo_paths, keywords, config.duplicate_hunt.git_grep_days)
    report.hits.extend(git_hits)

    report.requires_disambiguation = len(report.hits) > 0

    return report


def record_hunt(
    dsn: str,
    report: PriorArtReport,
    ticket_key: str | None = None,
    disambiguation_note: str | None = None,
) -> None:
    if not dsn:
        return

    with psycopg.connect(dsn) as conn:
        conn.execute(
            """
            INSERT INTO vantabrain_prior_art_queries
                (query_text, context, ticket_key, hits_count,
                 required_disambiguation, disambiguation_note, run_at)
            VALUES (%s, %s, %s, %s, %s, %s, %s)
            """,
            (
                report.query_text,
                report.context,
                ticket_key,
                report.hits_count,
                report.requires_disambiguation,
                disambiguation_note,
                datetime.now(UTC),
            ),
        )


def format_report(report: PriorArtReport) -> str:
    if not report.hits:
        return (
            f"No prior art found.\n"
            f"Query: {report.query_text[:80]}...\n"
            f"Searched: Jira JQL, vector similarity, git log."
        )

    lines = [f"Found {report.hits_count} prior art hit(s):\n"]
    for i, hit in enumerate(report.hits, 1):
        sim_str = f" (similarity: {hit.similarity})" if hit.similarity else ""
        lines.append(f"  {i}. [{hit.source}] {hit.key_or_ref}: {hit.title_or_summary}{sim_str}")

    if report.requires_disambiguation:
        lines.append(
            "\nDisambiguation required. Review hits above and provide a note "
            "explaining why this is not duplicate work."
        )

    return "\n".join(lines)
