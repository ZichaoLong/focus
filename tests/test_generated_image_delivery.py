import base64
import os
import pathlib
import tempfile
import unittest
from unittest.mock import patch

from bot.adapters.base import ThreadSnapshot, ThreadSummary
from bot.generated_image_delivery import (
    GeneratedImageArtifact,
    GeneratedImageDeliveryController,
    collect_generated_images,
)
from bot.stores.generated_image_delivery_store import GeneratedImageDeliveryRecord, GeneratedImageDeliveryStore
from bot.thread_image_delivery import ExplicitImageReceipts, ThreadImageDeliveryController


_GIF = base64.b64decode("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==")
_RESULT = base64.b64encode(_GIF).decode("ascii")


def _generated(turn_id: str = "turn-1", **fields) -> ThreadSnapshot:
    item = {"type": "imageGeneration", "id": "img-1", "status": "completed", **fields}
    return _snapshot(turns=[{"id": turn_id, "items": [item]}])


def _snapshot(*, turns: list[dict]) -> ThreadSnapshot:
    return ThreadSnapshot(
        summary=ThreadSummary(
            thread_id="thread-1",
            cwd="/tmp/project",
            name="demo",
            preview="",
            created_at=0,
            updated_at=0,
            source="cli",
            status="completed",
        ),
        turns=turns,
    )


class GeneratedImageDeliveryTests(unittest.TestCase):
    def test_inline_result_uses_private_temporary_file_and_releases_failed_claim(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            store = GeneratedImageDeliveryStore(pathlib.Path(directory))
            paths = []

            def reply(chat_id, path, **kwargs):
                image = pathlib.Path(path)
                self.assertEqual(image.suffix, ".gif")
                self.assertEqual(image.read_bytes(), _GIF)
                if os.name == "posix":
                    self.assertEqual(image.parent.stat().st_mode & 0o077, 0)
                paths.append(image)
                return "msg" if len(paths) == 2 else None

            controller = GeneratedImageDeliveryController(store=store, reply_local_image=reply)
            send = controller.deliver_snapshot_images
            destination = dict(sender_id="ou_user", chat_id="c1", thread_id="thread-1")
            raw = _generated(result=_RESULT)
            self.assertNotIn(_RESULT, repr(collect_generated_images(raw)))
            self.assertEqual(send(**destination, snapshot=raw), 0)
            self.assertFalse(paths[0].exists())
            fallback = _generated(savedPath=str(pathlib.Path(directory) / "missing"),
                                  result="data:image/gif;base64," + _RESULT)
            self.assertEqual(send(**destination, snapshot=fallback), 1)
            self.assertFalse(paths[1].exists())
            self.assertEqual(store.list_all()[0].local_path, "")
            self.assertEqual(send(**destination, snapshot=raw), 0)
            self.assertEqual(len(paths), 2)

    def test_unsupported_inline_result_never_reaches_transport(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            store = GeneratedImageDeliveryStore(pathlib.Path(directory))
            controller = GeneratedImageDeliveryController(
                store=store, reply_local_image=lambda *a, **k: self.fail("unexpected send")
            )
            destination = dict(sender_id="ou_user", chat_id="c1", thread_id="thread-1")
            for fields in (
                {"fileId": "file-1"},
                {"result": {"fileId": "file-1"}},
                {"result": "not base64"},
                {"result": "SGVsbG8="},
                {"result": "data:image/png;base64," + _RESULT},
                {"result": "data:text/html;base64," + _RESULT},
                {"result": _RESULT, "status": "failed"},
            ):
                with self.subTest(fields=fields):
                    self.assertEqual(controller.deliver_snapshot_images(
                        **destination, snapshot=_generated(**fields)
                    ), 0)
            with patch("bot.generated_image_delivery.MAX_IMAGE_BYTES", len(_GIF) - 1):
                self.assertEqual(controller.deliver_snapshot_images(
                    **destination, snapshot=_generated(result=_RESULT)
                ), 0)
            self.assertEqual(store.list_all(), ())

    def test_only_successfully_sent_binding_and_matching_turn_skip_auto_delivery(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            image = root / "explicit.gif"
            image.write_bytes(_GIF)
            receipts = ExplicitImageReceipts()
            turns = {("ou_user", "c1"): "turn-1", ("ou_user", "c2"): "turn-1"}
            explicit = ThreadImageDeliveryController(
                receipts=receipts,
                upload_image=lambda path: "key",
                send_image_by_key=lambda chat, key: "msg-explicit" if chat == "c1" else None,
            )
            explicit.deliver_local_image(
                thread_id="thread-1", local_path=str(image),
                attached_bindings=tuple(turns), active_turns=turns,
            )
            sent = []
            store = GeneratedImageDeliveryStore(root)
            automatic = GeneratedImageDeliveryController(
                receipts=receipts, store=store,
                reply_local_image=lambda chat, path, **kwargs: sent.append(chat) or "msg-auto",
            )
            for chat, turn, count in (("c1", "turn-1", 0), ("c2", "turn-1", 1), ("c1", "turn-2", 1)):
                self.assertEqual(automatic.deliver_snapshot_images(
                    sender_id="ou_user", chat_id=chat, thread_id="thread-1",
                    snapshot=_generated(turn, result=_RESULT),
                ), count)
            self.assertEqual(sent, ["c2", "c1"])
            records = GeneratedImageDeliveryStore(root).list_all()
            self.assertEqual([r.message_id for r in records], ["msg-explicit", "msg-auto", "msg-auto"])

    def test_collect_generated_images_uses_only_target_turn(self) -> None:
        snapshot = _snapshot(
            turns=[
                {
                    "id": "turn-0",
                    "items": [
                        {
                            "type": "imageGeneration",
                            "id": "old-image",
                            "status": "completed",
                            "savedPath": "/tmp/old.png",
                        }
                    ],
                },
                {
                    "id": "turn-1",
                    "items": [
                        {
                            "type": "imageGeneration",
                            "id": "new-image",
                            "status": "completed",
                            "savedPath": "/tmp/new.png",
                        }
                    ],
                },
            ]
        )

        images = collect_generated_images(snapshot, turn_id="turn-1")

        self.assertEqual(
            images,
            (
                GeneratedImageArtifact(
                    turn_id="turn-1",
                    item_id="new-image",
                    saved_path="/tmp/new.png",
                ),
            ),
        )

    def test_collect_generated_images_fail_closes_when_turn_missing(self) -> None:
        snapshot = _snapshot(
            turns=[
                {
                    "id": "turn-1",
                    "items": [
                        {
                            "type": "imageGeneration",
                            "id": "img-1",
                            "status": "completed",
                            "savedPath": "/tmp/new.png",
                        }
                    ],
                }
            ]
        )

        images = collect_generated_images(snapshot, turn_id="turn-missing")

        self.assertEqual(images, ())

    def test_generated_image_delivery_records_and_deduplicates(self) -> None:
        tempdir = tempfile.TemporaryDirectory()
        self.addCleanup(tempdir.cleanup)
        image_path = pathlib.Path(tempdir.name) / "generated.png"
        image_path.write_bytes(b"png")

        store = GeneratedImageDeliveryStore(pathlib.Path(tempdir.name))
        sent: list[tuple[str, str, str, bool]] = []
        controller = GeneratedImageDeliveryController(
            store=store,
            reply_local_image=lambda chat_id, local_path, parent_message_id, reply_in_thread: sent.append(
                (chat_id, local_path, parent_message_id, reply_in_thread)
            )
            or "msg-image-1",
        )

        snapshot = _snapshot(
            turns=[
                {
                    "id": "turn-1",
                    "items": [
                        {
                            "type": "imageGeneration",
                            "id": "img-1",
                            "status": "completed",
                            "savedPath": str(image_path),
                            "result": _RESULT,
                        }
                    ],
                }
            ]
        )

        first = controller.deliver_snapshot_images(
            sender_id="ou_user",
            chat_id="chat-1",
            thread_id="thread-1",
            snapshot=snapshot,
            turn_id="turn-1",
            prompt_message_id="msg-1",
            prompt_reply_in_thread=True,
        )
        second = controller.deliver_snapshot_images(
            sender_id="ou_user",
            chat_id="chat-1",
            thread_id="thread-1",
            snapshot=snapshot,
            turn_id="turn-1",
            prompt_message_id="msg-1",
            prompt_reply_in_thread=True,
        )

        self.assertEqual(first, 1)
        self.assertEqual(second, 0)
        self.assertEqual(
            sent,
            [("chat-1", str(image_path), "msg-1", True)],
        )

    def test_collect_generated_images_skips_turn_without_id(self) -> None:
        snapshot = _snapshot(
            turns=[
                {
                    "items": [
                        {
                            "type": "imageGeneration",
                            "id": "img-1",
                            "status": "completed",
                            "savedPath": "/tmp/new.png",
                        }
                    ],
                }
            ]
        )

        images = collect_generated_images(snapshot)

        self.assertEqual(images, ())

    def test_generated_image_delivery_claim_is_atomic_within_process(self) -> None:
        tempdir = tempfile.TemporaryDirectory()
        self.addCleanup(tempdir.cleanup)
        store = GeneratedImageDeliveryStore(pathlib.Path(tempdir.name))

        first = store.claim_delivery(
            sender_id="ou_user",
            chat_id="chat-1",
            thread_id="thread-1",
            turn_id="turn-1",
            item_id="img-1",
        )
        second = store.claim_delivery(
            sender_id="ou_user",
            chat_id="chat-1",
            thread_id="thread-1",
            turn_id="turn-1",
            item_id="img-1",
        )

        self.assertIsNotNone(first)
        self.assertIsNone(second)
        store.release_delivery(first)
        third = store.claim_delivery(
            sender_id="ou_user",
            chat_id="chat-1",
            thread_id="thread-1",
            turn_id="turn-1",
            item_id="img-1",
        )
        self.assertIsNotNone(third)
        store.commit_delivery(
            third,
            GeneratedImageDeliveryRecord(
                sender_id="ou_user",
                chat_id="chat-1",
                thread_id="thread-1",
                turn_id="turn-1",
                item_id="img-1",
                local_path="/tmp/generated.png",
                message_id="msg-image-1",
                delivered_at=1.0,
            ),
        )
        self.assertEqual(len(store.list_all()), 1)
        fourth = store.claim_delivery(
            sender_id="ou_user",
            chat_id="chat-1",
            thread_id="thread-1",
            turn_id="turn-1",
            item_id="img-1",
        )
        self.assertIsNone(fourth)

    def test_generated_image_delivery_supports_keyword_only_reply_transport(self) -> None:
        tempdir = tempfile.TemporaryDirectory()
        self.addCleanup(tempdir.cleanup)
        image_path = pathlib.Path(tempdir.name) / "generated.png"
        image_path.write_bytes(b"png")

        store = GeneratedImageDeliveryStore(pathlib.Path(tempdir.name))
        sent: list[tuple[str, str, str, bool]] = []

        def _reply_local_image(
            chat_id: str,
            local_path: str,
            *,
            parent_message_id: str = "",
            reply_in_thread: bool = False,
        ) -> str | None:
            sent.append((chat_id, local_path, parent_message_id, reply_in_thread))
            return "msg-image-1"

        controller = GeneratedImageDeliveryController(
            store=store,
            reply_local_image=_reply_local_image,
        )
        snapshot = _snapshot(
            turns=[
                {
                    "id": "turn-1",
                    "items": [
                        {
                            "type": "imageGeneration",
                            "id": "img-1",
                            "status": "completed",
                            "savedPath": str(image_path),
                        }
                    ],
                }
            ]
        )

        delivered = controller.deliver_snapshot_images(
            sender_id="ou_user",
            chat_id="chat-1",
            thread_id="thread-1",
            snapshot=snapshot,
            turn_id="turn-1",
            prompt_message_id="msg-1",
            prompt_reply_in_thread=True,
        )

        self.assertEqual(delivered, 1)
        self.assertEqual(
            sent,
            [("chat-1", str(image_path), "msg-1", True)],
        )
