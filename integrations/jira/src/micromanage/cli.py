from __future__ import annotations

import os
import sys
from pathlib import Path
from typing import Any

import click

from micromanage.comment_parser import (
    CommentParseError,
    format_comment,
)
from micromanage.config import Config, load_config, write_default_config
from micromanage.duplicate_hunt import format_report, record_hunt, run_hunt
from micromanage.hooks.install import install_hooks_for_repos
from micromanage.jira_client import JiraClient
from micromanage.session import SessionManager
from micromanage.ticket_validator import (
    TicketFields,
    format_validation_errors,
    validate_ticket,
)
from micromanage.vantabrain import VantaBrainWriter


def _load() -> Config:
    return load_config()


def _err(msg: str) -> None:
    click.echo(f"ERROR: {msg}", err=True)


def _warn(msg: str) -> None:
    click.echo(f"WARNING: {msg}", err=True)


@click.group()
def cli() -> None:
    pass


# --- session commands ---


@cli.group()
def session() -> None:
    pass


@session.command("start")
@click.option("--identity", default=None, help="Specific identity to use.")
def session_start(identity: str | None) -> None:
    config = _load()
    mgr = SessionManager(config)

    stale = mgr.get_stale_and_dirty()
    if stale:
        click.echo(f"\n{len(stale)} stale/dirty session(s) found:\n")
        for s in stale:
            ticket_str = f" holding {s.current_ticket}" if s.current_ticket else ""
            click.echo(f"  {s.identity} ({s.status}){ticket_str} — last seen {s.last_heartbeat}")

        click.echo()
        for s in stale:
            choice = click.prompt(
                f"  {s.identity}: [r]evive / [R]elease / [s]kip",
                type=click.Choice(["r", "R", "s"], case_sensitive=True),
                default="s",
            )
            if choice == "r":
                mgr.revive_session(s.identity)
                click.echo(f"    Revived {s.identity}")
            elif choice == "R":
                mgr.release_session(s.identity)
                click.echo(f"    Released {s.identity}")
            else:
                click.echo(f"    Skipped {s.identity}")
        click.echo()

    info = mgr.start_session(identity)
    click.echo(f"Session started: {info.identity}")
    click.echo(f"export DC_SESSION_IDENTITY={info.identity}")


@session.command("list")
@click.option("--stale", "filter_status", flag_value="stale")
@click.option("--active", "filter_status", flag_value="active")
@click.option("--all", "filter_status", flag_value=None, default=True)
def session_list(filter_status: str | None) -> None:
    config = _load()
    mgr = SessionManager(config)
    sessions = mgr.list_sessions(status_filter=filter_status)

    if not sessions:
        click.echo("No sessions found.")
        return

    click.echo(f"{'Identity':<25} {'Status':<12} {'Ticket':<12} {'Last Heartbeat'}")
    click.echo("-" * 75)
    for s in sessions:
        ticket = s.current_ticket or "-"
        click.echo(f"{s.identity:<25} {s.status:<12} {ticket:<12} {s.last_heartbeat}")


@session.command("release")
@click.argument("identity")
def session_release(identity: str) -> None:
    config = _load()
    mgr = SessionManager(config)
    mgr.release_session(identity)
    click.echo(f"Released session {identity}")


@session.command("revive")
@click.argument("identity")
def session_revive(identity: str) -> None:
    config = _load()
    mgr = SessionManager(config)
    mgr.revive_session(identity)
    click.echo(f"Revived session {identity}")


@session.command("heartbeat")
def session_heartbeat() -> None:
    identity = os.environ.get("DC_SESSION_IDENTITY", "")
    if not identity:
        _err("DC_SESSION_IDENTITY not set. Start a session first.")
        sys.exit(1)

    config = _load()
    mgr = SessionManager(config)
    mgr.heartbeat(identity)


@session.command("end")
@click.option(
    "--status",
    type=click.Choice(["complete", "handoff"]),
    default="complete",
)
def session_end(status: str) -> None:
    identity = os.environ.get("DC_SESSION_IDENTITY", "")
    if not identity:
        _err("DC_SESSION_IDENTITY not set.")
        sys.exit(1)

    mapped = "completed" if status == "complete" else "handoff"
    config = _load()
    mgr = SessionManager(config)
    mgr.end_session(identity, mapped)
    click.echo(f"Session {identity} ended ({mapped})")


# --- ticket commands ---


@cli.group()
def ticket() -> None:
    pass


@ticket.command("create")
def ticket_create() -> None:
    config = _load()

    click.echo("Create a new ticket. All fields are validated before submission.\n")

    title = click.prompt("Title (imperative verb + specific object, 15-80 chars)")
    problem_statement = click.prompt("Problem statement (min 100 chars, what/why/impact)")
    click.echo("Acceptance criteria (min 2, one per line, empty line to finish):")
    criteria: list[str] = []
    while True:
        line = click.prompt("  -", default="", show_default=False)
        if not line:
            break
        criteria.append(line)

    click.echo("Scope in (one per line, empty to finish):")
    scope_in: list[str] = []
    while True:
        line = click.prompt("  +", default="", show_default=False)
        if not line:
            break
        scope_in.append(line)

    click.echo("Scope out (min 1, one per line, empty to finish):")
    scope_out: list[str] = []
    while True:
        line = click.prompt("  -", default="", show_default=False)
        if not line:
            break
        scope_out.append(line)

    definition_of_done = click.prompt("Definition of done")
    rollback_plan = click.prompt("Rollback plan (or 'none')", default="none")
    if rollback_plan.lower() == "none":
        rollback_plan = ""

    click.echo("\nRunning duplicate hunt...")
    jira = JiraClient(config.jira)
    report = run_hunt(config, jira, problem_statement, context="ticket_create")
    click.echo(format_report(report))

    disambiguation = ""
    if report.requires_disambiguation:
        disambiguation = click.prompt(
            "\nDisambiguation required. Explain why this is not duplicate work"
        )

    prior_art_text = format_report(report)
    if disambiguation:
        prior_art_text += f"\n\nDisambiguation: {disambiguation}"

    fields = TicketFields(
        title=title,
        problem_statement=problem_statement,
        acceptance_criteria=criteria,
        prior_art=prior_art_text,
        scope_in=scope_in,
        scope_out=scope_out,
        definition_of_done=definition_of_done,
        rollback_plan=rollback_plan,
    )

    result = validate_ticket(fields, config.deployable_paths)
    if not result.valid:
        _err(format_validation_errors(result))
        sys.exit(2)

    description = (
        f"## Problem\n{problem_statement}\n\n"
        f"## Acceptance Criteria\n" + "\n".join(f"- {c}" for c in criteria) + "\n\n"
        "## Scope In\n" + "\n".join(f"- {s}" for s in scope_in) + "\n\n"
        "## Scope Out\n" + "\n".join(f"- {s}" for s in scope_out) + "\n\n"
        f"## Definition of Done\n{definition_of_done}\n\n"
        f"## Prior Art\n{prior_art_text}\n"
    )
    if rollback_plan:
        description += f"\n## Rollback Plan\n{rollback_plan}\n"

    try:
        issue = jira.create_issue(config.jira.project_key, title, description)
        key = issue.get("key", "unknown")
        click.echo(f"\nTicket created: {key}")
        click.echo(f"  {config.jira.url}/browse/{key}")
    except Exception as e:
        _err(f"Jira API error: {e}")
        sys.exit(3)
    finally:
        jira.close()

    record_hunt(config.vantabrain.neon_dsn, report, key, disambiguation or None)


@ticket.command("claim")
@click.argument("ticket_key")
def ticket_claim(ticket_key: str) -> None:
    identity = os.environ.get("DC_SESSION_IDENTITY", "")
    if not identity:
        _err("DC_SESSION_IDENTITY not set. Start a session first.")
        sys.exit(1)

    config = _load()
    jira = JiraClient(config.jira)
    mgr = SessionManager(config)

    try:
        issue = jira.get_issue(ticket_key)
    except Exception as e:
        _err(f"Cannot fetch {ticket_key}: {e}")
        sys.exit(3)

    click.echo(f"Claiming {ticket_key}: {issue['fields']['summary']}")

    click.echo("\nRunning duplicate hunt on ticket description...")
    desc = issue.get("fields", {}).get("description", "") or ""
    if isinstance(desc, dict):
        desc = str(desc)
    report = run_hunt(config, jira, desc, context="session_claim")
    click.echo(format_report(report))

    disambiguation = ""
    if report.requires_disambiguation:
        disambiguation = click.prompt("Disambiguation required. Why is this not duplicate work?")

    click.echo("\nEnter your plan (one step per line, empty to finish):")
    plan: list[str] = []
    while True:
        line = click.prompt("  -", default="", show_default=False)
        if not line:
            break
        plan.append(line)

    if not plan:
        _err("Plan cannot be empty.")
        sys.exit(2)

    eta = click.prompt("ETA in minutes", type=int)

    mgr.claim_ticket(identity, ticket_key)

    comment_body = format_comment(
        identity,
        "CLAIM",
        {"plan": plan, "dependencies": [], "eta_minutes": eta},
    )
    jira.add_comment(ticket_key, comment_body)

    vb = VantaBrainWriter(config)
    vb.write_claim(ticket_key, identity, plan, eta)

    click.echo(f"\nClaimed {ticket_key}. CLAIM comment posted. Vault file created.")
    record_hunt(config.vantabrain.neon_dsn, report, ticket_key, disambiguation or None)
    jira.close()


@ticket.command("comment")
@click.argument("ticket_key")
@click.argument(
    "comment_type",
    type=click.Choice(
        ["CLAIM", "PROGRESS", "HANDOFF", "COMPLETE", "BLOCKED"],
        case_sensitive=True,
    ),
)
def ticket_comment(ticket_key: str, comment_type: str) -> None:
    identity = os.environ.get("DC_SESSION_IDENTITY", "")
    if not identity:
        _err("DC_SESSION_IDENTITY not set.")
        sys.exit(1)

    config = _load()
    jira = JiraClient(config.jira)
    vb = VantaBrainWriter(config)
    body: dict[str, Any] = {}

    if comment_type == "CLAIM":
        click.echo("Plan (one step per line, empty to finish):")
        plan: list[str] = []
        while True:
            line = click.prompt("  -", default="", show_default=False)
            if not line:
                break
            plan.append(line)
        eta = click.prompt("ETA in minutes", type=int)
        body = {"plan": plan, "dependencies": [], "eta_minutes": eta}

    elif comment_type == "PROGRESS":
        click.echo("Done items (one per line, empty to finish):")
        done: list[str] = []
        while True:
            line = click.prompt("  -", default="", show_default=False)
            if not line:
                break
            done.append(line)
        now_doing = click.prompt("Currently working on")
        blockers = click.prompt("Blockers", default="none")
        body = {"done": done, "now": now_doing, "blockers": blockers}

    elif comment_type == "HANDOFF":
        branch = click.prompt("Branch")
        last_commit = click.prompt("Last commit SHA")
        click.echo("Next session must (one per line, empty to finish):")
        next_must: list[str] = []
        while True:
            line = click.prompt("  -", default="", show_default=False)
            if not line:
                break
            next_must.append(line)
        click.echo("Gotchas (one per line, empty to finish):")
        gotchas: list[str] = []
        while True:
            line = click.prompt("  -", default="", show_default=False)
            if not line:
                break
            gotchas.append(line)
        vault_path = str(vb.session_vault_path(ticket_key, identity))
        body = {
            "branch": branch,
            "last_commit": last_commit,
            "next_session_must": next_must,
            "gotchas": gotchas or ["none"],
            "vantabrain_log": vault_path,
        }

    elif comment_type == "COMPLETE":
        click.echo("Artifacts (commits, files — one per line, empty to finish):")
        artifacts: list[str] = []
        while True:
            line = click.prompt("  -", default="", show_default=False)
            if not line:
                break
            artifacts.append(line)
        verification = click.prompt("Verification (commands run, tests passed)")
        followups = click.prompt("Follow-up tickets (comma-separated, or 'none')", default="none")
        followup_list = (
            [f.strip() for f in followups.split(",") if f.strip()] if followups != "none" else []
        )
        body = {
            "artifacts": artifacts,
            "verification": verification,
            "followups": followup_list,
        }

    elif comment_type == "BLOCKED":
        blocker = click.prompt("Blocker (one sentence)")
        need = click.prompt("Need (human / external / DC-N)")
        body = {"blocker": blocker, "need": need, "pinged": []}

    try:
        comment_text = format_comment(identity, comment_type, body)
    except CommentParseError as e:
        _err(str(e))
        sys.exit(2)

    jira.add_comment(ticket_key, comment_text)
    click.echo(f"{comment_type} comment posted to {ticket_key}.")

    if comment_type == "PROGRESS":
        vb.append_progress(ticket_key, identity, body.get("now", ""))
    elif comment_type == "COMPLETE":
        vb.write_completion(
            ticket_key, identity, body.get("artifacts", []), body.get("verification", "")
        )
    elif comment_type == "HANDOFF":
        vb.write_handoff(
            ticket_key,
            identity,
            body.get("branch", ""),
            body.get("last_commit", ""),
            body.get("next_session_must", []),
            body.get("gotchas", []),
        )

    jira.close()


@ticket.command("open")
@click.argument("summary")
@click.option("--description", "-d", default="", help="Ticket description.")
@click.option("--attach", "-a", multiple=True, type=click.Path(), help="Files to attach.")
@click.option("--await-review", is_flag=True, help="Mark ticket as awaiting human review.")
@click.option("--context-from", type=click.Path(exists=True), help="Read description from file.")
def ticket_open(
    summary: str,
    description: str,
    attach: tuple[str, ...],
    await_review: bool,
    context_from: str | None,
) -> None:
    """Create a ticket quickly, attach files, optionally await review."""
    config = _load()
    jira = JiraClient(config.jira)

    if context_from:
        try:
            file_content = Path(context_from).read_text()[:3000]
            description = f"{description}\n\n{file_content}" if description else file_content
        except OSError as e:
            _err(f"Cannot read {context_from}: {e}")
            sys.exit(1)

    if not description:
        description = summary

    try:
        issue = jira.create_issue(config.jira.project_key, summary, description)
        key = issue.get("key", "unknown")
        url = jira.browse_url(key)
        click.echo(f"Created {key}: {url}")

        for file_path in attach:
            try:
                result = jira.attach_file(key, file_path)
                fname = result.get("filename", file_path)
                click.echo(f"  Attached: {fname}")
            except Exception as e:
                _warn(f"Failed to attach {file_path}: {e}")

        identity = os.environ.get("DC_SESSION_IDENTITY", "")

        if identity:
            mgr = SessionManager(config)
            try:
                mgr.claim_ticket(identity, key)
                click.echo(f"  Claimed by {identity}")
            except Exception as e:
                _warn(f"Auto-claim failed: {e}")

            comment_body = format_comment(
                identity,
                "CLAIM",
                {
                    "plan": [summary],
                    "eta_minutes": 60,
                },
            )
            jira.add_comment(key, comment_body)

        if await_review:
            state_file = Path("~/.micromanage-active").expanduser()
            if state_file.exists():
                import json as _json

                try:
                    state = _json.loads(state_file.read_text())
                    reviews = state.get("pending_reviews", [])
                    last_comment = jira.get_issue_comments(key)
                    last_id = last_comment[-1]["id"] if last_comment else None
                    reviews.append({
                        "ticket_key": key,
                        "posted_at": __import__("datetime").datetime.now(
                            __import__("datetime").UTC
                        ).isoformat(),
                        "description": summary,
                        "last_seen_comment_id": last_id,
                        "attachments": [str(Path(f).name) for f in attach],
                    })
                    state["pending_reviews"] = reviews
                    state_file.write_text(_json.dumps(state))
                    click.echo(f"  Awaiting review on {key} — heartbeat will poll for response")
                except (ValueError, OSError) as e:
                    _warn(f"Could not set await state: {e}")
            else:
                _warn("No active session state — --await-review requires an active hook session")

        click.echo(f"\n{url}")
    except Exception as e:
        _err(f"Jira error: {e}")
        sys.exit(3)
    finally:
        jira.close()


@ticket.command("force-release")
@click.argument("ticket_key")
@click.option("--reason", default="", help="Reason for force release.")
def ticket_force_release(ticket_key: str, reason: str) -> None:
    config = _load()
    mgr = SessionManager(config)
    mgr.force_release_ticket(ticket_key, reason)
    click.echo(f"Force-released {ticket_key}.")


@ticket.command("list")
@click.option("--mine", is_flag=True)
@click.option("--unassigned", is_flag=True)
@click.option("--stale-held", is_flag=True)
def ticket_list(mine: bool, unassigned: bool, stale_held: bool) -> None:
    config = _load()
    jira = JiraClient(config.jira)

    jql_parts = [f"project = {config.jira.project_key}"]

    if mine:
        identity = os.environ.get("DC_SESSION_IDENTITY", "")
        if not identity:
            _err("DC_SESSION_IDENTITY not set.")
            sys.exit(1)
        jql_parts.append(f'comment ~ "{identity}"')

    if unassigned:
        jql_parts.append("assignee is EMPTY")

    jql = " AND ".join(jql_parts) + " ORDER BY updated DESC"

    try:
        issues = jira.search_jql(jql)
    except Exception as e:
        _err(f"Jira search failed: {e}")
        sys.exit(3)

    for issue in issues:
        key = issue["key"]
        summary = issue["fields"]["summary"]
        status = issue["fields"]["status"]["name"]
        click.echo(f"  {key} [{status}] {summary}")

    jira.close()


# --- hunt command ---


@cli.command("hunt")
@click.argument("problem_statement")
def hunt(problem_statement: str) -> None:
    config = _load()
    jira = JiraClient(config.jira)

    vb = VantaBrainWriter(config)
    report = run_hunt(config, jira, problem_statement, compute_embedding_fn=vb.compute_embedding)
    click.echo(format_report(report))
    jira.close()


# --- bootstrap command ---


@cli.command("bootstrap")
def bootstrap() -> None:

    config_path = write_default_config()
    click.echo(f"Config written to {config_path}")

    config = _load()

    python_version = sys.version.split()[0]
    major, minor = python_version.split(".")[:2]
    if int(major) < 3 or (int(major) == 3 and int(minor) < 12):
        _err(f"Python 3.12+ required, got {python_version}")
        sys.exit(1)
    click.echo(f"Python {python_version} OK")

    if config.vantabrain.neon_dsn:
        try:
            import psycopg

            with psycopg.connect(config.vantabrain.neon_dsn) as conn:
                conn.execute("SELECT 1")
            click.echo("Postgres connectivity OK")

            from micromanage.sql_migrate import run_migrations

            run_migrations(config.vantabrain.neon_dsn)
            click.echo("Migrations applied")
        except Exception as e:
            _err(f"Postgres error: {e}")
    else:
        _warn("NEON_DSN not set. Skipping database setup.")

    if config.jira.api_key:
        jira = JiraClient(config.jira)
        try:
            jira.search_jql(f"project = {config.jira.project_key}", max_results=1)
            click.echo("Jira connectivity OK")
        except Exception as e:
            _err(f"Jira error: {e}")
        finally:
            jira.close()
    else:
        _warn("JIRA_API_KEY not set. Skipping Jira check.")

    vb = VantaBrainWriter(config)
    vb.ensure_vault_dirs()
    click.echo(f"Vault directories created at {config.vantabrain.vault_path}")

    repo_paths = [Path(r.path) for r in config.repos]
    if repo_paths:
        results = install_hooks_for_repos(repo_paths)
        for repo, hooks in results.items():
            for h in hooks:
                click.echo(f"  {repo}: {h}")
    else:
        click.echo("No repos configured. Add repos to config.yaml or use 'dc repos add'.")

    click.echo(
        "\nBootstrap complete. Manual steps remaining:\n"
        "  1. Configure Jira workflow: To Do -> In Progress -> Done\n"
        "  2. Set JIRA_USER_EMAIL in ~/.env_jira if not done\n"
        "  3. Set NEON_DSN in ~/.env_vantabrain if not done\n"
        "  4. Add repos: edit ~/.config/micromanage/config.yaml repos section"
    )


# --- doctor command ---


@cli.command("doctor")
def doctor() -> None:
    config = _load()
    all_ok = True

    python_version = sys.version.split()[0]
    click.echo(f"Python: {python_version}")

    if config.vantabrain.neon_dsn:
        try:
            import psycopg

            with psycopg.connect(config.vantabrain.neon_dsn) as conn:
                conn.execute("SELECT 1")
            click.echo("Neon Postgres: connected")
        except Exception as e:
            click.echo(f"Neon Postgres: FAILED ({e})")
            all_ok = False
    else:
        click.echo("Neon Postgres: not configured (NEON_DSN missing)")
        all_ok = False

    if config.jira.api_key:
        jira = JiraClient(config.jira)
        try:
            jira.search_jql(f"project = {config.jira.project_key}", max_results=1)
            click.echo("Jira: connected")
        except Exception as e:
            click.echo(f"Jira: FAILED ({e})")
            all_ok = False
        finally:
            jira.close()
    else:
        click.echo("Jira: not configured (JIRA_API_KEY missing)")
        all_ok = False

    vault_path = Path(config.vantabrain.vault_path).expanduser()
    if vault_path.exists():
        click.echo(f"Vault: {vault_path} exists")
    else:
        click.echo(f"Vault: {vault_path} missing. Run 'dc bootstrap'.")
        all_ok = False

    identity = os.environ.get("DC_SESSION_IDENTITY", "")
    if identity:
        click.echo(f"Session identity: {identity}")
    else:
        click.echo("Session identity: not set (DC_SESSION_IDENTITY missing)")

    if all_ok:
        click.echo("\nAll checks passed.")
    else:
        click.echo("\nSome checks failed. Fix the issues above.")
        sys.exit(1)


# --- hooks install command ---


@cli.group("hooks")
def hooks_group() -> None:
    pass


@hooks_group.command("install")
@click.argument("repo_path", type=click.Path(exists=True))
def hooks_install(repo_path: str) -> None:
    from micromanage.hooks.install import install_hooks

    results = install_hooks(Path(repo_path))
    for msg in results:
        click.echo(f"  {msg}")


# --- status command ---


@cli.command("status")
def status() -> None:
    config = _load()
    mgr = SessionManager(config)
    jira = JiraClient(config.jira)

    click.echo("ACTIVE SESSIONS")
    click.echo("=" * 70)
    active = mgr.list_sessions()
    live = [s for s in active if s.status in ("active", "idle", "stale", "handoff")]
    if not live:
        click.echo("  (none)")
    for s in live:
        icon = {"active": ">>", "idle": "zz", "stale": "!!", "handoff": "->"}
        ticket_str = s.current_ticket or "no ticket"
        click.echo(
            f"  [{icon.get(s.status, '??')}] {s.identity:<22} "
            f"{s.status:<10} {ticket_str:<10} host={s.host}"
        )

    click.echo()
    click.echo("HELD TICKETS")
    click.echo("=" * 70)

    import psycopg

    with psycopg.connect(config.vantabrain.neon_dsn) as conn:
        claims = conn.execute(
            "SELECT ticket_key, held_by, claimed_at FROM vantabrain_ticket_claims "
            "WHERE released_at IS NULL ORDER BY claimed_at DESC"
        ).fetchall()

    if not claims:
        click.echo("  (no tickets held)")
    else:
        for c in claims:
            ticket_key: str = c[0]
            try:
                issue = jira.get_issue(ticket_key)
                summary = issue["fields"]["summary"][:50]
                jira_status = issue["fields"]["status"]["name"]
            except Exception:
                summary = "(could not fetch)"
                jira_status = "?"
            click.echo(f"  {ticket_key} [{jira_status}] {summary}")
            click.echo(f"    held by {c[1]} since {c[2]}")

    click.echo()
    click.echo("OPEN DC TICKETS (Jira)")
    click.echo("=" * 70)
    try:
        issues = jira.search_jql(
            f"project = {config.jira.project_key} AND statusCategory != Done ORDER BY updated DESC",
            max_results=20,
        )
        held_keys = {c[0] for c in claims}
        if not issues:
            click.echo("  (no open tickets)")
        for issue in issues:
            key = issue["key"]
            summary = issue["fields"]["summary"][:55]
            jira_status = issue["fields"]["status"]["name"]
            claim_marker = " [CLAIMED]" if key in held_keys else " [FREE]"
            click.echo(f"  {key} [{jira_status}]{claim_marker} {summary}")
    except Exception as e:
        _warn(f"Could not fetch Jira tickets: {e}")

    jira.close()


# --- roadmap command ---


@cli.command("roadmap")
@click.option("--all", "include_all", is_flag=True, help="Include completed epics.")
@click.option("--epic", "epic_key", default=None, help="Zoom into a specific epic's children.")
def roadmap(include_all: bool, epic_key: str | None) -> None:
    """Show a terminal timeline of epics with progress bars."""
    from micromanage.roadmap import fetch_epic_progress, render_roadmap

    config = _load()
    jira = JiraClient(config.jira)

    try:
        if epic_key:
            children = jira.get_epic_children(epic_key)
            if not children:
                click.echo(f"No children found for epic {epic_key}.")
                return

            click.echo(f"CHILDREN OF {epic_key}")
            click.echo("=" * 70)
            for child in children:
                key = child["key"]
                summary = child.get("fields", {}).get("summary", "")
                status = child.get("fields", {}).get("status", {}).get("name", "")
                click.echo(f"  {key:<12} [{status}] {summary}")
            click.echo(f"\n  {len(children)} child issue(s).")
        else:
            active_only = not include_all
            epics = fetch_epic_progress(jira, config.jira.project_key, active_only=active_only)
            click.echo(render_roadmap(epics))
    except Exception as e:
        _err(f"Roadmap fetch failed: {e}")
        raise SystemExit(3)
    finally:
        jira.close()


# --- patrol command ---


@cli.command("patrol")
def patrol_cmd() -> None:
    from micromanage.patrol import Patrol
    from micromanage.patrol import format_report as fmt_patrol

    config = _load()
    p = Patrol(config)
    report = p.patrol_once()
    click.echo(fmt_patrol(report))
