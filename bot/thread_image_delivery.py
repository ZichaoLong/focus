from __future__ import annotations

import hashlib
import os
import pathlib
import threading
from collections import OrderedDict
from dataclasses import dataclass
from typing import Callable, TypeAlias

from bot.binding_identity import format_binding_id

ChatBindingKey: TypeAlias = tuple[str, str]
MAX_IMAGE_BYTES = 10 * 1024 * 1024


def image_digest(path: str) -> bytes | None:
    """Best-effort identity for a bounded, local file. Never blocks explicit sending."""
    try:
        if not os.path.isfile(path) or os.path.getsize(path) > MAX_IMAGE_BYTES:
            return None
        with open(path, "rb") as stream:
            content = stream.read(MAX_IMAGE_BYTES + 1)
    except (OSError, ValueError):
        return None
    return hashlib.sha256(content).digest() if 0 < len(content) <= MAX_IMAGE_BYTES else None


class ExplicitImageReceipts:
    """Bridge successful explicit sends to terminal processing in the same live turn."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._recent: OrderedDict[tuple[ChatBindingKey, str, str, bytes], str] = OrderedDict()

    def remember(
        self, binding: ChatBindingKey, thread_id: str, turn_id: str, digest: bytes, message_id: str,
    ) -> None:
        key = (binding, thread_id, turn_id, digest)
        with self._lock:
            self._recent[key] = message_id
            self._recent.move_to_end(key)
            if len(self._recent) > 512:
                self._recent.popitem(last=False)

    def matching_message(
        self, binding: ChatBindingKey, thread_id: str, turn_id: str, path: str,
    ) -> str:
        with self._lock:
            if not any(key[:3] == (binding, thread_id, turn_id) for key in self._recent):
                return ""
        digest = image_digest(path)
        if not digest:
            return ""
        with self._lock:
            return self._recent.get((binding, thread_id, turn_id, digest), "")


@dataclass(frozen=True, slots=True)
class ThreadImageDeliveryMessage:
    binding_id: str
    chat_id: str
    message_id: str = ""
    error: str = ""


@dataclass(frozen=True, slots=True)
class ThreadImageDeliveryResult:
    thread_id: str
    local_path: str
    image_key: str
    delivered: tuple[ThreadImageDeliveryMessage, ...]
    failed: tuple[ThreadImageDeliveryMessage, ...]

    @property
    def fully_delivered(self) -> bool:
        return not self.failed and bool(self.delivered)


class ThreadImageDeliveryController:
    def __init__(
        self,
        *,
        upload_image: Callable[[str], str | None],
        send_image_by_key: Callable[[str, str], str | None],
        receipts: ExplicitImageReceipts | None = None,
        path_exists: Callable[[str], bool] = os.path.exists,
        path_is_file: Callable[[str], bool] = os.path.isfile,
    ) -> None:
        self._upload_image = upload_image
        self._receipts = receipts
        self._send_image_by_key = send_image_by_key
        self._path_exists = path_exists
        self._path_is_file = path_is_file

    def deliver_local_image(
        self,
        *,
        thread_id: str,
        local_path: str,
        attached_bindings: tuple[ChatBindingKey, ...],
        active_turns: dict[ChatBindingKey, str] | None = None,
    ) -> ThreadImageDeliveryResult:
        normalized_thread_id = str(thread_id or "").strip()
        if not normalized_thread_id:
            raise ValueError("thread_id 不能为空。")
        normalized_path = str(local_path or "").strip()
        if not normalized_path:
            raise ValueError("图片路径不能为空。")
        resolved_path = str(pathlib.Path(normalized_path).expanduser())
        if not self._path_exists(resolved_path) or not self._path_is_file(resolved_path):
            raise ValueError(f"图片路径不存在或不是文件：{resolved_path}")
        normalized_bindings = tuple(
            sorted(
                {
                    (str(sender_id or "").strip(), str(chat_id or "").strip())
                    for sender_id, chat_id in attached_bindings
                    if str(sender_id or "").strip() and str(chat_id or "").strip()
                }
            )
        )
        if not normalized_bindings:
            raise ValueError("当前 thread 没有 attached 的 Feishu binding，不能发送图片。")

        digest = image_digest(resolved_path) if self._receipts and active_turns else None
        image_key = str(self._upload_image(resolved_path) or "").strip()
        if not image_key:
            raise RuntimeError(f"上传图片失败：{resolved_path}")

        delivered: list[ThreadImageDeliveryMessage] = []
        failed: list[ThreadImageDeliveryMessage] = []
        for binding in normalized_bindings:
            binding_id = format_binding_id(binding)
            message_id = str(self._send_image_by_key(binding[1], image_key) or "").strip()
            if message_id:
                turn_id = (active_turns or {}).get(binding)
                if self._receipts and turn_id and digest:
                    self._receipts.remember(binding, normalized_thread_id, turn_id, digest, message_id)
                delivered.append(
                    ThreadImageDeliveryMessage(
                        binding_id=binding_id,
                        chat_id=binding[1],
                        message_id=message_id,
                    )
                )
                continue
            failed.append(
                ThreadImageDeliveryMessage(
                    binding_id=binding_id,
                    chat_id=binding[1],
                    error="send_failed",
                )
            )

        return ThreadImageDeliveryResult(
            thread_id=normalized_thread_id,
            local_path=resolved_path,
            image_key=image_key,
            delivered=tuple(delivered),
            failed=tuple(failed),
        )
