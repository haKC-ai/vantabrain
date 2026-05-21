from __future__ import annotations

from micromanage.adf import bullet_list, doc, from_template_section, paragraph, text


class TestText:
    def test_single_paragraph(self):
        result = text("Hello world")
        assert result == {
            "type": "doc",
            "version": 1,
            "content": [
                {
                    "type": "paragraph",
                    "content": [{"type": "text", "text": "Hello world"}],
                }
            ],
        }

    def test_empty_string_returns_empty_doc(self):
        result = text("")
        assert result == {"type": "doc", "version": 1, "content": []}


class TestParagraph:
    def test_returns_paragraph_node(self):
        result = paragraph("Some text")
        assert result == {
            "type": "paragraph",
            "content": [{"type": "text", "text": "Some text"}],
        }


class TestBulletList:
    def test_multiple_items(self):
        result = bullet_list(["Item one", "Item two"])
        assert result == {
            "type": "doc",
            "version": 1,
            "content": [
                {
                    "type": "bulletList",
                    "content": [
                        {
                            "type": "listItem",
                            "content": [
                                {
                                    "type": "paragraph",
                                    "content": [{"type": "text", "text": "Item one"}],
                                }
                            ],
                        },
                        {
                            "type": "listItem",
                            "content": [
                                {
                                    "type": "paragraph",
                                    "content": [{"type": "text", "text": "Item two"}],
                                }
                            ],
                        },
                    ],
                }
            ],
        }

    def test_empty_list(self):
        result = bullet_list([])
        assert result == {"type": "doc", "version": 1, "content": []}


class TestDoc:
    def test_wraps_nodes(self):
        p = paragraph("Hello")
        result = doc([p])
        assert result == {"type": "doc", "version": 1, "content": [p]}


class TestFromTemplateSection:
    def test_plain_text(self):
        result = from_template_section("Simple goal statement")
        assert result["type"] == "doc"
        assert result["content"][0]["type"] == "paragraph"
        assert result["content"][0]["content"][0]["text"] == "Simple goal statement"

    def test_indented_list(self):
        raw = """  - Build structured ticket template
  - BUG-specific fields
  - Three-tier ticket creation"""
        result = from_template_section(raw)
        assert result["type"] == "doc"
        assert result["content"][0]["type"] == "bulletList"
        items = result["content"][0]["content"]
        assert len(items) == 3
        assert items[0]["content"][0]["content"][0]["text"] == "Build structured ticket template"

    def test_mixed_text_and_list(self):
        raw = """Structured ticket creation via dc ticket open
  - Build structured ticket template
  - BUG-specific fields"""
        result = from_template_section(raw)
        assert result["type"] == "doc"
        assert len(result["content"]) == 2
        assert result["content"][0]["type"] == "paragraph"
        assert result["content"][1]["type"] == "bulletList"

    def test_multiline_text_no_list(self):
        raw = """repo: haKC-ai/vantabrain, haKC-ai/vantabrain
paths: [src/micromanage/cli.py]
stack: Python 3.12"""
        result = from_template_section(raw)
        assert result["type"] == "doc"
        for node in result["content"]:
            assert node["type"] == "paragraph"
