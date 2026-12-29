"""Document-scoped, one-step scheduling for archived thread mutations."""

from __future__ import annotations

import secrets
import time
from collections import Counter, deque
from dataclasses import dataclass, field
from typing import Any, Callable

from bot.adapters.base import ThreadSnapshot
from bot.codex_protocol.client import CodexRpcError, CodexRpcTransportError
from bot.thread_lifecycle_service import ArchivedTargetChanged
from bot.web_runtime.contract import WebRuntimeError
from bot.web_runtime.document_registry import WebDocumentOperationReceipt, WebDocumentRegistry
from bot.web_runtime.writer_workspace_coordinator import require_connected_web_document


def _leaves_first(ids: tuple[str, ...], sources: dict[str, str]) -> list[str]:
    """Order selected fork edges only. Cycles and missing hints defer to Codex."""
    children = Counter(sources.values())
    ready = deque(t for t in ids if not children[t])
    ordered = []
    while ready:
        thread = ready.popleft()
        ordered.append(thread)
        source = sources.get(thread)
        if source:
            children[source] -= 1
            if children[source] == 0:
                ready.append(source)
    ordered.extend(t for t in ids if children[t])
    return ordered


@dataclass(frozen=True, slots=True)
class _Selection:
    document: WebDocumentOperationReceipt
    generation: int
    operation: str
    ids: tuple[str, ...]


@dataclass(slots=True)
class _Batch:
    selection: _Selection
    queue: deque[str]
    token: str = ""
    deadline: float = 0
    attempts: int = 0
    successes: int = 0
    blocked_at: dict[str, int] = field(default_factory=dict)

    def advance(self, thread_id: str, status: str) -> None:
        self.attempts += 1
        self.queue.popleft()
        if status == "unknown":
            self.queue.clear()
            return
        if status == "blocked":
            self.blocked_at[thread_id] = self.successes
        if status == "success":
            self.successes += 1
        if self.queue:
            return

        # No retry until a different selected root was actually deleted after
        # this refusal. Each successful pass removes at least one root, so
        # even absent all hints the batch needs at most N(N+1)/2 calls.
        for thread, previous in list(self.blocked_at.items()):
            if previous < self.successes:
                self.queue.append(thread)
                del self.blocked_at[thread]


class WebArchivedThreadBatches:
    """One bounded plan per connected document. Only step() can dispatch."""

    def __init__(
        self, *, documents: WebDocumentRegistry, limit: int,
        generation: Callable[[], int], read: Callable[..., ThreadSnapshot],
        mutate: Callable[[str, str, str], dict[str, Any]],
    ) -> None:
        self._documents = documents
        self._limit = limit
        self._generation = generation
        self._read = read
        self._mutate = mutate
        self._plans: dict[str, _Batch] = {}

    def forget(self, client_id: str) -> None:
        self._documents.assert_runtime_context()
        self._plans.pop(client_id, None)

    def begin(
        self, client_id: str, operation: str, ids: tuple[str, ...],
    ) -> _Selection:
        client_id = require_connected_web_document(self._documents, client_id)
        if (operation not in ("delete", "unarchive")
                or not 1 <= len(ids) <= self._limit
                or len(set(ids)) != len(ids)):
            raise WebRuntimeError("Invalid archive selection.", code="invalid_archived_batch")
        self.forget(client_id)
        receipt = self._documents.begin_operation(client_id, operation="archived_batch")
        return _Selection(receipt, self._generation(), operation, ids)

    def order(self, selection: _Selection) -> list[str]:
        """Run bounded, generation-pinned hint reads outside RuntimeLoop."""
        ids = selection.ids
        if selection.operation != "delete" or len(ids) == 1:
            return list(ids)
        selected = set(ids)
        sources: dict[str, str] = {}
        deadline = time.monotonic() + 5
        for thread in ids:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            try:
                summary = self._read(
                    thread, False, timeout=min(remaining, 2),
                    expected_connection_generation=selection.generation,
                ).summary
            except TimeoutError:
                # This is only a read. Fall back to the remaining original
                # order and check generation again before issuing any token.
                break
            except CodexRpcTransportError:
                raise
            except CodexRpcError:
                # A missing thread is rechecked at its own step.
                continue
            if summary.thread_id == thread and summary.forked_from_id in selected:
                sources[thread] = summary.forked_from_id
        return _leaves_first(ids, sources)

    def _check_current(self, selection: _Selection) -> None:
        document = selection.document
        require_connected_web_document(self._documents, document.client_id)
        if (not self._documents.operation_is_current(document)
                or selection.generation <= 0 or self._generation() != selection.generation):
            raise self._stale()

    @staticmethod
    def _stale() -> WebRuntimeError:
        return WebRuntimeError(
            "Archive batch expired or changed. Review the selection again.",
            code="stale_archived_batch", status=409,
        )

    def _issue(self, batch: _Batch) -> str:
        batch.token = secrets.token_hex(24)
        batch.deadline = time.monotonic() + 300
        self._plans[batch.selection.document.client_id] = batch
        return batch.token

    def install(
        self, selection: _Selection, ordered: list[str],
    ) -> dict[str, Any]:
        self._check_current(selection)
        if len(ordered) != len(selection.ids) or set(ordered) != set(selection.ids):
            raise self._stale()
        batch = _Batch(selection, deque(ordered))
        return {"operation": selection.operation, "thread_ids": ordered, "token": self._issue(batch)}

    def step(
        self, client_id: str, *, operation: str, thread_id: str, token: str, confirmation: str,
    ) -> dict[str, Any]:
        self._documents.assert_runtime_context()
        batch = self._plans.get(client_id)
        if (batch is None or token != batch.token or operation != batch.selection.operation
                or batch.queue[0] != thread_id or time.monotonic() >= batch.deadline):
            raise self._stale()
        self._check_current(batch.selection)
        expected = ("",)
        if operation == "delete" and not batch.attempts:
            size = len(batch.selection.ids)
            expected = (f"删除 {size} 项", "Delete 1 thread" if size == 1 else f"Delete {size} threads")
        if confirmation not in expected:
            raise WebRuntimeError("Confirm the exact batch.", code="delete_confirmation_required")

        # Consume BEFORE dispatch. A lost HTTP reply, exception or duplicate
        # request cannot run this or any later root with the old token.
        self.forget(client_id)
        message = ""
        result = None
        try:
            result = self._mutate(client_id, thread_id, operation)
        except ArchivedTargetChanged as exc:
            status, message = "skipped", str(exc)
        except WebRuntimeError as exc:
            if exc.code not in {
                "interaction_owned", "lifecycle_refused", "subagent_detail_only",
                "thread_active", "thread_state_unconfirmed", "ephemeral_thread_unavailable",
            }:
                raise
            status, message = "failed", str(exc)
        except CodexRpcError as exc:
            if exc.method != "thread/read" or isinstance(exc, CodexRpcTransportError):
                raise
            missing = exc.error.get("message") in (
                f"thread not found: {thread_id}", f"thread not loaded: {thread_id}",
                f"no rollout found for thread id {thread_id}",
            )
            status, message = "skipped" if missing else "failed", str(exc)
        else:
            if result.get("thread_id") != thread_id:
                raise WebRuntimeError("Unexpected archive target.", code="invalid_batch_result", status=502)
            outcome = result.get("upstream_outcome")
            if outcome in ("success", "unknown"):
                status = outcome
            elif outcome == "error":
                result = dict(result)
                dependency = result.pop("delete_dependency", False)
                status = "blocked" if operation == "delete" and dependency is True else "failed"
            else:
                raise WebRuntimeError("Invalid archive result.", code="invalid_batch_result", status=502)

        batch.advance(thread_id, status)
        return {
            "operation": operation, "thread_id": thread_id, "status": status,
            "result": result, "message": message,
            "next_token": self._issue(batch) if batch.queue else "",
            "next_thread_id": batch.queue[0] if batch.queue else "",
        }
