from __future__ import annotations

import os
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import httpx

from micromanage.config import JiraConfig


@dataclass
class CachedResponse:
    data: Any
    fetched_at: float


class JiraClient:
    CACHE_TTL_SECONDS = 60

    def __init__(self, config: JiraConfig) -> None:
        self._config = config
        self._cache: dict[str, CachedResponse] = {}
        self._client = httpx.Client(
            base_url=f"{config.url}/rest/api/3",
            headers={
                "Accept": "application/json",
                "Content-Type": "application/json",
            },
            auth=(config.user_email, config.api_key),
            timeout=30.0,
        )

    def _cache_key(self, method: str, path: str, params: dict[str, str] | None = None) -> str:
        parts = [method, path]
        if params:
            parts.extend(f"{k}={v}" for k, v in sorted(params.items()))
        return "|".join(parts)

    def _get_cached(self, key: str) -> Any | None:
        entry = self._cache.get(key)
        if entry and (time.monotonic() - entry.fetched_at) < self.CACHE_TTL_SECONDS:
            return entry.data
        return None

    def _set_cached(self, key: str, data: Any) -> None:
        self._cache[key] = CachedResponse(data=data, fetched_at=time.monotonic())

    def get_issue(self, issue_key: str) -> dict[str, Any]:
        cache_key = self._cache_key("GET", f"/issue/{issue_key}")
        cached = self._get_cached(cache_key)
        if cached is not None:
            return cached  # type: ignore[no-any-return]
        resp = self._client.get(f"/issue/{issue_key}")
        resp.raise_for_status()
        data: dict[str, Any] = resp.json()
        self._set_cached(cache_key, data)
        return data

    def get_issue_comments(self, issue_key: str) -> list[dict[str, Any]]:
        cache_key = self._cache_key("GET", f"/issue/{issue_key}/comment")
        cached = self._get_cached(cache_key)
        if cached is not None:
            return cached  # type: ignore[no-any-return]
        resp = self._client.get(f"/issue/{issue_key}/comment")
        resp.raise_for_status()
        data = resp.json()
        comments: list[dict[str, Any]] = data.get("comments", [])
        self._set_cached(cache_key, comments)
        return comments

    def add_comment(self, issue_key: str, body: str) -> dict[str, Any]:
        adf_body = {
            "body": {
                "type": "doc",
                "version": 1,
                "content": [
                    {
                        "type": "codeBlock",
                        "content": [{"type": "text", "text": body}],
                    }
                ],
            }
        }
        resp = self._client.post(f"/issue/{issue_key}/comment", json=adf_body)
        resp.raise_for_status()
        self._invalidate_comments(issue_key)
        result: dict[str, Any] = resp.json()
        return result

    def transition_issue(self, issue_key: str, transition_name: str) -> None:
        transitions_resp = self._client.get(f"/issue/{issue_key}/transitions")
        transitions_resp.raise_for_status()
        transitions: list[dict[str, Any]] = transitions_resp.json().get("transitions", [])

        target = None
        for t in transitions:
            if t["name"].lower() == transition_name.lower():
                target = t
                break

        if target is None:
            available = [t["name"] for t in transitions]
            raise JiraError(
                f"Transition '{transition_name}' not available for {issue_key}. "
                f"Available: {', '.join(available)}"
            )

        resp = self._client.post(
            f"/issue/{issue_key}/transitions",
            json={"transition": {"id": target["id"]}},
        )
        resp.raise_for_status()
        self._invalidate_issue(issue_key)

    def get_epic_children(self, epic_key: str) -> list[dict[str, Any]]:
        """Return all child issues of an epic."""
        jql = f'"Epic Link" = {epic_key} OR parent = {epic_key}'
        return self.search_jql(jql, max_results=200)

    def search_jql(self, jql: str, max_results: int = 50) -> list[dict[str, Any]]:
        resp = self._client.post(
            "/search/jql",
            json={
                "jql": jql,
                "maxResults": max_results,
                "fields": ["summary", "status", "issuetype", "parent", "updated", "created", "assignee", "priority"],
            },
        )
        resp.raise_for_status()
        issues: list[dict[str, Any]] = resp.json().get("issues", [])
        return issues

    def create_issue(
        self,
        project_key: str,
        summary: str,
        description: str,
        issue_type: str = "Task",
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "fields": {
                "project": {"key": project_key},
                "summary": summary,
                "description": {
                    "type": "doc",
                    "version": 1,
                    "content": [
                        {
                            "type": "paragraph",
                            "content": [{"type": "text", "text": description}],
                        }
                    ],
                },
                "issuetype": {"name": issue_type},
            }
        }
        resp = self._client.post("/issue", json=payload)
        resp.raise_for_status()
        result: dict[str, Any] = resp.json()
        return result

    def create_issue_with_fields(self, fields: dict[str, Any]) -> dict[str, Any]:
        resp = self._client.post("/issue", json={"fields": fields})
        resp.raise_for_status()
        result: dict[str, Any] = resp.json()
        return result

    def update_issue(self, issue_key: str, fields: dict[str, Any]) -> None:
        resp = self._client.put(f"/issue/{issue_key}", json={"fields": fields})
        resp.raise_for_status()
        self._invalidate_issue(issue_key)

    def get_all_fields(self) -> list[dict[str, Any]]:
        resp = self._client.get("/field")
        resp.raise_for_status()
        result: list[dict[str, Any]] = resp.json()
        return result

    def create_custom_field(
        self, name: str, field_type: str = "textarea",
    ) -> dict[str, Any]:
        type_map = {
            "textarea": "com.atlassian.jira.plugin.system.customfieldtypes:textarea",
            "textfield": "com.atlassian.jira.plugin.system.customfieldtypes:textfield",
        }
        searcher_map = {
            "textarea": "com.atlassian.jira.plugin.system.customfieldtypes:textsearcher",
            "textfield": "com.atlassian.jira.plugin.system.customfieldtypes:textsearcher",
        }
        payload = {
            "name": name,
            "type": type_map[field_type],
            "searcherKey": searcher_map[field_type],
        }
        resp = self._client.post("/field", json=payload)
        resp.raise_for_status()
        result: dict[str, Any] = resp.json()
        return result

    def attach_file(
        self, issue_key: str, file_path: str, filename: str | None = None,
    ) -> dict[str, Any]:
        resolved = Path(file_path).expanduser().resolve()
        if not resolved.is_file():
            raise JiraError(f"File not found: {resolved}")
        fname = filename or resolved.name
        with open(resolved, "rb") as f:
            resp = self._client.post(
                f"/issue/{issue_key}/attachments",
                headers={"X-Atlassian-Token": "no-check"},
                files={"file": (fname, f)},
            )
        resp.raise_for_status()
        result: list[dict[str, Any]] = resp.json()
        return result[0] if result else {}

    def get_comments_since(
        self, issue_key: str, since_id: str | None = None,
    ) -> list[dict[str, Any]]:
        comments = self.get_issue_comments(issue_key)
        if not since_id:
            return comments
        found = False
        newer: list[dict[str, Any]] = []
        for c in comments:
            if found:
                newer.append(c)
            if c.get("id") == since_id:
                found = True
        return newer

    def browse_url(self, issue_key: str) -> str:
        return f"{self._config.url}/browse/{issue_key}"

    def _invalidate_comments(self, issue_key: str) -> None:
        key = self._cache_key("GET", f"/issue/{issue_key}/comment")
        self._cache.pop(key, None)

    def _invalidate_issue(self, issue_key: str) -> None:
        key = self._cache_key("GET", f"/issue/{issue_key}")
        self._cache.pop(key, None)

    def close(self) -> None:
        self._client.close()

    def __enter__(self) -> JiraClient:
        return self

    def __exit__(self, *args: object) -> None:
        self.close()


class JiraError(Exception):
    pass
