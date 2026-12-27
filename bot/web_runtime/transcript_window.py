"""Request-local item windows for the paginated browser transcript.

See docs/contracts/focus-web-transcript-window.zh-CN.md. Selection and read
admission belong to WebThreadInspectionService; this module only reads and
projects its frozen inputs.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, replace
from typing import Any, Callable

from bot.adapters.base import ThreadItemEntry, ThreadItemsPage
from bot.web_runtime.contract import WebRuntimeError
from bot.web_runtime.document_registry import WebDocumentOperationReceipt
from bot.web_runtime.mobile_records import reading_rows
from bot.web_runtime.mutation_recovery import is_web_mutation_id
from bot.web_runtime.projection import bounded_summary_prompt_text, project_turns
from bot.web_runtime.reply_metadata import project_reply_metadata
from bot.web_runtime.transcript_source import decode_transcript_source, encode_transcript_source, exact_item_anchor
from bot.web_runtime.thread_read_model import WebThreadReadObservationReceipt
from bot.web_runtime.transcript_budget import (
    PREVIEW_METADATA_KEY,
    TRANSCRIPT_PAGE_BYTES,
    TRANSCRIPT_PAGE_ITEMS,
    TAIL_CONTEXT_BYTES,
    TAIL_CONTEXT_SOURCE_READS,
    PROSE_ITEM_TYPES,
    TranscriptPreview,
    bounded_transcript_item,
)


@dataclass(frozen=True, slots=True)
class WebThreadTranscriptPreparation:
    client_id: str
    thread_id: str
    turn_id: str | None
    cursor: str | None
    direction: str
    item_id: str | None
    full: bool
    document: WebDocumentOperationReceipt
    observation: WebThreadReadObservationReceipt
    connection_generation: int
    deadline: float
    runtime_epoch: str
    revision: int
    view: str = "transcript"
    source_cursor: str | None = None
    page_limit: int = TRANSCRIPT_PAGE_ITEMS
    live_item: dict[str, Any] | None = None
    include_reading_mark: bool = False
    folded_tools_version: int = 0
    fill_reads: int = TAIL_CONTEXT_SOURCE_READS

    @property
    def reading_mark(self) -> str:
        return f"{self.connection_generation}:{self.observation.revision}"


def _tool_summary(
    projected: list[dict[str, Any]], item: dict[str, Any], metadata: TranscriptPreview,
) -> dict[str, Any] | None:
    """Keep one invocation row; every output is read only on request."""

    tool = next((tool for turn in projected for tool in turn.get("tools", [])), None)
    if tool is None:
        return None

    def summary(value: str, limit: int = 512) -> str:
        return value if len(value) <= limit else value[:limit - 1] + "…"

    header = {key: tool[key] for key in ("id", "name", "arg", "status")}
    header["name"] = summary(header["name"])
    if len(header["arg"]) > 512:
        try:
            arguments = json.loads(header["arg"])
        except (TypeError, ValueError):
            arguments = None
        if isinstance(arguments, dict):
            # Keep ordinary scalar arguments readable by the existing card
            # summary helpers. A large nested payload must not hide a short
            # command/path/query or turn the header into broken JSON.
            compact: dict[str, Any] = {}
            for key, value in arguments.items():
                if isinstance(value, (dict, list)):
                    continue
                candidate = {**compact, key: summary(value, 160) if isinstance(value, str) else value}
                if len(json.dumps(candidate, ensure_ascii=False)) <= 480:
                    compact = candidate
            if compact:
                header["arg"] = json.dumps({**compact, "…": "…"}, ensure_ascii=False)
    header["arg"] = summary(header["arg"])
    header["output"] = []
    if item.get("type") == "fileChange" and metadata.file_change_count != 1:
        # A clipped multi-file record is one whole-item read, never a link
        # which silently shows only the first change retained in the preview.
        header.update(id=str(item["id"]), name="File change", arg=json.dumps({
            "file_count": metadata.file_change_count,
        }))
    elif tool.get("inspectionLocator"):
        header["inspectionLocator"] = tool["inspectionLocator"]
        if tool.get("outputDeferred"):
            header["outputDeferred"] = True
    return header


def project_transcript_item(
    turn_id: str,
    item: dict[str, Any],
    *,
    status: str = "",
    started_at_ms: int | None = None,
    completed_at_ms: int | None = None,
    full: bool = False,
    attachment_url_for_path: Callable[[str], str] | None = None,
    attachment_url_for_id: Callable[[str], str] | None = None,
) -> list[dict[str, Any]]:
    """Project stable item identities independently of preceding turn items."""

    item_id = str(item.get("id", "") or "").strip()
    if not item_id:
        return []
    source = item if full else bounded_transcript_item(item)
    metadata = source.get(PREVIEW_METADATA_KEY)
    projected = project_turns(
        [{"id": turn_id, "status": status, "items": [source]}],
        defer_tool_output=not full,
        retain_empty_reasoning=True,
        attachment_url_for_path=attachment_url_for_path,
        attachment_url_for_id=attachment_url_for_id,
    )
    # A raw-turn projector reserves an empty response after a live user item.
    # An item window only includes rows belonging to the item itself.
    projected = [turn for turn in projected if not (
        turn.get("role") == "assistant" and not turn.get("blocks")
        and not turn.get("text") and not turn.get("tools")
    )]
    for index, turn in enumerate(projected):
        turn["id"] = f"{turn_id}:item:{item_id}:{index}"
        turn["rawTurnId"] = turn_id
        turn["itemId"] = item_id
        if item.get("type") == "hookPrompt":
            turn["injectedPrompt"] = True
        if item.get('type') == 'userMessage':
            timing = project_reply_metadata(item, started_at_ms=started_at_ms, completed_at_ms=completed_at_ms)
            recorded = timing.get('startedAtMs', timing.get('completedAtMs'))
            if recorded is not None:
                turn['codexRecordedAtMs'] = recorded
            client_id = item.get('clientId')
            if (isinstance(client_id, str) and client_id.startswith('focus-web:')
                    and is_web_mutation_id(client_id[len('focus-web:'):])):
                turn['clientUserMessageId'] = client_id
    header = None
    if not full and item.get("type") not in PROSE_ITEM_TYPES:
        header = _tool_summary(projected, source,
            metadata if isinstance(metadata, TranscriptPreview) else TranscriptPreview(False))
    if header is not None:
        first = projected[0] if projected else {}
        projected = [{
            "id": f"{turn_id}:item:{item_id}:0", "rawTurnId": turn_id,
            "itemId": item_id, "role": first.get("role", "assistant"),
            "no": 0, "text": "",
            "contentDeferred": True,
            "tools": [header], "blocks": [{"kind": "tool", "tool": header}],
        }]
    if item.get("type") == "agentMessage":
        reply = project_reply_metadata(item, started_at_ms=started_at_ms, completed_at_ms=completed_at_ms, turn_status=status)
        for turn in projected:
            turn["reply"] = reply
            for block in turn.get("blocks", []):
                if block.get("kind") == "text":
                    block["reply"] = reply
    return projected


def _folded_members(entries: list[ThreadItemEntry], rows: list[dict[str, Any]], version: int) -> list[list[str | None]]:
    """One ordered receipt per source item. Null identifies an empty reasoning block."""
    if not entries or len(entries) != len(rows):
        return []
    members = []
    for entry, row in zip(entries, rows, strict=True):
        item_id = entry.item.get("id")
        if entry.turn_id != entries[0].turn_id or row["itemId"] != item_id:
            return []
        if row.get("contentDeferred") and len(row["tools"]) == 1:
            members.append([item_id, row["tools"][0]["status"]])
        elif (version == 2 and entry.item.get("type") == "reasoning"
              and row["blocks"] == [{"kind": "thinking", "itemId": item_id, "thinking": ""}]):
            members.append([item_id, None])
        else:
            return []
    return members


def read_transcript_window(
    prepared: WebThreadTranscriptPreparation,
    *,
    list_thread_items: Callable[..., ThreadItemsPage],
    remaining: Callable[[], float],
    attachment_url_for_path: Callable[[str], str] | None = None,
    attachment_url_for_id: Callable[[str], str] | None = None,
) -> dict[str, Any]:
    options = dict(remaining=remaining, attachment_url_for_path=attachment_url_for_path,
                   attachment_url_for_id=attachment_url_for_id)
    if not prepared.folded_tools_version:
        return _read_transcript_page(prepared, list_thread_items=list_thread_items, **options)

    # Every compact member has a verified source position. Return the first
    # page with readable content in full, along with the newer compact pages.
    class ReadLimit(Exception):
        pass

    calls = 0
    def bounded_list(*args, **kwargs):
        nonlocal calls
        if calls >= prepared.fill_reads:
            raise ReadLimit
        calls += 1
        return list_thread_items(*args, **kwargs)

    cursor = prepared.cursor
    seen_cursors: set[str] = set()
    members_seen: set[str] = set()
    ranges: list[dict] = []
    cost = 0
    accepted = None
    while cursor and calls < prepared.fill_reads:
        if cursor in seen_cursors:
            raise WebRuntimeError("Transcript cursor did not advance.", code="transcript_protocol_error", status=502)
        seen_cursors.add(cursor)
        try:
            page = _read_transcript_page(replace(prepared, cursor=cursor), list_thread_items=bounded_list, **options)
        except ReadLimit:
            break
        size = len(json.dumps(page, ensure_ascii=False).encode("utf-8"))
        if accepted and cost + size > TAIL_CONTEXT_BYTES:
            break
        current = page.pop("tool_pages", [])
        ids = ([f"{part['turn_id']}:item:{item}:0" for part in current for item, _ in part["items"]]
               if current else [row["id"] for row in page["turns"]])
        if len(set(ids)) != len(ids) or members_seen.intersection(ids) or page["older_cursor"] in seen_cursors:
            raise WebRuntimeError("Overlapping transcript continuation.", code="transcript_protocol_error", status=502)
        members_seen.update(ids)
        if accepted:
            page["newer_cursor"] = accepted["newer_cursor"]
        accepted = page
        if not current:
            break
        ranges.extend(current)
        cost += size
        cursor = page["older_cursor"]
    if accepted is None:
        raise WebRuntimeError("Load this history page manually.", code="transcript_fill_limit", status=409)
    if ranges:
        accepted["tool_pages"] = list(reversed(ranges))
    accepted["fill_reads"] = calls
    return accepted


def _read_transcript_page(
    prepared: WebThreadTranscriptPreparation,
    *,
    list_thread_items: Callable[..., ThreadItemsPage],
    remaining: Callable[[], float],
    attachment_url_for_path: Callable[[str], str] | None = None,
    attachment_url_for_id: Callable[[str], str] | None = None,
) -> dict[str, Any]:
    if prepared.live_item is not None:
        return {
            "runtime_epoch": prepared.runtime_epoch, "revision": prepared.revision,
            "thread_id": prepared.thread_id, "turn_id": prepared.turn_id,
            "view": prepared.view, "target_pending": False, "turns": [],
            "older_cursor": None, "newer_cursor": None,
            "full_text": json.dumps(prepared.live_item, ensure_ascii=False, indent=2),
        }
    kwargs: dict[str, Any] = {
        "turn_id": prepared.turn_id,
        "expected_connection_generation": prepared.connection_generation,
    }
    cursor, direction = prepared.cursor, prepared.direction
    limit = 100 if prepared.view == "prompts" else prepared.page_limit
    exact_page = False
    if prepared.source_cursor:
        source = decode_transcript_source(prepared.source_cursor)
        cursor, direction, limit = source["cursor"], source["sort_direction"], source["limit"]
        kwargs["turn_id"] = source["turn_id"]
        exact_page = True
    elif prepared.item_id and not cursor:
        anchor = exact_item_anchor(list_thread_items, prepared.thread_id, prepared.turn_id or "",
            prepared.item_id, connection_generation=prepared.connection_generation, timeout=remaining())
        if anchor is not None:
            kwargs.update(anchor)
            exact_page = True
            limit = 1 if prepared.full else prepared.page_limit
        direction = "asc"
    elif prepared.item_id:
        direction = "asc"
    # A navigation locator identifies one message, not a turn-sized browsing
    # boundary. Old string-only servers scan only the known turn in cancellable
    # batches. Once located, reuse the scoped page's inclusive opaque cursor
    # across the thread. Never fabricate a cursor.
    navigation_target = not prepared.full and bool(prepared.turn_id)
    if navigation_target and exact_page:
        limit = 1
    for _ in range(4 if prepared.view == "prompts" else 1):
        page = list_thread_items(
            prepared.thread_id, **kwargs, cursor=cursor, sort_direction=direction,
            limit=limit, timeout=remaining(),
        )
        if not isinstance(page, ThreadItemsPage) or len(page.items) > limit:
            raise WebRuntimeError("Invalid transcript page.", code="transcript_protocol_error", status=502)
        if prepared.view != "prompts" or not page.next_cursor or any(
            entry.item.get("type") == "userMessage" for entry in page.items
        ):
            break
        if page.next_cursor == cursor:
            raise WebRuntimeError("Transcript cursor did not advance.", code="transcript_protocol_error", status=502)
        cursor = page.next_cursor
    remaining()
    if not isinstance(page, ThreadItemsPage) or len(page.items) > limit:
        raise WebRuntimeError("Invalid transcript page.", code="transcript_protocol_error", status=502)
    if kwargs["turn_id"] and any(entry.turn_id != kwargs["turn_id"] for entry in page.items):
        raise WebRuntimeError("Mismatched transcript turn.", code="transcript_protocol_error", status=502)
    scoped_target_found = not prepared.item_id or any(
        entry.item.get("id") == prepared.item_id for entry in page.items
    )
    if navigation_target and kwargs["turn_id"] and page.items and scoped_target_found:
        if not page.backwards_cursor:
            raise WebRuntimeError("Missing transcript anchor cursor.", code="transcript_protocol_error", status=502)
        cursor = page.backwards_cursor
        kwargs = {"turn_id": None, "expected_connection_generation": prepared.connection_generation}
        direction, limit = "asc", prepared.page_limit
        page = list_thread_items(prepared.thread_id, **kwargs, cursor=cursor,
            sort_direction=direction, limit=limit, timeout=remaining())
        if not isinstance(page, ThreadItemsPage) or len(page.items) > limit:
            raise WebRuntimeError("Invalid transcript page.", code="transcript_protocol_error", status=502)
        remaining()
    entries = list(reversed(page.items)) if direction == "desc" else page.items
    target = next((entry for entry in entries if entry.turn_id == prepared.turn_id
                   and entry.item.get("id") == prepared.item_id), None) if prepared.item_id else None
    pending = bool(prepared.item_id and target is None and not exact_page and page.next_cursor)
    if prepared.item_id and target is None and not pending:
        raise WebRuntimeError("This message is no longer available.", code="transcript_item_missing", status=404)
    if prepared.item_id:
        # Retain the entire scan page around a located item. Its cursors bound
        # that page; trimming the prefix would skip context when paging back.
        entries = [] if target is None else ([target] if prepared.full else entries)
    source_cursor = encode_transcript_source(page.backwards_cursor, kwargs["turn_id"], direction, limit)
    turns: list[dict[str, Any]] = []
    for entry in entries:
        if prepared.view == "prompts" and entry.item.get("type") != "userMessage":
            continue
        rows = project_transcript_item(
            entry.turn_id, entry.item, full=prepared.full,
            started_at_ms=entry.started_at_ms, completed_at_ms=entry.completed_at_ms,
            attachment_url_for_path=attachment_url_for_path if prepared.view == "transcript" else None,
            attachment_url_for_id=attachment_url_for_id if prepared.view == "transcript" else None,
        )
        for row in rows:
            if source_cursor:
                row["sourceCursor"] = source_cursor
            if prepared.view == "prompts":
                title, clipped = bounded_summary_prompt_text(row.get("text", ""))
                row = {key: row[key] for key in ("id", "role", "no", "rawTurnId", "itemId",
                       "codexRecordedAtMs", "clientUserMessageId") if key in row}
                row["text"] = title + ("…" if clipped else "")
            turns.append(row)
    payload = {
        "runtime_epoch": prepared.runtime_epoch, "revision": prepared.revision,
        "thread_id": prepared.thread_id, "turn_id": prepared.turn_id,
        "view": prepared.view, "target_pending": pending, "turns": turns,
        "older_cursor": page.next_cursor if direction == "desc" else page.backwards_cursor,
        "newer_cursor": page.backwards_cursor if direction == "desc" else page.next_cursor,
        "full_text": None,
    }
    if prepared.folded_tools_version and (members := _folded_members(entries, turns, prepared.folded_tools_version)):
        payload.update(turns=[], tool_pages=[{"turn_id": entries[0].turn_id, "cursor": cursor, "items": members}])
    if prepared.view == "mobile_records":
        first = entries[0] if entries else None
        payload = {
            "version": 1, "thread": prepared.thread_id, "epoch": prepared.runtime_epoch,
            "mark": prepared.reading_mark,
            "oldest": [first.turn_id, first.item["id"]] if first and first.item.get("id") else None,
            "older": payload["older_cursor"], "rows": reading_rows(turns),
        }
    if prepared.full and target is not None:
        item = target.item
        item_type = item.get("type")
        if item_type == "agentMessage":
            text = item.get("text", "")
        elif item_type == "userMessage":
            text = "\n".join(turn.get("text", "") for turn in turns)
        elif item_type == "reasoning":
            text = "\n\n".join(
                str(block.get("thinking", ""))
                for turn in turns for block in turn.get("blocks", [])
                if block.get("kind") == "thinking"
            )
        else:
            text = json.dumps(item, ensure_ascii=False, indent=2)
        payload["full_text"] = str(text)
        payload["turns"] = []
    elif (prepared.view in {"transcript", "mobile_records"} and len(entries) > 1
          and len(json.dumps(payload, ensure_ascii=False).encode("utf-8")) > TRANSCRIPT_PAGE_BYTES):
        # Re-read fewer complete source items from the same authoritative
        # anchor. Never truncate a message or fabricate continuation cursors.
        return _read_transcript_page(
            replace(prepared, page_limit=max(1, min(limit, len(entries)) // 2)),
            list_thread_items=list_thread_items, remaining=remaining,
            attachment_url_for_path=attachment_url_for_path,
            attachment_url_for_id=attachment_url_for_id,
        )
    return payload
