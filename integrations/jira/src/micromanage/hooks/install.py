from __future__ import annotations

import stat
from pathlib import Path

PRE_COMMIT_SCRIPT = """\
#!/usr/bin/env python3
import sys
from micromanage.hooks.pre_commit import run_pre_commit
sys.exit(run_pre_commit())
"""

PRE_PUSH_SCRIPT = """\
#!/usr/bin/env python3
import sys
from micromanage.hooks.pre_push import run_pre_push
sys.exit(run_pre_push())
"""


class HookInstallError(Exception):
    pass


def install_hooks(repo_path: Path) -> list[str]:
    hooks_dir = repo_path / ".git" / "hooks"
    if not hooks_dir.exists():
        raise HookInstallError(
            f"No .git/hooks directory at {repo_path}. "
            f"Is this a git repository? Run 'git init' first."
        )

    installed: list[str] = []

    for name, script in [("pre-commit", PRE_COMMIT_SCRIPT), ("pre-push", PRE_PUSH_SCRIPT)]:
        hook_path = hooks_dir / name
        backup_path = hooks_dir / f"{name}.bak"

        if hook_path.exists():
            existing = hook_path.read_text()
            if "micromanage" in existing:
                installed.append(f"{name} (already installed, skipped)")
                continue
            hook_path.rename(backup_path)
            installed.append(f"{name} (existing hook backed up to {name}.bak)")
        else:
            installed.append(f"{name} (installed)")

        hook_path.write_text(script)
        hook_path.chmod(hook_path.stat().st_mode | stat.S_IEXEC)

    return installed


def install_hooks_for_repos(repo_paths: list[Path]) -> dict[str, list[str]]:
    results: dict[str, list[str]] = {}
    for repo_path in repo_paths:
        expanded = repo_path.expanduser()
        try:
            results[str(expanded)] = install_hooks(expanded)
        except HookInstallError as e:
            results[str(expanded)] = [f"ERROR: {e}"]
    return results
