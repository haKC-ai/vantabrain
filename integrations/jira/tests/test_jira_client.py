from __future__ import annotations

from unittest.mock import MagicMock

import pytest

from micromanage.config import JiraConfig
from micromanage.jira_client import JiraClient


@pytest.fixture
def jira_config() -> JiraConfig:
    return JiraConfig(
        url="https://example.atlassian.net",
        project_key="PROJ",
        env_file="~/.env_jira",
        allowed_statuses_for_work=["In Progress"],
        api_key="test-key",
        org_id="test-org",
        user_email="test@test.com",
    )


@pytest.fixture
def mock_client(jira_config: JiraConfig) -> JiraClient:
    client = JiraClient(jira_config)
    client._client = MagicMock()
    return client


class TestGetAllFields:
    def test_returns_field_list(self, mock_client: JiraClient):
        mock_resp = MagicMock()
        mock_resp.json.return_value = [
            {"id": "summary", "name": "Summary", "custom": False},
            {"id": "customfield_10041", "name": "Goal", "custom": True},
        ]
        mock_resp.raise_for_status = MagicMock()
        mock_client._client.get.return_value = mock_resp

        fields = mock_client.get_all_fields()
        assert len(fields) == 2
        assert fields[1]["name"] == "Goal"
        mock_client._client.get.assert_called_once_with("/field")


class TestCreateCustomField:
    def test_creates_textarea_field(self, mock_client: JiraClient):
        mock_resp = MagicMock()
        mock_resp.json.return_value = {"id": "customfield_10041", "name": "Goal"}
        mock_resp.raise_for_status = MagicMock()
        mock_client._client.post.return_value = mock_resp

        result = mock_client.create_custom_field("Goal", "textarea")
        assert result["id"] == "customfield_10041"
        call_args = mock_client._client.post.call_args
        assert call_args[0][0] == "/field"
        payload = call_args[1]["json"]
        assert payload["name"] == "Goal"
        assert "textarea" in payload["type"]

    def test_creates_textfield(self, mock_client: JiraClient):
        mock_resp = MagicMock()
        mock_resp.json.return_value = {"id": "customfield_10046", "name": "Branch"}
        mock_resp.raise_for_status = MagicMock()
        mock_client._client.post.return_value = mock_resp

        result = mock_client.create_custom_field("Branch", "textfield")
        assert result["id"] == "customfield_10046"
        payload = mock_client._client.post.call_args[1]["json"]
        assert "textfield" in payload["type"]


class TestUpdateIssue:
    def test_puts_fields(self, mock_client: JiraClient):
        mock_resp = MagicMock()
        mock_resp.status_code = 204
        mock_resp.raise_for_status = MagicMock()
        mock_client._client.put.return_value = mock_resp

        mock_client.update_issue("PROJ-42", {"summary": "New title"})
        call_args = mock_client._client.put.call_args
        assert call_args[0][0] == "/issue/PROJ-42"
        assert call_args[1]["json"] == {"fields": {"summary": "New title"}}

    def test_invalidates_cache(self, mock_client: JiraClient):
        mock_resp = MagicMock()
        mock_resp.raise_for_status = MagicMock()
        mock_client._client.put.return_value = mock_resp

        mock_client._cache["GET|/issue/PROJ-42"] = MagicMock()
        mock_client.update_issue("PROJ-42", {"summary": "X"})
        assert "GET|/issue/PROJ-42" not in mock_client._cache


class TestCreateIssueWithFields:
    def test_posts_full_payload(self, mock_client: JiraClient):
        mock_resp = MagicMock()
        mock_resp.json.return_value = {"id": "10200", "key": "PROJ-200"}
        mock_resp.raise_for_status = MagicMock()
        mock_client._client.post.return_value = mock_resp

        fields = {
            "project": {"key": "DC"},
            "issuetype": {"id": "10006"},
            "summary": "Test ticket",
            "customfield_10041": {"type": "doc", "version": 1, "content": []},
        }
        result = mock_client.create_issue_with_fields(fields)
        assert result["key"] == "PROJ-200"
        call_args = mock_client._client.post.call_args
        assert call_args[0][0] == "/issue"
        assert call_args[1]["json"] == {"fields": fields}
