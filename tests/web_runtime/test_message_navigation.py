"""Cross-window resolution with inclusive cursors and exclusive item anchors."""

from dataclasses import replace

import pytest

from bot.adapters.base import ThreadItemEntry, ThreadItemsPage, ThreadTurnsPage
from bot.codex_protocol.client import CodexRpcError
from bot.web_runtime.contract import WebRuntimeError
from bot.web_runtime.message_navigation import MessageReader, NavigationRequest, confirmed_answer, read_message_navigation


def entry(turn, identity, kind="userMessage", **fields):
    return ThreadItemEntry(turn, {"type": kind, "id": identity, **fields})


def history(entries, summaries=(), *, string_only=False):
    def items(thread, *, cursor=None, turn_id=None, anchor_item_id=None, sort_direction, limit, **kwargs):
        if string_only and anchor_item_id:
            raise CodexRpcError("thread/items/list", {"code": -32600, "message": "expected a string"})
        rows = [e for e in entries if not turn_id or e.turn_id == turn_id]
        if sort_direction == "desc":
            rows.reverse()
        if anchor_item_id or cursor:
            pos = next(i for i, e in enumerate(rows) if e.item["id"] == (anchor_item_id or cursor))
            rows = rows[pos + int(bool(anchor_item_id)):]
        return ThreadItemsPage(rows[:limit], rows[limit].item["id"] if len(rows) > limit else None,
                               rows[0].item["id"] if rows else None)

    def turns(thread, *, cursor, limit, **kwargs):
        pos = int(cursor or 0)
        return ThreadTurnsPage(list(summaries[pos:pos + limit]), str(pos + limit) if len(summaries) > pos + limit else None)

    return MessageReader("thread", 1, lambda: 2, items, turns, "epoch:1")


def test_cross_window_and_steers():
    reader = history([entry("a", "p"), entry("a", "r", "agentMessage"),
                      entry("a", "s"), entry("a", "h", "hookPrompt"),
                      entry("a", "x", "agentMessage"),
                      *(entry("a", str(i), "commandExecution") for i in range(1100)),
                      entry("b", "q")])

    def resolve(action, turn, item, direction="desc"):
        request = NavigationRequest(action, turn, item, direction)
        cursor = None
        found = []
        while True:
            result = read_message_navigation(reader, request, cursor)
            found.extend(row["itemId"] for row in result["turns"])
            if not (cursor := result["next_cursor"]):
                return found
            with pytest.raises(WebRuntimeError):
                read_message_navigation(replace(reader, mark="epoch:2"), request, cursor)

    assert resolve("next_prompt", "a", "s") == ["q"]
    assert resolve("previous_prompt", "b", "q") == ["s"]
    assert resolve("related_prompt", "a", "r") == ["p"]
    assert resolve("related_prompt", "a", "x") == ["s"]
    assert resolve("first_prompt", "a", "x") == ["p"]
    assert resolve("nearby_prompts", "a", "s", "asc") == ["q"]
    assert resolve("nearby_prompts", "b", "q") == ["q", "s", "p"]
    assert resolve("previous_prompt", "a", "p") == []
    with pytest.raises(WebRuntimeError):
        resolve("next_prompt", "a", "h")


def test_string_only_source_partway_through_a_scoped_page_can_cross_turns():
    reader = history([entry("a", "p"), entry("b", "q"),
                      *(entry("b", str(i), "commandExecution") for i in range(255))], string_only=True)
    request = NavigationRequest("previous_prompt", "b", "q")
    cursor = None
    for _ in range(2):
        result = read_message_navigation(reader, request, cursor)
        cursor = result["next_cursor"]
        assert cursor and not result["turns"]
    result = read_message_navigation(reader, request, cursor)
    assert result["turns"][0]["itemId"] == "p"
    assert result["next_cursor"] is None


def test_only_last_confirmed_answer_across_3000_turns():
    final = {"id": "final", "type": "agentMessage", "phase": "final_answer", "text": "yes"}
    turn = {"id": "oldest", "status": "completed", "items": [final]}
    reader = history([entry("oldest", "s")], [*({"id": str(i)} for i in range(2999)), turn])
    request = NavigationRequest("final_answer", "oldest", "s")
    cursor = None
    for _ in range(15):
        result = read_message_navigation(reader, request, cursor)
        cursor = result["next_cursor"]
    assert cursor is None and result["turns"][0]["itemId"] == "final"
    for phase in ("partial_answer", None, "commentary"):
        assert not confirmed_answer({**turn, "items": [{**final, "phase": phase}]})
    assert not confirmed_answer({**turn, "status": "failed"})
    assert not confirmed_answer({**turn, "items": [final, {**final, "text": ""}]})
