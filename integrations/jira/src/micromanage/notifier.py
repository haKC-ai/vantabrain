from __future__ import annotations

import logging
from abc import ABC, abstractmethod
from datetime import UTC, datetime
from pathlib import Path

logger = logging.getLogger("micromanage.notifier")


class Notifier(ABC):
    @abstractmethod
    def notify(self, subject: str, message: str) -> None: ...


class LogFileNotifier(Notifier):
    def __init__(self, log_path: Path | None = None) -> None:
        self._log_path = log_path or Path("/var/log/micromanage/notifications.log")
        self._log_path.parent.mkdir(parents=True, exist_ok=True)

    def notify(self, subject: str, message: str) -> None:
        ts = datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
        line = f"[{ts}] {subject}: {message}\n"
        with open(self._log_path, "a") as f:
            f.write(line)
        logger.info("Notification logged: %s", subject)
