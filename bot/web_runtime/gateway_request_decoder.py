"""Pure request-field decoders used by the Focus Web Gateway.

This module owns no session, document, routing, lock, or runtime state.  It
only converts one already-selected HTTP request/body field into the exact
shape required by the Gateway's existing handlers.
"""

from __future__ import annotations

import re
from typing import Any

from aiohttp import web

from bot.focus_web_wire_catalog import FOCUS_WEB_ENUM_BY_NAME
from bot.web_runtime.contract import WebRuntimeError
from bot.web_runtime.conversation_search import SearchFilters
from bot.web_runtime.turn_window import parse_turn_window_limit


_MAX_SAFE_INTEGER = 9_007_199_254_740_991
_U32_MAX = (1 << 32) - 1
_CANONICAL_UNSIGNED_DECIMAL_RE = re.compile(r"(?:0|[1-9][0-9]*)\Z")


def decode_turn_window_limit(query: object) -> int:
    if not hasattr(query, "getall") or "turn_limit" not in query:
        return parse_turn_window_limit(None)
    try:
        values = query.getall("turn_limit")
        if len(values) != 1:
            raise ValueError("turn_limit must appear exactly once")
        raw_value = values[0]
        return parse_turn_window_limit(raw_value)
    except (KeyError, TypeError, ValueError) as exc:
        raise WebRuntimeError(
            "turn_limit must be exactly 5, 10, or 20.",
            code="invalid_turn_limit",
            status=400,
        ) from exc


def decode_export_turns_cursor(query: object) -> str | None:
    message = "The export directory accepts one exact cursor."
    values = _decode_exact_query(query, required=frozenset(), optional=frozenset({"cursor"}),
                                 code="invalid_export_cursor", message=message)
    cursor = values.get("cursor")
    if cursor is not None and (not cursor or cursor != cursor.strip() or len(cursor) > 4096):
        raise WebRuntimeError(message, code="invalid_export_cursor", status=400)
    return cursor


def decode_transcript_query(query: object) -> dict[str, Any]:
    message = "Transcript queries require exact cursor/turn/item fields and asc/desc direction."
    values = _decode_exact_query(
        query, required=frozenset(),
        optional=frozenset({"turn_id", "cursor", "direction", "item_id", "full", "view", "source_cursor", "fill"}),
        code="invalid_transcript_query", message=message,
    )
    if any(not value or value.strip() != value or len(value) > 4096 for value in values.values()):
        raise WebRuntimeError(message, code="invalid_transcript_query", status=400)
    if (values.get("direction", "desc") not in {"asc", "desc"}
            or values.get("full", "false") not in {"true", "false"}
            or values.get("view", "transcript") not in {"transcript", "prompts"}):
        raise WebRuntimeError(message, code="invalid_transcript_query", status=400)
    if "fill" in values and (
        values["fill"] != "true" or not values.get("cursor") or values.get("direction", "desc") != "desc"
        or values.keys() - {"fill", "cursor", "direction"}
    ):
        raise WebRuntimeError(message, code="invalid_transcript_query", status=400)
    return {**values, "full": values.get("full", "false") == "true"}


def decode_tool_detail_query(query: object) -> tuple[str, int | None, str | None]:
    """Decode the explicit view plus exact locator/cursor query fields."""

    message = (
        "Tool detail requires view=preview or view=full, one canonical unsigned "
        "32-bit change_index at most, and at most one exact cursor."
    )
    values = _decode_exact_query(
        query,
        required=frozenset({"view"}),
        optional=frozenset({"change_index", "cursor"}),
        code="invalid_tool_detail_query",
        message=message,
    )
    view = values["view"]
    if view not in {"preview", "full"}:
        raise WebRuntimeError(message, code="invalid_tool_detail_query", status=400)
    raw_index = values.get("change_index")
    if raw_index is None:
        change_index = None
    elif not _CANONICAL_UNSIGNED_DECIMAL_RE.fullmatch(raw_index):
        raise WebRuntimeError(message, code="invalid_tool_detail_query", status=400)
    else:
        change_index = int(raw_index)
        if change_index > _U32_MAX:
            raise WebRuntimeError(message, code="invalid_tool_detail_query", status=400)
    cursor = values.get("cursor")
    if (
        cursor is not None
        and (not cursor or cursor != cursor.strip() or len(cursor) > 4096)
    ):
        raise WebRuntimeError(message, code="invalid_tool_detail_query", status=400)
    return view, change_index, cursor


def decode_message_navigation_query(query: object) -> dict[str, str]:
    message = "A message jump requires an action and exact source locator."
    values = _decode_exact_query(
        query, required=frozenset({"action", "turn_id", "item_id"}),
        optional=frozenset({"cursor", "direction"}), code="invalid_message_navigation", message=message,
    )
    if (values["action"] not in FOCUS_WEB_ENUM_BY_NAME["message_navigation_action"].values
            or ("direction" in values and (values["action"] != "nearby_prompts"
                                          or values["direction"] not in {"asc", "desc"}))
            or any(not v or v != v.strip() or len(v) > 4096 for v in values.values())):
        raise WebRuntimeError(message, code="invalid_message_navigation", status=400)
    return values


def decode_filtered_search(query: object) -> tuple[str, str | None, SearchFilters]:
    message = "Choose a search scope and provide a keyword or time range."
    code = "invalid_conversation_search_query"
    values = _decode_exact_query(
        query, required=frozenset({"scope", "query"}),
        optional=frozenset({"after_ms", "before_ms", "include_process", "include_unknown", "cursor"}),
        code=code, message=message,
    )
    def timestamp(name: str) -> int | None:
        raw = values.get(name)
        if raw is None:
            return None
        if len(raw) > 16 or not _CANONICAL_UNSIGNED_DECIMAL_RE.fullmatch(raw) or int(raw) > 8_640_000_000_000_000:
            raise WebRuntimeError(message, code=code, status=400)
        return int(raw)

    term, scope, cursor = values["query"].strip(), values["scope"], values.get("cursor")
    after, before = timestamp("after_ms"), timestamp("before_ms")
    if (scope not in FOCUS_WEB_ENUM_BY_NAME["search_scope"].values or len(term) > 256
            or (not term and after is None and before is None)
            or (after is not None and before is not None and after >= before)
            or (cursor is not None and (not cursor or cursor != cursor.strip() or len(cursor) > 4096))
            or any(key in values and values[key] != "true" for key in ("include_process", "include_unknown"))
            or ("include_process" in values and scope not in ("all", "replies"))):
        raise WebRuntimeError(message, code=code, status=400)
    return term, cursor, SearchFilters(scope, after, before, "include_process" in values, "include_unknown" in values)


def decode_conversation_search_query(query: object) -> tuple[str, str | None]:
    """Decode one bounded search term and optional exact opaque cursor."""

    message = (
        "Conversation search requires one query of 1..256 Unicode characters "
        "and at most one exact cursor."
    )
    values = _decode_exact_query(
        query,
        required=frozenset({"query"}),
        optional=frozenset({"cursor"}),
        code="invalid_conversation_search_query",
        message=message,
    )
    normalized_query = values["query"].strip()
    cursor = values.get("cursor")
    if not 1 <= len(normalized_query) <= 256:
        raise WebRuntimeError(
            message,
            code="invalid_conversation_search_query",
            status=400,
        )
    if (
        cursor is not None
        and (
            not cursor
            or cursor != cursor.strip()
            or len(cursor) > 4096
        )
    ):
        raise WebRuntimeError(
            message,
            code="invalid_conversation_search_query",
            status=400,
        )
    return normalized_query, cursor


def _decode_exact_query(
    query: object,
    *,
    required: frozenset[str],
    optional: frozenset[str],
    code: str,
    message: str,
) -> dict[str, str]:
    """Return one value per allowed key and reject every parallel shape."""

    try:
        keys = tuple(query.keys())  # type: ignore[union-attr]
        allowed = required | optional
        if set(keys) - allowed or not required.issubset(keys):
            raise ValueError("query keys do not match the closed contract")
        values: dict[str, str] = {}
        for key in allowed:
            if key not in keys:
                continue
            raw_values = query.getall(key)  # type: ignore[union-attr]
            if len(raw_values) != 1 or not isinstance(raw_values[0], str):
                raise ValueError(f"{key} must appear at most once")
            values[key] = raw_values[0]
        return values
    except (AttributeError, KeyError, TypeError, ValueError) as exc:
        raise WebRuntimeError(message, code=code, status=400) from exc


async def decode_json_object(request: web.Request) -> dict[str, Any]:
    try:
        body = await request.json()
    except Exception as exc:
        raise WebRuntimeError(
            "Request body must be a JSON object.",
            code="invalid_json",
        ) from exc
    if not isinstance(body, dict):
        raise WebRuntimeError(
            "Request body must be a JSON object.",
            code="invalid_json",
        )
    return body


def decode_attachment_ids(body: dict[str, Any]) -> list[str]:
    raw = body.get("attachment_ids", [])
    if not isinstance(raw, list) or any(not isinstance(value, str) for value in raw):
        raise WebRuntimeError(
            "attachment_ids must be an array of strings.",
            code="invalid_attachment",
        )
    return [value.strip() for value in raw]


def is_exact_text(value: object) -> bool:
    return bool(isinstance(value, str) and value and value == value.strip())


def decode_safe_integer_field(
    body: dict[str, Any],
    field: str,
    *,
    positive: bool,
) -> int:
    value = body.get(field)
    minimum = 1 if positive else 0
    if (
        isinstance(value, bool)
        or not isinstance(value, int)
        or value < minimum
        or value > _MAX_SAFE_INTEGER
    ):
        raise WebRuntimeError(
            f"{field} must be a {'positive' if positive else 'non-negative'} safe integer.",
            code="invalid_submission_scope",
            status=400,
        )
    return value


def decode_intent_generation(raw_value: object) -> int:
    raw = str(raw_value or "").strip()
    if not raw:
        return 0
    try:
        value = int(raw)
    except ValueError as exc:
        raise WebRuntimeError(
            "Invalid browser intent generation.",
            code="invalid_intent",
        ) from exc
    if value < 0 or value > _MAX_SAFE_INTEGER:
        raise WebRuntimeError(
            "Invalid browser intent generation.",
            code="invalid_intent",
        )
    return value


def decode_request_connection_generation(body: dict[str, Any]) -> int:
    value = body.get("connection_generation")
    if (
        isinstance(value, bool)
        or not isinstance(value, int)
        or value <= 0
        or value > _MAX_SAFE_INTEGER
    ):
        raise WebRuntimeError(
            "A positive Codex connection generation is required.",
            code="invalid_request_generation",
        )
    return value


def _batch_thread_id(value: object) -> bool:
    return isinstance(value, str) and is_exact_text(value) and value.isprintable() and len(value) <= 256


def decode_archived_batch(body: dict[str, Any]) -> tuple[str, tuple[str, ...]]:
    ids = body.get("thread_ids")
    if (set(body) != {"operation", "thread_ids"} or body["operation"] not in ("delete", "unarchive")
            or not isinstance(ids, list) or not ids or not all(map(_batch_thread_id, ids))
            or len(set(ids)) != len(ids)):
        raise WebRuntimeError("Invalid archive selection.", code="invalid_archived_batch")
    return body["operation"], tuple(ids)


def decode_archived_batch_step(body: dict[str, Any]) -> dict[str, str]:
    if (set(body) != {"operation", "thread_id", "token", "confirmation"}
            or body["operation"] not in ("delete", "unarchive")
            or not _batch_thread_id(body["thread_id"])
            or not isinstance(body["token"], str) or not re.fullmatch("[0-9a-f]{48}", body["token"])
            or not isinstance(body["confirmation"], str) or len(body["confirmation"]) > 64):
        raise WebRuntimeError("Invalid archive step.", code="invalid_archived_batch")
    return body


def decode_backend_reset_request(body: dict[str, Any]) -> tuple[bool, int]:
    """Decode the complete destructive Web reset request without coercion."""

    force = body.get("force")
    generation = body.get("expected_connection_generation")
    if (
        set(body) != {"force", "expected_connection_generation"}
        or type(force) is not bool
        or type(generation) is not int
        or generation <= 0
        or generation > _MAX_SAFE_INTEGER
    ):
        raise WebRuntimeError(
            "Backend reset body must contain only an exact boolean force "
            "and a positive safe expected_connection_generation.",
            code="invalid_backend_reset_request",
            status=400,
        )
    return force, generation


def decode_update_source_request(body: dict[str, Any]) -> tuple[str, str]:
    if (
        set(body) != {"url", "confirmation"}
        or not isinstance(body.get("url"), str)
        or not isinstance(body.get("confirmation"), str)
        or not body["url"].strip()
        or body["url"] != body["url"].strip()
        or body["confirmation"] != "change-source"
    ):
        raise WebRuntimeError(
            "更新源请求必须包含 exact url 与 change-source confirmation。",
            code="invalid_update_source_request",
            status=400,
        )
    return body["url"], body["confirmation"]


def decode_update_check_request(body: dict[str, Any]) -> tuple[str, str, bool, str | None]:
    fields = {"target", "commit"}
    previous = body.get("previous_operation_id")
    if (
        (set(body) != fields and not (
            set(body) == fields | {"force", "previous_operation_id"}
            and type(body["force"]) is bool and isinstance(previous, str)
            and (not previous or re.fullmatch("[0-9a-f]{32}", previous))
        ))
        or body.get("target") not in ("stable", "main")
        or not isinstance(body.get("commit"), str)
    ):
        raise WebRuntimeError(
            "更新检查请求必须包含 stable/main target 与 commit 字符串。",
            code="invalid_update_check_request",
            status=400,
        )
    if body["commit"] != body["commit"].strip():
        raise WebRuntimeError(
            "commit 不能包含首尾空白。",
            code="invalid_update_check_request",
            status=400,
        )
    return str(body["target"]), body["commit"], body.get("force", False), previous


def decode_update_prepare_latest(body: dict[str, Any]) -> tuple[str, str, str, str]:
    fields = ("installation_id", "target", "previous_operation_id", "request_id")
    if set(body) == set(fields) and all(isinstance(body[key], str) for key in fields):
        install, target, previous, proposed = (body[key] for key in fields)
        if (target in {"installed", "main", "stable"}
                and re.fullmatch("[0-9a-f]{32}", install) and re.fullmatch("[0-9a-f]{32}", proposed)
                and (not previous or re.fullmatch("[0-9a-f]{32}", previous))):
            return install, target, previous, proposed
    raise WebRuntimeError("无效的批量准备请求", code="invalid_update_preparation", status=400)


def decode_update_cancel_request(body: dict[str, Any]) -> str:
    operation_id = body.get("operation_id")
    if (set(body) != {"operation_id"} or not isinstance(operation_id, str)
            or re.fullmatch(r"[0-9a-f]{32}", operation_id) is None):
        raise WebRuntimeError(
            "取消准备请求必须包含 exact operation_id。",
            code="invalid_update_cancel_request", status=400,
        )
    return operation_id


def decode_update_apply_request(body: dict[str, Any]) -> tuple[str, str]:
    if (
        set(body) != {"operation_id", "confirmation"}
        or not isinstance(body.get("operation_id"), str)
        or not isinstance(body.get("confirmation"), str)
        or not body["operation_id"].strip()
        or body["operation_id"] != body["operation_id"].strip()
        or body["confirmation"] != body["operation_id"]
    ):
        raise WebRuntimeError(
            "应用更新请求必须包含 matching operation_id 与 confirmation。",
            code="invalid_update_apply_request",
            status=400,
        )
    return body["operation_id"], body["confirmation"]


def decode_request_response_capability(body: dict[str, Any]) -> str:
    value = body.get("response_capability")
    if (
        not isinstance(value, str)
        or not value
        or value.strip() != value
        or len(value) > 256
    ):
        raise WebRuntimeError(
            "An exact response capability is required.",
            code="invalid_response_capability",
        )
    return value


def decode_client_id_hint(value: object) -> str:
    normalized = str(value or "").strip()
    if not normalized:
        return ""
    if len(normalized) > 128 or any(char.isspace() for char in normalized):
        raise WebRuntimeError(
            "Invalid browser client id.",
            code="invalid_client",
        )
    return normalized


def decode_document_incarnation(value: object) -> str:
    normalized = str(value or "").strip()
    if (
        not normalized
        or len(normalized) > 128
        or any(char.isspace() for char in normalized)
    ):
        raise WebRuntimeError(
            "Invalid browser document incarnation.",
            code="invalid_document",
        )
    return normalized
