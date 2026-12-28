"""Private, instance-specific recovery state. No runtime or client identity is durable."""

import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from bot.stores.web_open_threads_store import WebOpenThreadsStore
from bot.web_runtime.interest import WebRuntimeInterestRegistry


class WebOpenThreadsStoreTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.store = WebOpenThreadsStore(Path(folder.name) / "one")

    def test_only_membership_survives_without_waiting_for_shutdown(self):
        owner = WebRuntimeInterestRegistry(self.store)
        self.assertEqual(owner.open_list_settings(), {"enabled": True, "warning": "none"})
        self.assertFalse(self.store.path.exists())
        owner.mark_confirmed("b", client_id="private-tab")
        owner.open_in_browser("b", expected_close_version=0)
        owner.open_in_browser("a", expected_close_version=0)
        self.assertEqual(json.loads(self.store.path.read_text()), {
            "version": 1, "enabled": True, "threads": ["a", "b"],
        })
        if os.name == "posix":
            self.assertEqual(self.store.path.stat().st_mode & 0o777, 0o600)
        other = WebOpenThreadsStore(self.store.path.parents[1] / "two")
        self.assertEqual(other.load(), (True, set(), False))
        cold = WebRuntimeInterestRegistry(self.store)
        self.assertEqual(cold.browser_open_thread_ids(), ("a", "b"))
        self.assertIsNone(cold.snapshot("b"))
        self.assertFalse(cold.has_interest("a"))
        cold.close_in_browser("a")
        self.assertFalse(cold.open_in_browser("a", expected_close_version=0))
        self.assertEqual(self.store.load()[1], {"b"})
        cold.clear()
        self.assertEqual(self.store.load()[1], {"b"})

    def test_invalid_file_is_preserved_and_future_version_is_never_replaced(self):
        self.store.path.parent.mkdir()
        self.store.path.write_bytes(b'{"version":1,"enabled":true,"threads":["a",null]}')
        with self.assertLogs("bot.stores.web_open_threads_store", "ERROR"):
            owner = WebRuntimeInterestRegistry(self.store)
        self.assertEqual(owner.open_list_settings()["warning"], "recovered")
        self.assertEqual(owner.browser_open_thread_ids(), ())
        backup, = self.store.path.parent.glob("web_open_threads.damaged-*.json")
        self.assertEqual(json.loads(backup.read_bytes())["threads"], ["a", None])
        owner.open_in_browser("c", expected_close_version=0)
        self.assertEqual(self.store.load()[1], {"c"})
        self.store.path.write_bytes(b'{"version":2}')
        with self.assertLogs("bot.web_runtime.interest", "ERROR"):
            owner = WebRuntimeInterestRegistry(self.store)
        self.assertEqual(owner.open_list_settings()["warning"], "unavailable")
        with self.assertRaises(OSError):
            owner.set_remember_open(False)
        owner.open_in_browser("b", expected_close_version=0)
        owner.clear()
        self.assertEqual(self.store.path.read_bytes(), b'{"version":2}')

    def test_failed_replace_keeps_previous_file_and_retries_current_membership(self):
        self.store.save(True, {"one"})
        owner = WebRuntimeInterestRegistry(self.store)
        with patch("bot.atomic_file.os.replace", side_effect=OSError("disk full")):
            with self.assertRaises(OSError):
                owner.set_remember_open(False)
            with self.assertLogs("bot.web_runtime.interest", "ERROR"):
                owner.open_in_browser("two", expected_close_version=0)
            self.assertEqual(owner.open_list_settings(), {"enabled": True, "warning": "unsaved"})
            self.assertEqual(self.store.load()[1], {"one"})
            self.assertEqual(list(self.store.path.parent.iterdir()), [self.store.path])
        owner.clear()
        owner.clear()
        self.assertEqual(self.store.load()[1], {"one", "two"})
