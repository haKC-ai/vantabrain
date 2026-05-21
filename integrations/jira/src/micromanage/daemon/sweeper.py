from __future__ import annotations

import logging
import signal
import time
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import psycopg

from micromanage.config import Config, load_config
from micromanage.jira_client import JiraClient
from micromanage.notifier import LogFileNotifier

LOG_PATH = Path("/var/log/micromanage/sweeper.log")

logger = logging.getLogger("micromanage.sweeper")


class Sweeper:
    def __init__(self, config: Config) -> None:
        self._config = config
        self._dsn = config.vantabrain.neon_dsn
        self._running = True
        self._notifier = LogFileNotifier()

    def _connect(self) -> psycopg.Connection[Any]:
        return psycopg.connect(self._dsn)

    def _log_transition(
        self,
        identity: str,
        from_status: str,
        to_status: str,
        ticket: str | None,
    ) -> None:
        ts = datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
        line = f"{ts} | {identity} | {from_status} -> {to_status} | ticket={ticket or 'none'}\n"
        LOG_PATH.parent.mkdir(parents=True, exist_ok=True)
        with open(LOG_PATH, "a") as f:
            f.write(line)
        logger.info("Transition: %s %s -> %s", identity, from_status, to_status)

    def _post_stale_warning(self, identity: str, ticket_key: str, duration: timedelta) -> None:
        hours = int(duration.total_seconds() / 3600)
        minutes = int((duration.total_seconds() % 3600) / 60)
        duration_str = f"{hours}h{minutes}m" if hours else f"{minutes}m"

        ts = datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
        comment_body = (
            f"[SYSTEM | STALE WARNING @ {ts}] "
            f"Session {identity} no signal for {duration_str}. Ticket still held."
        )

        try:
            jira = JiraClient(self._config.jira)
            jira.add_comment(ticket_key, comment_body)
            jira.close()
        except Exception as e:
            logger.error("Failed to post stale warning for %s on %s: %s", identity, ticket_key, e)

        self._notifier.notify(
            f"Stale session: {identity}",
            f"No signal for {duration_str}. Ticket {ticket_key} still held.",
        )

    def sweep_once(self) -> None:
        now = datetime.now(UTC)
        idle_threshold = now - timedelta(minutes=self._config.sessions.idle_after_minutes)
        stale_threshold = now - timedelta(minutes=self._config.sessions.stale_after_minutes)

        with self._connect() as conn:
            idle_rows = conn.execute(
                """
                SELECT identity, current_ticket
                FROM vantabrain_sessions
                WHERE status = 'active' AND last_heartbeat < %s
                """,
                (idle_threshold,),
            ).fetchall()

            for row in idle_rows:
                identity: str = row[0]
                ticket: str | None = row[1]
                conn.execute(
                    "UPDATE vantabrain_sessions SET status = 'idle' WHERE identity = %s",
                    (identity,),
                )
                self._log_transition(identity, "active", "idle", ticket)

            stale_rows = conn.execute(
                """
                SELECT identity, current_ticket, last_heartbeat
                FROM vantabrain_sessions
                WHERE status = 'idle' AND last_heartbeat < %s
                """,
                (stale_threshold,),
            ).fetchall()

            for row in stale_rows:
                identity = row[0]
                ticket = row[1]
                last_hb: datetime = row[2]
                conn.execute(
                    "UPDATE vantabrain_sessions SET status = 'stale' WHERE identity = %s",
                    (identity,),
                )
                self._log_transition(identity, "idle", "stale", ticket)

                if ticket:
                    duration = now - last_hb
                    self._post_stale_warning(identity, ticket, duration)

    def run(self, poll_interval: int = 60, patrol_every: int = 5) -> None:
        logger.info(
            "Sweeper started. Poll: %ds, patrol every %d cycles",
            poll_interval,
            patrol_every,
        )

        def handle_signal(signum: int, frame: Any) -> None:
            logger.info("Received signal %d, shutting down.", signum)
            self._running = False

        signal.signal(signal.SIGTERM, handle_signal)
        signal.signal(signal.SIGINT, handle_signal)

        cycle = 0
        while self._running:
            try:
                self.sweep_once()
            except Exception as e:
                logger.error("Sweep error: %s", e)

            cycle += 1
            if cycle % patrol_every == 0:
                try:
                    from micromanage.patrol import Patrol

                    patrol = Patrol(self._config)
                    report = patrol.patrol_once()
                    if report.enrolled > 0 or report.warnings > 0:
                        logger.info(
                            "Patrol: enrolled=%d warnings=%d", report.enrolled, report.warnings
                        )
                        for f in report.findings:
                            if "no action" not in f.action_taken:
                                logger.info(
                                    "  [%s] %s -> %s",
                                    f.source,
                                    f.description,
                                    f.action_taken,
                                )
                except Exception as e:
                    logger.error("Patrol error: %s", e)

            time.sleep(poll_interval)

        logger.info("Sweeper stopped.")


def main() -> None:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(name)s %(levelname)s %(message)s",
    )
    config = load_config()
    sweeper = Sweeper(config)
    sweeper.run()


if __name__ == "__main__":
    main()
