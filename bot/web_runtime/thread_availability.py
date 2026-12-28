"""Interpret authoritative Web thread availability without mutating runtime state."""

from pathlib import PurePosixPath

from bot.adapters.base import ThreadSummary
from bot.codex_protocol.client import CodexRpcError, CodexRpcTransportError
from bot.runtime_state import LOADED_BACKEND_THREAD_STATUSES
from bot.thread_runtime_authority import ThreadResumeInProgress
from bot.thread_runtime_coordination import ThreadRuntimeAdmissionError
from bot.web_runtime.contract import WebRuntimeError


def archived_summary(summary: ThreadSummary) -> bool:
    path = PurePosixPath((summary.path or "").replace("\\", "/"))
    return path.parent.name == "archived_sessions"


def unavailable_target_error(thread_id: str, code: str) -> WebRuntimeError:
    messages = {
        "thread_archived": "This thread is archived. Unarchive it before opening it in Focus Web.",
        "thread_not_found": "This thread no longer exists.",
        "thread_not_open": "This thread is closed in this Focus instance. Open it from the global list to continue.",
    }
    return WebRuntimeError(
        messages[code], code=code, status=404 if code == "thread_not_found" else 409,
        details={"thread_id": thread_id},
    )


def confirmed_unavailable_target(exc: Exception, thread_id: str) -> str:
    """Only direct, target-specific evidence can retire a saved row."""
    if isinstance(exc, WebRuntimeError) and exc.code == "thread_archived":
        return exc.code
    if isinstance(exc, CodexRpcError) and not isinstance(exc, CodexRpcTransportError):
        message = str(exc.error.get("message") or "").strip()
        if exc.method in {"thread/read", "thread/resume"} and message in {
            f"thread {thread_id} is archived", f"{thread_id} is archived", "thread is archived",
        }:
            return "thread_archived"
        if exc.method == "thread/read" and message in {
            "thread not found", "thread does not exist", f"thread not found: {thread_id}",
            f"thread not loaded: {thread_id}", f"no rollout found for thread id {thread_id}",
        }:
            return "thread_not_found"
    if isinstance(exc, ValueError) and str(exc).strip().lower() in {"unknown thread", "未找到匹配的线程"}:
        return "thread_not_found"
    return ""


def classify_web_thread_unavailable_error(
    exc: Exception, thread_id: str,
) -> tuple[WebRuntimeError, bool] | None:
    """Return a user-facing error and whether to clear a matching selection."""
    if isinstance(exc, ThreadResumeInProgress):
        return WebRuntimeError(
            "Another request is already resuming this thread. Refresh after that "
            "request settles. Focus did not send a second resume.",
            code="runtime_resume_in_progress", status=409,
        ), False

    if isinstance(exc, ThreadRuntimeAdmissionError):
        instance = exc.blocking_instance
        if instance and exc.blocking_status in LOADED_BACKEND_THREAD_STATUSES:
            return WebRuntimeError(
                f"This thread is still loaded by Focus instance {instance}. "
                f"Open it with `focusctl --instance {instance} web open`, or wait for that runtime to unload.",
                code="thread_loaded_elsewhere", status=409,
                details={"blocking_instance": instance, "thread_id": thread_id},
            ), True
        target = f"Focus instance {instance}" if instance else "local Focus runtimes"
        return WebRuntimeError(
            f"Focus could not verify loaded-thread state for {target}, so it did not open this thread. "
            "Retry after local runtime coordination is available.",
            code="thread_runtime_unverified", status=503,
        ), False
    code = confirmed_unavailable_target(exc, thread_id)
    if code:
        return unavailable_target_error(thread_id, code), True
    return None
