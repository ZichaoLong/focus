from __future__ import annotations

import base64
import binascii
import logging
import os
import pathlib
import tempfile
import time
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import Callable, Iterator

from bot.adapters.base import ThreadSnapshot
from bot.input_media_contract import detect_native_media_type, normalize_native_media_type
from bot.stores.generated_image_delivery_store import (
    GeneratedImageDeliveryRecord,
    GeneratedImageDeliveryStore,
)
from bot.thread_image_delivery import MAX_IMAGE_BYTES, ExplicitImageReceipts

logger = logging.getLogger(__name__)


@dataclass(frozen=True, slots=True)
class GeneratedImageArtifact:
    turn_id: str
    item_id: str
    saved_path: str
    inline_result: str = field(default="", repr=False)


_IMAGE_SUFFIXES = {"image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp"}


def _decode_inline(value: str) -> tuple[bytes, str] | None:
    limit = ((MAX_IMAGE_BYTES + 2) // 3) * 4
    if not value or len(value) > limit + 64:
        return None
    declared = ""
    if value.startswith("data:"):
        header, _, value = value.partition(",")
        if not header.endswith(";base64"):
            return None
        declared = normalize_native_media_type(header[5:-7])
        if declared not in _IMAGE_SUFFIXES:
            return None
    if len(value) > limit:
        return None
    try:
        payload = base64.b64decode(value, validate=True)
    except (ValueError, binascii.Error):
        return None
    media_type = detect_native_media_type(payload)
    if (
        len(payload) > MAX_IMAGE_BYTES
        or media_type not in _IMAGE_SUFFIXES
        or (declared and declared != media_type)
    ):
        return None
    return payload, _IMAGE_SUFFIXES[media_type]


@contextmanager
def _image_file(
    artifact: GeneratedImageArtifact, path_exists: Callable[[str], bool],
) -> Iterator[str]:
    if artifact.saved_path and path_exists(artifact.saved_path):
        yield artifact.saved_path
        return
    decoded = _decode_inline(artifact.inline_result)
    if decoded is None:
        yield ""
        return
    payload, extension = decoded
    with tempfile.TemporaryDirectory(prefix="focus-image-") as directory:
        path = pathlib.Path(directory) / ("generated" + extension)
        path.write_bytes(payload)
        yield str(path)


def collect_generated_images(
    snapshot: ThreadSnapshot,
    *,
    turn_id: str = "",
) -> tuple[GeneratedImageArtifact, ...]:
    normalized_turn_id = str(turn_id or "").strip()
    target_turns = snapshot.turns
    if normalized_turn_id:
        matched_turns = [
            turn
            for turn in snapshot.turns
            if str(turn.get("id", "") or "").strip() == normalized_turn_id
        ]
        if not matched_turns:
            return ()
        target_turns = matched_turns[-1:]
    elif target_turns:
        target_turns = target_turns[-1:]
    else:
        return ()

    artifacts: list[GeneratedImageArtifact] = []
    for turn in target_turns:
        current_turn_id = str(turn.get("id", "") or "").strip()
        if not current_turn_id:
            logger.warning("跳过图片采集：turn 缺少 id，thread=%s", snapshot.summary.thread_id[:12])
            continue
        items = turn.get("items") or []
        for item in items:
            if str(item.get("type", "") or "").strip() != "imageGeneration":
                continue
            status = str(item.get("status", "") or "").strip().lower()
            if status and status != "completed":
                continue
            item_id = str(item.get("id", "") or "").strip()
            saved_path = _read_string(item, "savedPath", "saved_path")
            result = item.get("result")
            inline = result if isinstance(result, str) else ""
            if not item_id or not (saved_path or inline):
                continue
            artifacts.append(
                GeneratedImageArtifact(
                    turn_id=current_turn_id,
                    item_id=item_id,
                    saved_path=saved_path,
                    inline_result=inline,
                )
            )
    return tuple(artifacts)


class GeneratedImageDeliveryController:
    def __init__(
        self,
        *,
        store: GeneratedImageDeliveryStore,
        reply_local_image: Callable[..., str | None],
        receipts: ExplicitImageReceipts | None = None,
        path_exists: Callable[[str], bool] = os.path.isfile,
    ) -> None:
        self._store = store
        self._receipts = receipts
        self._reply_local_image = reply_local_image
        self._path_exists = path_exists

    def deliver_snapshot_images(
        self,
        *,
        sender_id: str,
        chat_id: str,
        thread_id: str,
        snapshot: ThreadSnapshot,
        turn_id: str = "",
        prompt_message_id: str = "",
        prompt_reply_in_thread: bool = False,
        execution_started_at: float = 0.0,
    ) -> int:
        delivered = 0
        for artifact in collect_generated_images(snapshot, turn_id=turn_id):
            normalized_sender_id = str(sender_id or "").strip()
            normalized_chat_id = str(chat_id or "").strip()
            normalized_thread_id = str(thread_id or "").strip() or snapshot.summary.thread_id
            if not normalized_sender_id or not normalized_chat_id or not normalized_thread_id:
                logger.warning(
                    "跳过图片投递：缺少投递锚点 chat=%s thread=%s turn=%s item=%s",
                    normalized_chat_id,
                    normalized_thread_id[:12],
                    artifact.turn_id[:12],
                    artifact.item_id[:12],
                )
                continue
            claim = self._store.claim_delivery(
                sender_id=normalized_sender_id,
                chat_id=normalized_chat_id,
                thread_id=normalized_thread_id,
                turn_id=artifact.turn_id,
                item_id=artifact.item_id,
                execution_started_at=execution_started_at,
            )
            if claim is None:
                continue
            committed = False
            try:
                with _image_file(artifact, self._path_exists) as path:
                    if not path:
                        logger.warning("生成图片没有可投递的内容，item=%s", artifact.item_id[:12])
                        continue
                    prior = ""
                    if self._receipts:
                        prior = self._receipts.matching_message(
                            (normalized_sender_id, normalized_chat_id),
                            normalized_thread_id, artifact.turn_id, path,
                        )
                    message_id = prior or self._reply_local_image(
                        normalized_chat_id,
                        path,
                        parent_message_id=str(prompt_message_id or "").strip(),
                        reply_in_thread=bool(prompt_reply_in_thread),
                    )
                if not message_id:
                    continue
                self._store.commit_delivery(
                    claim,
                    GeneratedImageDeliveryRecord(
                        sender_id=normalized_sender_id,
                        chat_id=normalized_chat_id,
                        thread_id=normalized_thread_id,
                        turn_id=artifact.turn_id,
                        item_id=artifact.item_id,
                        local_path=artifact.saved_path if path == artifact.saved_path else "",
                        message_id=message_id,
                        delivered_at=time.time(),
                    ),
                )
                committed = True
                if not prior:
                    delivered += 1
            finally:
                if not committed:
                    self._store.release_delivery(claim)
        return delivered


def _read_string(raw: dict[str, object], *keys: str) -> str:
    for key in keys:
        value = raw.get(key)
        normalized = str(value or "").strip()
        if normalized:
            return normalized
    return ""
