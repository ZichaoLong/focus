"""Restoring an instance directory never replays a client or a Codex task."""

from dataclasses import replace
from unittest.mock import Mock, patch

from bot.adapters.base import ThreadGoalSummary
from bot.codex_protocol.client import CodexRpcError
from bot.thread_runtime_coordination import ThreadRuntimeAdmissionError
from bot.web_runtime.contract import WebRuntimeError
from tests.web_runtime.harness import WebRuntimeControllerHarness


class OpenThreadRestorationTests(WebRuntimeControllerHarness):
    def restart(self):
        self.controller.shutdown()
        self.start_runtime()

    def restore(self, thread_id="thread-1", client="tab-1"):
        prepared = self.controller.prepare_read_thread(client, thread_id, open_in_browser=False)
        return self.controller.run_prepared_thread_read(prepared)

    def test_only_visited_threads_acquire_a_subscription_even_outside_recent_inventory(self):
        ids = {f"thread-{index}" for index in range(1, 101)}
        self.open_threads_store.save(True, ids)
        self.restart()
        self.assertEqual(self.fake.reads, [])
        self.fake.extra_summaries = [
            replace(self.fake.summary(), thread_id=key) for key in ids if key != "thread-1"
        ]
        with patch.object(self.fake, "list_threads", return_value=[self.fake.summary()]):
            rows = self.controller.list_threads(scope="current")["threads"]
        self.assertEqual({row["id"] for row in rows}, ids)
        self.assertTrue(all(not row["loaded_instance"] for row in rows))
        self.assertEqual(len(self.fake.reads), 99)
        self.assertTrue(all(not include_turns for _, include_turns in self.fake.reads))
        self.assertFalse(any(self.controller.retains_runtime(key) for key in ids))
        self.assertEqual(self.service_runtime_leases, set())
        self.assertEqual(self.fake.turn_pages, [])
        self.assertEqual(self.fake.resumed, [])
        self.controller.client_connected("tab-2")
        self.restore()
        self.restore("thread-50", "tab-2")
        self.restore("thread-100")
        self.restore("thread-100", "tab-2")
        self.controller.client_disconnected("tab-1")
        self.controller.client_disconnected("tab-2")
        self.assertEqual(self.fake.resumed, ["thread-1", "thread-50", "thread-100"])
        self.assertEqual(self.fake.unsubscribed, [])
        self.assertEqual(self.service_runtime_leases, set(self.fake.resumed))
        self.assertEqual(self.open_threads_store.load()[1], ids)

    def test_restart_recovers_each_clients_selection_and_reuses_live_subscription(self):
        self.controller.client_connected("tab-2")
        self.fake.extra_summaries = [replace(self.fake.summary(), thread_id="thread-2")]
        self.controller.read_thread("tab-1", "thread-1")
        self.controller.read_thread("tab-2", "thread-2")
        self.restart()
        self.controller.client_connected("tab-2")
        self.fake.extra_summaries = [replace(self.fake.summary(), thread_id="thread-2")]
        self.assertEqual(self.fake.resumed, [])
        for tab, key in (("tab-1", "thread-1"), ("tab-2", "thread-2")):
            selected = self.profile_store.load(tab).selected_thread_id
            self.assertEqual(selected, key)
            self.assertEqual(self.restore(selected, tab)["thread"]["id"], key)
        self.restore("thread-1", "tab-2")
        self.assertEqual(self.fake.resumed, ["thread-1", "thread-2"])
        self.controller.backend_disconnected()
        self.assertEqual(self.open_threads_store.load()[1], {"thread-1", "thread-2"})
        self.controller.retire_backend_epoch_after_stop()
        self.restart()
        self.assertEqual(self.open_threads_store.load(), (True, set(), False))
        self.assertEqual(self.controller.list_threads(scope="current")["threads"], [])

    def test_disabled_persistence_keeps_live_state_and_reenable_snapshots_it(self):
        self.controller.read_thread("tab-1", "thread-1")
        self.assertFalse(self.controller.open_list_settings(False)["enabled"])
        self.assertEqual(self.open_threads_store.load(), (False, set(), False))
        self.assertTrue(self.controller.retains_runtime("thread-1"))
        self.restore()
        self.assertEqual(self.fake.resumed, ["thread-1"])
        self.assertTrue(self.controller.open_list_settings(True)["enabled"])
        self.assertEqual(self.open_threads_store.load()[1], {"thread-1"})
        self.controller.open_list_settings(False)
        self.restart()
        self.assertFalse(self.controller.open_list_settings()["enabled"])
        with self.assertRaises(WebRuntimeError) as rejected:
            self.restore()
        self.assertEqual(rejected.exception.code, "thread_not_open")
        self.assertEqual(self.fake.resumed, [])
        self.controller.read_thread("tab-1", "thread-1")
        self.assertEqual(self.open_threads_store.load()[1], set())

    def test_close_cold_thread_invalidates_old_get_and_explicit_reopen_survives_restart(self):
        self.controller.read_thread("tab-1", "thread-1")
        self.restart()
        self.fake.status = "notLoaded"
        late = self.controller.prepare_read_thread("tab-1", "thread-1", open_in_browser=False)
        self.controller.close_thread("tab-1", "thread-1")
        with self.assertRaises(WebRuntimeError):
            self.controller.run_prepared_thread_read(late)
        self.assertEqual(self.fake.resumed, [])
        self.assertEqual(self.fake.unsubscribed, [])
        self.assertEqual(self.open_threads_store.load()[1], set())
        self.restart()
        with self.assertRaises(WebRuntimeError):
            self.restore()
        self.controller.read_thread("tab-1", "thread-1")
        self.assertEqual(self.open_threads_store.load()[1], {"thread-1"})

    def test_old_closed_get_does_not_cancel_a_new_explicit_open(self):
        self.controller.client_connected("tab-2")
        opening = self.controller.prepare_read_thread("tab-1", "thread-1", open_in_browser=True)
        with self.assertRaises(WebRuntimeError) as rejected:
            self.restore(client="tab-2")
        self.assertEqual(rejected.exception.code, "thread_not_open")
        self.controller.run_prepared_thread_read(opening)
        self.assertEqual(self.open_threads_store.load()[1], {"thread-1"})
        self.assertEqual(self.fake.resumed, ["thread-1"])

    def test_created_membership_survives_without_replaying_the_first_prompt(self):
        self.controller.start_thread("tab-1", text="one prompt")
        self.assertEqual(self.open_threads_store.load()[1], {"thread-1"})
        self.assertEqual(len(self.fake.started), 1)
        self.restart()
        self.restore()
        self.assertEqual(self.fake.created, [])
        self.assertEqual(self.fake.started, [])
        self.controller.handle_notification("thread/archived", {"threadId": "thread-1"})
        self.assertEqual(self.open_threads_store.load()[1], set())

    def test_concurrent_restorations_share_one_resume(self):
        self.open_threads_store.save(True, {"thread-1"})
        self.restart()
        self.controller.client_connected("tab-2")
        first = self.controller.prepare_read_thread("tab-1", "thread-1", open_in_browser=False)
        observation = self.thread_open.execute_read_thread_observation(first)
        claim = self.thread_open.prepare_read_thread_effect(first, observation)
        with self.assertRaises(WebRuntimeError) as conflict:
            self.restore(client="tab-2")
        self.assertEqual(conflict.exception.code, "runtime_resume_in_progress")
        effect = self.thread_open.execute_read_thread_effect(claim)
        self.thread_open.finish_read_thread_effect(claim, effect)
        self.assertEqual(self.restore(client="tab-2")["thread"]["id"], "thread-1")
        self.assertEqual(self.fake.resumed, ["thread-1"])

    def test_unavailable_runtime_and_transient_errors_keep_membership(self):
        self.open_threads_store.save(True, {"thread-1"})
        self.restart()
        with patch.object(self.fake, "read_thread", side_effect=TimeoutError):
            with self.assertRaises(TimeoutError):
                self.restore()
        self.acquire_claimed_resume_thread_page = Mock(side_effect=ThreadRuntimeAdmissionError(
            "busy", blocking_instance="other", blocking_status="idle",
        ))
        with self.assertRaises(WebRuntimeError) as blocked:
            self.restore()
        self.assertEqual(blocked.exception.code, "thread_loaded_elsewhere")
        self.assertEqual(blocked.exception.details["blocking_instance"], "other")
        self.assertEqual(self.open_threads_store.load()[1], {"thread-1"})
        self.assertEqual(self.fake.resumed, [])

    def test_sparse_directory_only_retires_confirmed_cold_targets(self):
        self.open_threads_store.save(True, {"thread-1", "thread-2", "thread-3", "thread-4", "thread-5"})
        self.restart()
        self.fake.extra_summaries = [replace(
            self.fake.summary(), thread_id="thread-2", path="/data/archived_sessions/branch.jsonl",
        )]
        original = self.fake.read_thread

        def lookup(thread_id, *args, **kwargs):
            if thread_id == "thread-3":
                raise CodexRpcError("thread/read", {"message": "thread not loaded: thread-3"})
            if thread_id == "thread-4":
                raise CodexRpcError("thread/read", {"message": "index not found"})
            if thread_id == "thread-5":
                raise TimeoutError
            return original(thread_id, *args, **kwargs)

        with patch.object(self.fake, "list_threads", return_value=[]), patch.object(
            self.fake, "read_thread", side_effect=lookup,
        ):
            result = self.controller.list_threads(scope="current")
        self.assertEqual([item["id"] for item in result["threads"]], ["thread-1"])
        self.assertEqual(self.open_threads_store.load()[1], {"thread-1", "thread-4", "thread-5"})
        self.controller.client_connected("tab-2")
        for key, code in (("thread-2", "thread_archived"), ("thread-3", "thread_not_found")):
            for tab in ("tab-1", "tab-2"):
                with self.assertRaises(WebRuntimeError) as rejected:
                    self.restore(key, tab)
                self.assertEqual(rejected.exception.code, code)
        self.assertEqual(self.fake.resumed, [])

    def test_stale_directory_cannot_retire_a_reopened_target(self):
        self.open_threads_store.save(True, {"thread-1"})
        self.restart()
        prepared = self.thread_open.prepare_list_threads(scope="current")
        with patch.object(self.fake, "list_threads", return_value=[]), patch.object(
            self.fake, "read_thread", side_effect=ValueError("unknown thread"),
        ):
            result = self.thread_open.execute_list_threads(prepared)
        self.controller.close_thread("tab-1", "thread-1")
        self.controller.read_thread("tab-1", "thread-1")
        with self.assertRaises(WebRuntimeError) as rejected:
            self.thread_open.settle_list_threads(prepared, result)
        self.assertEqual(rejected.exception.code, "stale_thread_list")
        self.assertEqual(self.open_threads_store.load()[1], {"thread-1"})

    def test_archived_summary_never_resumes_even_when_it_can_be_read(self):
        self.open_threads_store.save(True, {"thread-1"})
        self.restart()
        self.fake.thread_path = "/data/archived_sessions/branch.jsonl"
        with self.assertRaises(WebRuntimeError) as rejected:
            self.restore()
        self.assertEqual(rejected.exception.code, "thread_archived")
        self.assertEqual(self.open_threads_store.load()[1], set())
        self.assertEqual(self.fake.resumed, [])

    def test_confirmed_absence_and_archive_remove_intent(self):
        for message in ("thread-1 is archived", "thread not found"):
            with self.subTest(message=message):
                self.open_threads_store.save(True, {"thread-1"})
                self.restart()
                self.fake.read_error = CodexRpcError("thread/read", {"message": message})
                with self.assertRaises(WebRuntimeError):
                    self.restore()
                self.assertEqual(self.open_threads_store.load()[1], set())
                self.assertEqual(self.fake.resumed, [])

    def test_active_or_unknown_goal_is_history_only_until_explicit_open(self):
        self.open_threads_store.save(True, {"thread-1"})
        self.restart()
        self.fake.goal = ThreadGoalSummary(
            thread_id="thread-1", objective="Continue only after confirmation", status="active",
            token_budget=100, tokens_used=1, time_used_seconds=1,
        )
        self.assertTrue(self.restore()["resume_required"])
        with patch.object(self.fake, "get_thread_goal", side_effect=TimeoutError):
            self.assertTrue(self.restore()["resume_required"])
        self.assertEqual(self.fake.resumed, [])
        self.assertEqual(self.fake.started, [])
        self.assertIsNone(self.store.load("thread-1"))
        self.assertFalse(self.controller.retains_runtime("thread-1"))
        self.assertFalse(self.controller.read_thread("tab-1", "thread-1")["resume_required"])
        self.assertEqual(self.fake.resumed, ["thread-1"])
        self.assertFalse(self.restore()["resume_required"])
        self.assertEqual(self.fake.resumed, ["thread-1"])
