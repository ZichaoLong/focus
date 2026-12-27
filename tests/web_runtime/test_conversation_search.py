"""Role, time, identity and continuation rules for paginated message search."""

import pytest
from multidict import MultiDict

from bot.adapters.base import ThreadSearchOccurrence, ThreadSearchOccurrencesPage
from bot.web_runtime.contract import WebRuntimeError
from bot.web_runtime.conversation_search import SearchFilters, search_messages
from bot.web_runtime.gateway_request_decoder import decode_filtered_search
from tests.web_runtime.test_message_navigation import entry, history


def query(reader, filters, term="", cursor=None, matches=(), enrich=lambda data: None):
    return search_messages(reader, term, filters, cursor,
                           search=lambda *a, **k: ThreadSearchOccurrencesPage(list(matches)), enrich=enrich)


def test_timing_precedence_half_open_unknown_and_no_tool_leakage():
    user = entry("t", "q", content=[{"type": "text", "text": "hello"}])
    user.started_at_ms = 25
    reply = entry("t", "r", "agentMessage", text="reply", phase="partial_answer")
    reply.started_at_ms, reply.completed_at_ms = 9, 15
    reader = history([user, entry("t", "h", "hookPrompt"), reply,
                      entry("t", "a", "agentMessage", phase="commentary", text="comment"),
                      entry("t", "b", "agentMessage", text="unknown"),
                      entry("t", "s", "subAgentActivity"), entry("t", "tool", "commandExecution"),
                      entry("t", "think", "reasoning")])

    def timing(data):
        data["turns"][0]["promptTiming"] = {"submittedAtMs": 10}
    result = query(reader, SearchFilters("all", 10, 16), enrich=timing)
    assert [(m["kind"], m["time_ms"]) for m in result["occurrences"]] == [("prompt", 10), ("reply", 15)]
    assert not query(reader, SearchFilters("all", 10, 15))["occurrences"]
    assert [m["kind"] for m in query(reader, SearchFilters("replies", 16, 20, True, True))["occurrences"]] == [
        "process", "reply"]
    assert [m["time_ms"] for m in query(reader, SearchFilters("prompts", 10))["occurrences"]] == [25]


def test_empty_batch_repeated_matches_and_utf16():
    reader = history([*(entry("t", str(i), "commandExecution") for i in range(1100)),
                      entry("t", "r", "agentMessage", phase="commentary", text="😀" + "Hi " * 43)])
    filters = SearchFilters("replies", include_process=True)
    found = []
    cursor = None
    while True:
        result = query(reader, filters, "hi", cursor)
        if not cursor:
            assert not result["occurrences"] and result["next_cursor"]
        assert len(result["occurrences"]) <= 20
        found.extend(result["occurrences"])
        cursor = result["next_cursor"]
        if not cursor:
            break
    assert len(found) == 43
    assert found[0]["snippet_match_range"] == {"start": 2, "end": 4}


def test_keyword_excerpt_excludes_attachment_metadata_even_if_it_also_matches():
    raw = ('[[focus.attachments.v1]]\n[{"name":"secret.txt"}]\n[[/focus.attachments.v1]]'
           '\n[[focus.user_request]]\n😀 secret')
    reader = history([entry("t", "q", content=[{"type": "text", "text": raw}])])
    offsets = (raw.index("secret"), raw.rindex("secret") + 1)
    matches = [ThreadSearchOccurrence("t", "q", raw, (at, at + 6), "0") for at in offsets]
    found = query(reader, SearchFilters("prompts"), "secret", matches=matches)["occurrences"]
    assert len(found) == 1
    assert found[0]["snippet"] == "😀 secret"
    assert found[0]["snippet_match_range"] == {"start": 3, "end": 9}


def test_string_only_keyword_continuation_can_resume_mid_candidate_page():
    reader = history([entry("t", "q", content=[{"type": "text", "text": "needle"}]),
                      *(entry("t", str(i), "commandExecution") for i in range(255)),
                      entry("t", "r", "agentMessage", text="needle")], string_only=True)
    matches = [ThreadSearchOccurrence("t", i, "needle", (0, 6), "0") for i in ("r", "q")]
    cursor = None
    found = []
    for _ in range(3):
        data = query(reader, SearchFilters("all"), "needle", cursor, matches)
        found.extend(hit["item_id"] for hit in data["occurrences"])
        cursor = data["next_cursor"]
        if not cursor:
            break
    assert found == ["r", "q"] and cursor is None


def test_keyword_candidate_must_match_role_and_confirmed_final():
    prompt = entry("t", "q", content=[{"type": "text", "text": "test"}])
    answer = entry("t", "r", "agentMessage", text="test", phase="final_answer")
    partial = entry("t", "p", "agentMessage", text="test", phase="partial_answer")
    answer.completed_at_ms = 100
    turn = {"id": "t", "status": "completed", "items": [prompt.item, answer.item]}
    reader = history([prompt, partial, answer], [turn])
    candidates = [ThreadSearchOccurrence("t", i, "test", (0, 4), "0") for i in ("q", "r", "p")]
    for scope, expected in (("all", ["q", "r", "p"]), ("prompts", ["q"]), ("replies", ["r", "p"]), ("final", ["r"])):
        result = query(reader, SearchFilters(scope), "test", matches=candidates)
        assert [m["item_id"] for m in result["occurrences"]] == expected
    assert query(reader, SearchFilters("final", 100))["occurrences"][0]["kind"] == "final"
    turn["status"] = "interrupted"
    assert not query(reader, SearchFilters("final"), "test", matches=candidates)["occurrences"]


@pytest.mark.parametrize("extra", [
    {}, {"after_ms": "-1"}, {"after_ms": "3", "before_ms": "3"}, {"before_ms": "3", "include_process": "true"},
    {"query": "q", "cursor": " "}, {"before_ms": "3", "x": "on"}, {"before_ms": "3", "scope": "tools"},
])
def test_closed_search_fields(extra):
    with pytest.raises(WebRuntimeError):
        decode_filtered_search(MultiDict({"scope": "prompts", "query": "", **extra}))
    assert decode_filtered_search(MultiDict({"scope": "all", "query": "", "after_ms": "2"}))[2] == SearchFilters("all", 2)
