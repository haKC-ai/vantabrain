from __future__ import annotations

import re


def text(content: str) -> dict:
    if not content:
        return {"type": "doc", "version": 1, "content": []}
    return {"type": "doc", "version": 1, "content": [paragraph(content)]}


def paragraph(content: str) -> dict:
    return {
        "type": "paragraph",
        "content": [{"type": "text", "text": content}],
    }


def bullet_list(items: list[str]) -> dict:
    if not items:
        return {"type": "doc", "version": 1, "content": []}
    list_items = []
    for item in items:
        list_items.append(
            {
                "type": "listItem",
                "content": [paragraph(item)],
            }
        )
    return {
        "type": "doc",
        "version": 1,
        "content": [{"type": "bulletList", "content": list_items}],
    }


def doc(nodes: list[dict]) -> dict:
    return {"type": "doc", "version": 1, "content": nodes}


def from_template_section(raw: str) -> dict:
    lines = raw.strip().splitlines()
    nodes: list[dict] = []
    list_items: list[str] = []

    def flush_list() -> None:
        if list_items:
            bl: dict = {"type": "bulletList", "content": []}
            for item in list_items:
                bl["content"].append({"type": "listItem", "content": [paragraph(item)]})
            nodes.append(bl)
            list_items.clear()

    for line in lines:
        stripped = line.strip()
        if re.match(r"^-\s+", stripped):
            list_items.append(re.sub(r"^-\s+", "", stripped))
        else:
            flush_list()
            if stripped:
                nodes.append(paragraph(stripped))

    flush_list()

    if not nodes:
        return {"type": "doc", "version": 1, "content": []}
    return doc(nodes)
