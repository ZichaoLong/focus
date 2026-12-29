"""Destructive steps here use only fake threads in a temporary Focus instance."""

from dataclasses import replace
from unittest.mock import Mock, patch

from bot.adapters.codex_thread_summary import thread_summary_from_app_server_thread
from bot.codex_protocol.client import CodexRpcError, CodexRpcTransportError
from bot.web_runtime.contract import WebRuntimeError
from tests.web_runtime.gateway_harness import WebGatewayHarness
from tests.web_runtime.harness import WebRuntimeControllerHarness


class ArchivedBatchTests(WebRuntimeControllerHarness):
    def setUp(self):
        super().setUp()
        self.fake.thread_path = "/home/test/.codex/archived_sessions/a.jsonl"
        self.fake.extra_summaries = [
            replace(self.fake.summary(), thread_id=t) for t in ("a", "b", "c", "d")
        ]

    def plan(self, ids=("a", "b"), operation="delete"):
        plan = self.controller.prepare_archived_batch("tab-1", operation, ids)
        return dict(operation=operation, thread_id=plan["thread_ids"][0],
                    token=plan["token"], confirmation=f"删除 {len(ids)} 项" if operation == "delete" else "")

    def run_steps(self, step):
        replies = []
        while step["token"]:
            self.assertLess(len(replies), 11)
            reply = self.controller.step_archived_batch("tab-1", **step)
            replies.append(reply)
            step = dict(operation=step["operation"], token=reply["next_token"],
                        thread_id=reply["next_thread_id"], confirmation="")
        return replies

    def test_reads_fork_source_not_spawn_parent_and_mutates_only_after_confirmation(self):
        summary = thread_summary_from_app_server_thread({
            "id": "b", "historyMode": "paginated", "source": "cli",
            "forkedFromId": "a", "parentThreadId": "different",
        })
        self.assertEqual(summary.forked_from_id, "a")
        self.assertEqual(summary.parent_thread_id, "different")
        self.fake.extra_summaries[1].forked_from_id = summary.forked_from_id
        self.fake.extra_summaries[2].forked_from_id = "b"
        self.fake.extra_summaries[3].forked_from_id = "a"
        first = self.plan(("a", "b", "c", "d"))
        self.assertEqual(self.fake.deleted, [])
        self.assertTrue(all(not include_turns for _, include_turns in self.fake.reads))
        for change in ({"confirmation": ""}, {"confirmation": "删除 3 项"},
                       {"operation": "unarchive"}, {"thread_id": "a"}):
            with self.assertRaises(WebRuntimeError):
                self.controller.step_archived_batch("tab-1", **(first | change))
        self.assertEqual(self.fake.deleted, [])
        result = self.run_steps(first | {"confirmation": "Delete 4 threads"})
        self.assertEqual(self.fake.deleted, ["c", "d", "b", "a"])
        self.assertEqual([r["status"] for r in result], ["success"] * 4)
        with self.assertRaises(WebRuntimeError):
            self.controller.step_archived_batch("tab-1", **first)
        with self.assertRaises(WebRuntimeError):
            self.plan(())
        with self.assertRaises(WebRuntimeError):
            self.controller.delete_thread("tab-1", "a", confirmation="删除 2 项")

    def test_single_delete_checks_frozen_target_and_confirmation_then_consumes_token(self):
        for target, phrase in (("a", "删除 1 项"), ("b", "Delete 1 thread")):
            with self.subTest(target=target):
                reads = list(self.fake.reads)
                deleted = list(self.fake.deleted)
                first = self.plan((target,))
                self.assertEqual(self.fake.reads, reads)
                for wrong in ("", target, "删除 2 项", "Delete 1 threads", "Delete 2 threads"):
                    with self.assertRaises(WebRuntimeError) as error:
                        self.controller.step_archived_batch("tab-1", **(first | {"confirmation": wrong}))
                    self.assertEqual(error.exception.code, "delete_confirmation_required")
                with self.assertRaises(WebRuntimeError):
                    self.controller.step_archived_batch("tab-1", **(first | {"thread_id": "c"}))
                self.assertEqual(self.fake.deleted, deleted)
                step = first | {"confirmation": phrase}
                self.assertEqual([r["status"] for r in self.run_steps(step)], ["success"])
                with self.assertRaises(WebRuntimeError):
                    self.controller.step_archived_batch("tab-1", **step)
                self.assertEqual(self.fake.deleted, [*deleted, target])

    def test_single_delete_rechecks_archive_and_keeps_direct_delete_confirmation_separate(self):
        with self.assertRaises(WebRuntimeError) as error:
            self.controller.delete_thread("tab-1", "a", confirmation="删除 1 项")
        self.assertEqual(error.exception.code, "delete_confirmation_required")
        first = self.plan(("a",))
        self.fake.extra_summaries[0].path = "/home/test/.codex/sessions/a.jsonl"
        self.assertEqual([r["status"] for r in self.run_steps(first)], ["skipped"])
        self.assertEqual(self.fake.deleted, [])

    def test_lost_hints_multiple_passes_no_progress_external_dependencies_and_warning(self):
        attempts = []
        def delete(thread, **kwargs):
            self.assertTrue(kwargs["archived_only"])
            attempts.append(thread)
            needs = {"a": "b", "b": "c", "d": "unselected"}
            blocked = thread in needs and needs[thread] not in self.fake.deleted
            if not blocked:
                self.fake.deleted.append(thread)
            return dict(thread_id=thread, upstream_outcome="error" if blocked else "success",
                        focus_cleanup="incomplete" if thread == "c" else "skipped",
                        cleanup_errors=[], delete_dependency=blocked)
        self.fake.delete_thread = delete
        results = self.run_steps(self.plan(("a", "b", "c", "d")))
        self.assertEqual(attempts, ["a", "b", "c", "d", "a", "b", "d", "a", "d"])
        self.assertEqual(self.fake.deleted, ["c", "b", "a"])
        self.assertEqual(results[-1]["status"], "blocked")
        self.assertEqual(results[2]["status"], "success")

    def test_cycle_and_non_dependency_error_do_not_spin(self):
        self.fake.extra_summaries[0].forked_from_id = "b"
        self.fake.extra_summaries[1].forked_from_id = "a"
        def delete(thread, **kwargs):
            self.fake.deleted.append(thread)
            return dict(thread_id=thread, upstream_outcome="error", delete_dependency=thread != "d")
        self.fake.delete_thread = delete
        results = self.run_steps(self.plan(("b", "d", "a")))
        self.assertEqual(self.fake.deleted, ["d", "b", "a"])
        self.assertEqual([r["status"] for r in results], ["failed", "blocked", "blocked"])

    def test_ordinary_failure_continues_unknown_stops_and_recovers(self):
        def restore(thread, **kwargs):
            self.fake.unarchived.append(thread)
            return dict(thread_id=thread, upstream_outcome="unknown" if thread == "b" else "error",
                        focus_cleanup="skipped", cleanup_errors=[])
        self.fake.unarchive_thread = restore
        step = self.plan(("a", "b", "c"), "unarchive")
        self.assertEqual(self.fake.reads, [])
        results = self.run_steps(step)
        self.assertEqual(self.fake.unarchived, ["a", "b"])
        self.assertEqual([r["status"] for r in results], ["failed", "unknown"])
        mutation_id = results[-1]["result"]["mutation_id"]
        self.assertEqual(self.operations.unknown_mutation_projection("b")["mutation_id"], mutation_id)
        with self.assertRaises(WebRuntimeError):
            self.controller.step_archived_batch("tab-1", **step)

    def test_step_revalidates_status_and_archived_path_after_planning(self):
        first = self.plan(("a", "b", "c", "d"))
        self.fake.extra_summaries[0].path = "/archived_sessions/home/sessions/a.jsonl"
        self.fake.extra_summaries[1].status = "active"
        self.fake.extra_summaries[2].path = None
        self.fake.extra_summaries[3].path = r"C:\test\archived_sessions\d.jsonl"
        self.assertEqual([r["status"] for r in self.run_steps(first)], ["skipped"] * 3 + ["success"])
        self.assertEqual(self.fake.deleted, ["d"])

    def test_changed_document_or_backend_replacement_duplicate_and_expiry_fail_closed(self):
        first = self.plan()
        self.controller.client_connected("tab-2")
        with self.assertRaises(WebRuntimeError):
            self.controller.step_archived_batch("tab-2", **first)
        newer = self.plan(("b", "a"))
        with self.assertRaises(WebRuntimeError):
            self.controller.step_archived_batch("tab-1", **first)
        with patch("bot.web_runtime.archived_batch.time.monotonic", return_value=10**14):
            with self.assertRaises(WebRuntimeError):
                self.controller.step_archived_batch("tab-1", **newer)
        first = self.plan()
        self.backend_connection_generation += 1
        with self.assertRaises(WebRuntimeError):
            self.controller.step_archived_batch("tab-1", **first)
        first = self.plan()
        self.controller.client_transport_disconnected("tab-1")
        self.controller.client_connected("tab-1")
        with self.assertRaises(WebRuntimeError):
            self.controller.step_archived_batch("tab-1", **first)
        first = self.plan()
        self.controller.step_archived_batch("tab-1", **first)
        with self.assertRaises(WebRuntimeError):
            self.controller.step_archived_batch("tab-1", **first)
        self.assertEqual(self.fake.deleted, ["a"])

    def test_missing_thread_is_skipped(self):
        original = self.fake.read_thread
        def read(thread, *args, **kwargs):
            if thread == "b":
                raise CodexRpcError("thread/read", {"code": -32600, "message": "thread not loaded: b"})
            return original(thread, *args, **kwargs)
        self.fake.read_thread = read
        self.assertEqual([r["status"] for r in self.run_steps(self.plan())], ["success", "skipped"])
        self.assertEqual(self.fake.deleted, ["a"])

    def test_hint_timeout_falls_back_but_lost_mutation_reply_retires_plan(self):
        with patch.object(self.fake, "read_thread", side_effect=TimeoutError):
            step = self.plan()
        self.assertEqual(step["thread_id"], "a")
        self.assertEqual(self.fake.deleted, [])
        error = CodexRpcTransportError("thread/delete", {"message": "disconnected"})
        with patch.object(self.fake, "delete_thread", side_effect=error) as delete:
            with self.assertRaises(WebRuntimeError) as raised:
                self.controller.step_archived_batch("tab-1", **step)
            self.assertEqual(raised.exception.code, "mutation_unknown")
            with self.assertRaises(WebRuntimeError) as replay:
                self.controller.step_archived_batch("tab-1", **step)
            self.assertEqual(replay.exception.code, "stale_archived_batch")
            delete.assert_called_once()
        self.assertTrue(self.operations.unknown_mutation_projection("a"))

    def test_invalid_archive_evidence_and_unrelated_rpc_rejections_do_not_retry(self):
        first = self.plan(("a", "b", "c", "d"))
        self.fake.extra_summaries[0].path = "archived_sessions/a.jsonl"
        self.fake.extra_summaries[1].path = "/root/archived_sessions/.."
        read = self.fake.read_thread

        def guarded(thread, *args, **kwargs):
            if thread == "c":
                raise CodexRpcError("thread/read", {"code": -32603, "message": "index unavailable"})
            return read(thread, *args, **kwargs)

        with patch.object(self.fake, "read_thread", side_effect=guarded):
            results = self.run_steps(first)
        self.assertEqual([r["status"] for r in results], ["skipped", "skipped", "failed", "success"])
        self.assertEqual(self.fake.deleted, ["d"])

    def test_cannot_expand_selection_or_install_superseded_plan(self):
        batches = self.controller._archived_batches
        selection = batches.begin("tab-1", "delete", ("a", "b"))
        with self.assertRaises(WebRuntimeError):
            batches.install(selection, ["a", "c"])
        self.plan(("b", "c"))
        with self.assertRaises(WebRuntimeError):
            batches.install(selection, ["a", "b"])
        with self.assertRaises(WebRuntimeError):
            self.plan(tuple(str(i) for i in range(1000)))
        self.assertEqual(self.fake.deleted, [])


class ArchivedBatchGatewayTests(WebGatewayHarness):
    async def test_exact_document_and_closed_request_shapes(self):
        await self._authenticate()
        document = await self._register_document(resume_client_id="batch", incarnation_id="batch-document")
        headers = self._client_headers(document)
        url = f"{self.endpoint}/api/archived-batch"
        token = "b" * 48
        plan = {"operation": "delete", "thread_ids": ["b", "a"], "token": token}
        prepare = self.gateway._ports.prepare_archived_batch = Mock(return_value=plan)
        step = self.gateway._ports.step_archived_batch = Mock(return_value={
            "thread_id": "b", "operation": "delete", "status": "success",
        })
        for ids in (["a", "a"], [" b", "a"], [None], [], "a"):
            async with self.session.post(url, json={"operation": "delete", "thread_ids": ids}, headers=headers) as res:
                self.assertEqual(res.status, 400)
        prepare.assert_not_called()
        async with self.session.post(url, json={"operation": "delete", "thread_ids": ["a", "b"]}, headers=headers) as res:
            self.assertEqual(res.status, 200)
            self.assertEqual(await res.json(), plan)
        prepare.assert_called_once_with(document["client_id"], "delete", ("a", "b"))
        body = {"operation": "delete", "thread_id": "b", "token": token, "confirmation": "删除 2 项"}
        for change in ({"token": ""}, {"confirmation": 1}, {"thread_ids": ["new"]}):
            async with self.session.post(url + "/step", json=body | change, headers=headers) as res:
                self.assertEqual(res.status, 400)
        async with self.session.post(url + "/step", json=body, headers=headers | {"X-Focus-Web-Document": "wrong"}) as res:
            self.assertGreaterEqual(res.status, 400)
        step.assert_not_called()
        async with self.session.post(url + "/step", json=body, headers=headers) as res:
            self.assertEqual(res.status, 200)
        step.assert_called_once_with(document["client_id"], **body)
