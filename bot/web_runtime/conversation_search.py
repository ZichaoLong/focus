"""Ephemeral role and time filtering of selected paginated conversation messages."""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from typing import Any, Callable

from bot.adapters.base import ThreadItemEntry, ThreadSearchOccurrencesPage
from bot.web_runtime.projection import project_user_prompt_text
from bot.web_runtime.message_navigation import (
    MessageReader, confirmed_answer, invalid_cursor, prompt_row, protocol_error,
)


@dataclass(frozen=True, slots=True)
class SearchFilters:
    scope: str
    after_ms: int | None = None
    before_ms: int | None = None
    include_process: bool = False
    include_unknown: bool = False

    def accepts(self, at: int | None) -> bool:
        if at is None:
            return self.include_unknown or (self.after_ms is None and self.before_ms is None)
        return (self.after_ms is None or self.after_ms <= at) and (self.before_ms is None or at < self.before_ms)


def _utf16(text: str) -> int:
    return len(text.encode("utf-16-le")) // 2


def _snippet(text: str, start: int, end: int) -> tuple[str, int, int]:
    prefix = text[max(0, start - 65):start]
    return prefix + text[start:end + 90], _utf16(prefix), _utf16(prefix) + _utf16(text[start:end])


def _prompt_excerpt(entry: ThreadItemEntry, text: str, snippet: str,
                    start: int, end: int) -> tuple[str, int, int] | None:
    """A native hit may be in, or directly after, a hidden attachment manifest."""
    parts = [part["text"] for part in entry.item.get("content", [])
             if part.get("type") == "text" and isinstance(part.get("text"), str)]
    encoded = snippet.encode("utf-16-le")
    needle = encoded[start * 2:end * 2].decode("utf-16-le")
    if not needle or needle not in text:
        return None
    if all(project_user_prompt_text(part) == part for part in parts):
        return snippet, start, end

    # Only use the upstream excerpt to identify the range. Rebuild the entire
    # visible excerpt from the projected part, even for an adjacent hit.
    before = encoded[:start * 2].decode("utf-16-le").removeprefix("... ")
    after = encoded[end * 2:].decode("utf-16-le").removesuffix(" ...")
    for part in parts:
        pos = part.find(before + needle + after)
        if pos < 0:
            continue
        visible = project_user_prompt_text(part)
        at = pos + len(before) - (len(part) - len(visible))
        if at >= 0:
            return _snippet(visible, at, at + len(needle))
    return None


def _kind(entry: ThreadItemEntry, filters: SearchFilters) -> str | None:
    item = entry.item
    if item["type"] == "userMessage":
        return "prompt" if filters.scope in ("all", "prompts") else None
    if item["type"] != "agentMessage" or filters.scope == "prompts" or not str(item.get("text") or "").strip():
        return None
    if item.get("phase") == "commentary":
        return "process" if filters.include_process else None
    if item.get("phase") not in ("partial_answer", "final_answer", None):
        return None
    return "reply"


def _time(entry: ThreadItemEntry) -> int | None:
    return entry.completed_at_ms if entry.completed_at_ms is not None else entry.started_at_ms


def _occurrence(entry: ThreadItemEntry, kind: str, at: int | None, snippet: str,
                start: int, end: int, turn_cursor: str | None = None) -> dict[str, Any]:
    if len(snippet) > 1024 or not 0 <= start <= end <= _utf16(snippet):
        raise protocol_error()
    return {"turn_id": entry.turn_id, "item_id": entry.item["id"], "kind": kind, "time_ms": at,
            "snippet": snippet, "snippet_match_range": {"start": start, "end": end}, "turn_cursor": turn_cursor}


def search_messages(
    reader: MessageReader, query: str, filters: SearchFilters, cursor: str | None, *,
    search: Callable[..., ThreadSearchOccurrencesPage], enrich: Callable[..., Any],
) -> dict[str, Any]:
    request = (query, filters)
    stage, source, skip, offset = reader.position(request, cursor)
    occurrences: list[dict[str, Any]] = []
    scanned = 0

    def result(next_cursor: str | None = None) -> dict[str, Any]:
        return {"query": query, "cursor": cursor, "occurrences": occurrences,
                "next_cursor": next_cursor, "scanned": scanned}

    def prompts(entries: list[ThreadItemEntry]) -> dict[tuple[str, str], dict[str, Any]]:
        rows = [prompt_row(entry, compact=False) for entry in entries if _kind(entry, filters) == "prompt"]
        if rows:
            enrich({"thread_id": reader.thread_id, "turns": rows})
        return {(row["rawTurnId"], row["itemId"]): row for row in rows}

    def describe(entry: ThreadItemEntry, users: dict) -> tuple[str, int | None, str] | None:
        kind = _kind(entry, filters)
        if not kind:
            return None
        if kind == "prompt":
            row = users[entry.turn_id, entry.item["id"]]
            at = row.get("promptTiming", {}).get("submittedAtMs", row.get("codexRecordedAtMs"))
            text = row["text"]
        else:
            at, text = _time(entry), entry.item["text"]
        return (kind, at, text) if filters.accepts(at) else None

    # Process messages and time-only requests cannot be enumerated by native
    # keyword search. Preserve the source page and intra-message position when
    # the occurrence limit interrupts a page, including repeated text.
    if filters.scope != "final" and (not query or filters.include_process):
        if stage not in ("", "items"):
            raise invalid_cursor()
        pattern = re.compile(re.escape(query), re.IGNORECASE) if query else None
        for _ in range(3):
            page = reader.items(source, "asc")
            users = prompts(page.items[skip:])
            for index in range(skip, len(page.items)):
                entry = page.items[index]
                scanned += 1
                info = describe(entry, users)
                if info:
                    kind, at, text = info
                    if not pattern:
                        occurrences.append(_occurrence(entry, kind, at, text[:180], 0, 0))
                    else:
                        for match in pattern.finditer(text, offset):
                            occurrences.append(_occurrence(entry, kind, at, *_snippet(text, *match.span())))
                            if len(occurrences) == 20:
                                return result(reader.continuation(request, "items", source, index, match.end()))
                offset = 0
                if len(occurrences) == 20:
                    if index + 1 < len(page.items):
                        return result(reader.continuation(request, "items", source, index + 1))
                    break
            source, skip = page.next_cursor, 0
            if not source:
                return result()
            if occurrences:
                break
        return result(reader.continuation(request, "items", source))

    # Native search returns an inclusive turn cursor, but no role or item
    # times. Validate each distinct candidate once. For final-only time ranges
    # the summary directory supplies candidates instead of keyword search.
    if stage not in ("", "candidates", "scoped") or offset:
        raise invalid_cursor()
    inner = None
    if stage == "scoped":
        try:
            source, inner = json.loads(source or "")
            if (source is not None and not isinstance(source, str)) or not isinstance(inner, str) or not inner:
                raise invalid_cursor()
        except (ValueError, TypeError, RecursionError) as exc:
            raise invalid_cursor() from exc
    limit = 8
    if query:
        matches = search(reader.thread_id, search_term=query, cursor=source, limit=limit,
                         timeout=reader.remaining(), expected_connection_generation=reader.generation)
        if not isinstance(matches, ThreadSearchOccurrencesPage) or len(matches.occurrences) > limit:
            raise protocol_error()
        candidates = [(m.turn_id, m.item_id, m) for m in matches.occurrences]
        following = matches.next_cursor
    else:
        turns = reader.turns(source, limit=limit, direction="asc")
        candidates = [(turn["id"], item["id"], None) for turn in turns.turns if (item := confirmed_answer(turn))]
        scanned += len(turns.turns) - len(candidates)
        following = turns.next_cursor
    if following is not None and (not following or following == source):
        raise protocol_error()
    verified: dict[tuple[str, str], ThreadItemEntry] = {}
    finals: dict[str, str | None] = {}
    for index in range(skip, len(candidates)):
        turn, item, match = candidates[index]
        key = (turn, item)
        if key in verified:
            continue
        scoped = None if inner else reader.anchored(turn, item)
        if scoped is None:
            scoped = reader.items(inner, "desc", turn=turn)
            inner = None
        entry = next((e for e in scoped.items if e.item["id"] == item), None)
        if not entry:
            if not scoped.next_cursor:
                raise protocol_error()
            nested = json.dumps([source, scoped.next_cursor], separators=(",", ":"))
            # Reuse the same bounded candidate page on older string-only servers.
            if index == skip:
                return result(reader.continuation(request, "scoped", nested, index))
            following = reader.continuation(request, "scoped", nested, index)
            candidates = candidates[:index]
            break
        verified[key] = entry
        if match and filters.scope == "final" and turn not in finals:
            summaries = reader.turns(match.turn_cursor, direction="asc", limit=1)
            if not summaries.turns or summaries.turns[0]["id"] != turn:
                raise protocol_error()
            final = confirmed_answer(summaries.turns[0])
            finals[turn] = final and final["id"]
    else:
        following = reader.continuation(request, "candidates", following) if following else None

    users = prompts(list(verified.values()))
    for turn, item, match in candidates[skip:]:
        scanned += 1
        entry = verified[turn, item]
        info = describe(entry, users)
        if not info:
            continue
        kind, at, text = info
        if filters.scope == "final":
            if entry.item.get("phase") != "final_answer" or (match and finals.get(turn) != item):
                continue
            kind = "final"
        if match:
            start, end = match.snippet_match_range
            if start == end or not match.turn_cursor or len(match.turn_cursor) > 4096:
                raise protocol_error()
            excerpt = (match.snippet, start, end)
            if kind == "prompt":
                excerpt = _prompt_excerpt(entry, text, *excerpt)
                if not excerpt:
                    continue
            occurrences.append(_occurrence(entry, kind, at, *excerpt, match.turn_cursor))
        else:
            occurrences.append(_occurrence(entry, kind, at, text[:180], 0, 0))
    reader.remaining()
    return result(following)
