"""Bounded message reads for paginated histories. See focus-web-transcript-window."""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass
from typing import Any, Callable

from bot.adapters.base import ThreadItemEntry, ThreadItemsPage, ThreadTurnsPage
from bot.web_runtime.contract import WebRuntimeError
from bot.web_runtime.projection import bounded_summary_prompt_text
from bot.web_runtime.transcript_source import exact_item_anchor
from bot.web_runtime.transcript_window import project_transcript_item


@dataclass(frozen=True, slots=True)
class NavigationRequest:
    action: str
    turn_id: str
    item_id: str
    direction: str = "desc"


def invalid_cursor() -> WebRuntimeError:
    return WebRuntimeError("Invalid message continuation.", code="invalid_inspection_cursor", status=400)


def protocol_error() -> WebRuntimeError:
    return WebRuntimeError("Invalid history page.", code="thread_inspection_protocol_error", status=502)


@dataclass(frozen=True, slots=True)
class MessageReader:
    thread_id: str
    generation: int
    remaining: Callable[[], float]
    list_items: Callable[..., ThreadItemsPage]
    list_turns: Callable[..., ThreadTurnsPage]
    mark: str

    def position(self, request: object, cursor: str | None) -> tuple[str, str | None, int, int]:
        if cursor is None:
            return "", None, 0, 0
        try:
            token, stage, source, skip, offset = json.loads(cursor)
            if (token != self._token(request) or not isinstance(stage, str)
                    or (source is not None and (not isinstance(source, str) or not source or source.strip() != source))
                    or type(skip) is not int or not 0 <= skip <= 100
                    or type(offset) is not int or not 0 <= offset <= 2**31):
                raise invalid_cursor()
            return stage, source, skip, offset
        except (ValueError, TypeError, RecursionError) as exc:
            raise invalid_cursor() from exc

    def _token(self, request: object) -> str:
        # A query/observation mismatch guard, never a permission or proof of content.
        return hashlib.sha256(repr((self.thread_id, self.generation, self.mark, request)).encode()).hexdigest()[:24]

    def continuation(self, request: object, stage: str, source: str | None, skip: int = 0, offset: int = 0) -> str:
        value = json.dumps([self._token(request), stage, source, skip, offset], separators=(",", ":"))
        if len(value) > 4096:
            raise protocol_error()
        return value

    def items(self, cursor: str | None, direction: str, *, turn: str | None = None,
              limit: int = 100, **locator: Any) -> ThreadItemsPage:
        page = self.list_items(self.thread_id, cursor=cursor, turn_id=turn, sort_direction=direction,
                               limit=limit, timeout=self.remaining(), expected_connection_generation=self.generation,
                               **locator)
        self.remaining()
        if (not isinstance(page, ThreadItemsPage) or len(page.items) > limit
                or any(not entry.turn_id or not entry.item.get("id") or (turn and turn != entry.turn_id)
                       for entry in page.items)
                or (page.next_cursor is not None and (not page.items or page.next_cursor == cursor))):
            raise protocol_error()
        return page

    def turns(self, cursor: str | None, *, limit: int = 50, direction: str = "desc") -> ThreadTurnsPage:
        page = self.list_turns(self.thread_id, cursor=cursor, sort_direction=direction, items_view="summary",
                               limit=limit, timeout=self.remaining(), expected_connection_generation=self.generation)
        self.remaining()
        if (not isinstance(page, ThreadTurnsPage) or len(page.turns) > limit
                or (page.next_cursor is not None and (not page.turns or page.next_cursor == cursor))):
            raise protocol_error()
        return page

    def anchored(self, turn: str, item: str) -> ThreadItemsPage | None:
        anchor = exact_item_anchor(self.list_items, self.thread_id, turn, item,
                                   connection_generation=self.generation, timeout=self.remaining())
        if anchor is None:
            return None
        page = self.items(None, "asc", turn=turn, limit=1, **anchor)
        if not page.items or page.items[0].item["id"] != item:
            raise WebRuntimeError("Message unavailable.", code="transcript_item_missing", status=404)
        return page


def confirmed_answer(turn: dict[str, Any]) -> dict[str, Any] | None:
    if turn.get("status") != "completed":
        return None
    for item in reversed(turn["items"]):
        if item.get("type") == "agentMessage" and item.get("phase") == "final_answer":
            if not isinstance(item.get("text"), str) or not item.get("id"):
                raise protocol_error()
            return item if item["text"].strip() else None
    return None


def prompt_row(entry: ThreadItemEntry, *, compact: bool) -> dict[str, Any]:
    row = project_transcript_item(entry.turn_id, entry.item, full=not compact,
                                  started_at_ms=entry.started_at_ms, completed_at_ms=entry.completed_at_ms)[0]
    if compact:
        title, clipped = bounded_summary_prompt_text(row["text"])
        row["text"] = title + ("…" if clipped else "")
    return {key: row[key] for key in ("id", "rawTurnId", "itemId", "no", "role", "text",
                                      "clientUserMessageId", "codexRecordedAtMs") if key in row}


def read_message_navigation(reader: MessageReader, request: NavigationRequest, cursor: str | None) -> dict[str, Any]:
    action, turn, item = request.action, request.turn_id, request.item_id
    nearby = action == "nearby_prompts"
    direction = request.direction if nearby else ("asc" if action in ("next_prompt", "first_prompt") else "desc")
    stage, source, skip, offset = reader.position(request, cursor)
    if skip or offset or stage not in ("", "locate", "scan", "turns"):
        raise invalid_cursor()
    scanned = 0
    rows: list[dict[str, Any]] = []

    def result(next_cursor: str | None = None) -> dict[str, Any]:
        return {"action": action, "turn_id": turn, "item_id": item, "cursor": cursor,
                "turns": rows, "next_cursor": next_cursor, "scanned": scanned}

    # The scoped anchor is exclusive. Re-open the inclusive string cursor in
    # either direction across the thread, verifying the source before proceeding.
    if stage in ("", "locate"):
        scoped = reader.anchored(turn, item) if not stage else None
        if scoped is None:
            scoped = reader.items(source, direction, turn=turn)
        scanned += len(scoped.items)
        origin = next((e for e in scoped.items if e.item["id"] == item), None)
        if not origin:
            if scoped.next_cursor:
                return result(reader.continuation(request, "locate", scoped.next_cursor))
            raise WebRuntimeError("Message unavailable.", code="transcript_item_missing", status=404)
        if ((action in ("next_prompt", "previous_prompt", "final_answer") and origin.item["type"] != "userMessage")
                or (action in ("related_prompt", "first_prompt") and origin.item["type"] != "agentMessage")):
            raise WebRuntimeError("Invalid source message.", code="invalid_message_navigation", status=400)
        source = None
        if action not in ("final_answer", "first_prompt"):
            source = scoped.backwards_cursor
            if not source:
                raise protocol_error()

    if action == "final_answer":
        if stage == "scan":
            raise invalid_cursor()
        for _ in range(4):
            page = reader.turns(source)
            scanned += len(page.turns)
            for summary in page.turns:
                if summary["id"] != turn:
                    continue
                answer = confirmed_answer(summary)
                if answer:
                    target = answer["id"]
                    rows.append({"id": f"{turn}:item:{target}:0", "role": "assistant", "no": 0,
                                 "text": "", "rawTurnId": turn, "itemId": target})
                return result()
            source = page.next_cursor
            if not source:
                return result()
        return result(reader.continuation(request, "turns", source))

    if stage == "turns":
        raise invalid_cursor()
    same_turn = action in ("related_prompt", "first_prompt")
    for index in range(4):
        page = reader.items(source, direction, turn=turn if same_turn else None)
        scanned += len(page.items)
        entries = page.items
        if not index and stage != "scan" and action != "first_prompt":
            start = next((i for i, e in enumerate(entries) if e.turn_id == turn and e.item["id"] == item), None)
            if start is None:
                raise protocol_error()
            entries = entries[start if nearby and direction == "desc" else start + 1:]
        for entry in entries:
            if entry.item["type"] == "userMessage":
                rows.append(prompt_row(entry, compact=True))
                if not nearby:
                    return result()
        source = page.next_cursor
        if not source:
            return result()
        if rows:
            break
    return result(reader.continuation(request, "scan", source))
