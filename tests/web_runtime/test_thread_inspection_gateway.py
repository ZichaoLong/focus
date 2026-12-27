"""Gateway admission regressions for cursor-paged thread inspection reads."""

from __future__ import annotations

import asyncio
import threading

from bot.web_runtime.conversation_search import SearchFilters
from bot.web_runtime.thread_inspection_wire import encode_thread_inspection_json
from tests.web_runtime.gateway_harness import WebGatewayHarness


class ThreadInspectionGatewayTests(WebGatewayHarness):
    async def test_message_navigation_is_a_closed_selected_document_read(self):
        await self._authenticate()
        doc = await self._register_document(resume_client_id="jump", incarnation_id="jump-doc")
        url = f"{self.endpoint}/api/threads/t/message-navigation?turn_id=t&item_id=i&action="
        for action, status in (("nearby_prompts&direction=asc", 200), ("first_prompt", 200),
                               ("tools", 400), ("next_prompt&action=next_prompt", 400),
                               ("related_prompt&direction=asc", 400), ("final_answer&cursor=", 400)):
            async with self.session.get(url + action, headers=self._client_headers(doc)) as response:
                self.assertEqual(response.status, status)

    async def test_transcript_read_is_authenticated_staged_and_closed_query(self) -> None:
        await self._authenticate()
        document = await self._register_document(
            resume_client_id="transcript-client", incarnation_id="transcript-document",
        )
        headers = self._client_headers(document)
        calls = []

        def prepare(client_id, thread_id, **kwargs):
            self.assertTrue(self.gateway._client_operation_locks[client_id].locked())
            calls.append((thread_id, kwargs))
            return ("transcript", {"ok": True})

        self.gateway._ports.prepare_transcript_window = prepare
        path = f"{self.endpoint}/api/threads/thread-1/transcript"
        async with self.session.get(path + "?turn_id=turn-1&item_id=item-1&full=true", headers=headers) as response:
            self.assertEqual(response.status, 200)
        self.assertEqual(calls, [("thread-1", {"turn_id": "turn-1", "item_id": "item-1", "full": True})])
        for query in ("?direction=asc&direction=desc", "?full=1", "?cursor=", "?all=true",
                      "?fill=true", "?cursor=c&fill=1", "?cursor=c&direction=asc&fill=true",
                      "?cursor=c&turn_id=t&fill=true", "?cursor=c&view=prompts&fill=true"):
            async with self.session.get(path + query, headers=headers) as response:
                self.assertEqual(response.status, 400)
        async with self.session.get(path) as response:
            self.assertEqual(response.status, 400)
            self.assertEqual((await response.json())["error"]["code"], "invalid_client")
        self.assertEqual(len(calls), 1)
        for header, version in (("1", 1), ("2", 2), ("unknown", None)):
            async with self.session.get(path + "?cursor=c&fill=true", headers={
                **headers, "X-Focus-Folded-Tools": header,
            }) as response:
                self.assertEqual(response.status, 200)
            self.assertEqual(calls[-1][1].get("folded_tools_version"), version)

    async def test_fill_honors_remaining_work_and_reports_actual_cost(self) -> None:
        await self._authenticate()
        document = await self._register_document(resume_client_id="cost", incarnation_id="cost-doc")
        headers = {**self._client_headers(document), "X-Focus-Folded-Tools": "2",
                   "X-Focus-Fill-Reads": "3", "X-Focus-Fill-Bytes": "100"}
        def prepare(client, thread, **options):
            self.assertEqual(options["fill_reads"], 3)
            return ("transcript", {"fill_reads": 2, "turns": []})
        self.gateway._ports.prepare_transcript_window = prepare
        path = f"{self.endpoint}/api/threads/thread-1/transcript?cursor=c&fill=true"
        async with self.session.get(path, headers=headers) as response:
            self.assertEqual(response.headers["X-Focus-Fill-Reads"], "2")
            self.assertEqual(int(response.headers["X-Focus-Fill-Bytes"]), len(await response.read()))
        for field, value, status in (("Bytes", "3", 409), ("Reads", "15", 400)):
            async with self.session.get(path, headers={**headers, "X-Focus-Fill-" + field: value}) as response:
                self.assertEqual(response.status, status)

    async def test_tail_context_limits_serialized_bytes_only_on_the_optional_read(self) -> None:
        await self._authenticate()
        document = await self._register_document(resume_client_id="context", incarnation_id="context-doc")
        headers = self._client_headers(document)
        path = f"{self.endpoint}/api/threads/thread-1/transcript?cursor=c&direction=desc"
        payload = {"text": "small"}
        self.gateway._ports.prepare_transcript_window = lambda *args, **kwargs: ("transcript", payload)
        async with self.session.get(path + "&fill=true", headers=headers) as response:
            self.assertEqual(await response.json(), payload)
        payload["text"] = "正" * 48_000
        async with self.session.get(path + "&fill=true", headers=headers) as response:
            self.assertEqual(response.status, 409)
            self.assertEqual((await response.json())["error"]["code"], "transcript_fill_limit")
        async with self.session.get(path, headers=headers) as response:
            self.assertEqual(response.status, 200)
            self.assertEqual(await response.json(), payload)

    async def asyncSetUp(self) -> None:
        await super().asyncSetUp()
        self.tool_detail_calls: list[tuple[tuple[object, ...], dict[str, object]]] = []
        self.search_calls: list[tuple[tuple[object, ...], dict[str, object]]] = []

        def prepare_tool_detail(*args, **kwargs):
            client_id = str(args[0])
            self.assertTrue(self.gateway._client_operation_locks[client_id].locked())
            self.tool_detail_calls.append((args, kwargs))
            return (
                "inspection",
                {
                    "kind": "tool",
                    "view": kwargs["view"],
                    "change_index": kwargs["change_index"],
                    "cursor": kwargs["cursor"],
                },
            )

        def prepare_conversation_search(*args, **kwargs):
            client_id = str(args[0])
            self.assertTrue(self.gateway._client_operation_locks[client_id].locked())
            self.search_calls.append((args, kwargs))
            return (
                "inspection",
                {"query": kwargs["query"], "cursor": kwargs["cursor"]},
            )

        self.gateway._ports.prepare_tool_detail = prepare_tool_detail
        self.gateway._ports.prepare_conversation_search = (
            prepare_conversation_search
        )

    async def test_tool_detail_uses_exact_path_and_document_serialization(self) -> None:
        await self._authenticate()
        document = await self._register_document(
            resume_client_id="inspection-client",
            incarnation_id="inspection-document",
        )
        headers = self._client_headers(document)

        async with self.session.get(
            f"{self.endpoint}/api/threads/thread-1/turns/turn-1/tool-items/item-1?view=preview",
            headers=headers,
        ) as response:
            self.assertEqual(response.status, 200)
            self.assertEqual(
                await response.json(),
                {
                    "kind": "tool",
                    "view": "preview",
                    "change_index": None,
                    "cursor": None,
                },
            )
        self.assertEqual(
            self.tool_detail_calls[-1],
            (
                (document["client_id"], "thread-1", "turn-1", "item-1"),
                {"view": "preview", "change_index": None, "cursor": None},
            ),
        )

        async with self.session.get(
            f"{self.endpoint}/api/threads/thread-1/turns/turn-1/tool-items/item-1"
            "?view=full&change_index=4294967295",
            headers=headers,
        ) as response:
            self.assertEqual(response.status, 200)
            self.assertEqual(
                await response.json(),
                {
                    "kind": "tool",
                    "view": "full",
                    "change_index": 4_294_967_295,
                    "cursor": None,
                },
            )
        self.assertEqual(
            self.tool_detail_calls[-1][1],
            {"view": "full", "change_index": 4_294_967_295, "cursor": None},
        )

    async def test_tool_detail_query_fails_before_port_dispatch(self) -> None:
        await self._authenticate()
        document = await self._register_document(
            resume_client_id="inspection-invalid-client",
            incarnation_id="inspection-invalid-document",
        )
        headers = self._client_headers(document)
        base = (
            f"{self.endpoint}/api/threads/thread-1/turns/turn-1/tool-items/item-1"
        )

        for query in (
            "",
            "view=raw",
            "change_index=01",
            "view=preview&change_index=0&change_index=1",
            "view=preview&change_index=0&other=value",
            "view=preview&cursor=",
            "view=preview&cursor=one&cursor=two",
        ):
            with self.subTest(query=query):
                async with self.session.get(f"{base}?{query}", headers=headers) as response:
                    self.assertEqual(response.status, 400)
                    payload = await response.json()
                self.assertEqual(payload["error"]["code"], "invalid_tool_detail_query")
        self.assertEqual(self.tool_detail_calls, [])

    async def test_tool_detail_forwards_one_opaque_cursor(self) -> None:
        await self._authenticate()
        document = await self._register_document(
            resume_client_id="inspection-cursor-client",
            incarnation_id="inspection-cursor-document",
        )
        headers = self._client_headers(document)
        async with self.session.get(
            f"{self.endpoint}/api/threads/thread-1/turns/turn-1/tool-items/item-1",
            params={"view": "preview", "cursor": "opaque-page"},
            headers=headers,
        ) as response:
            self.assertEqual(response.status, 200)
        self.assertEqual(
            self.tool_detail_calls[-1][1],
            {"view": "preview", "change_index": None, "cursor": "opaque-page"},
        )

    async def test_filtered_search_accepts_time_only_and_admits_closed_fields(self) -> None:
        await self._authenticate()
        doc = await self._register_document(resume_client_id="filter", incarnation_id="filter-doc")
        url = f"{self.endpoint}/api/threads/t/conversation-search?query=&scope=prompts&after_ms=12"
        for suffix, status in (("&before_ms=21&include_unknown=true", 200), ("&scope=all", 400),
                               ("&include_process=true", 400), ("&after_ms=1", 400), ("&before_ms=12", 400)):
            async with self.session.get(url + suffix, headers=self._client_headers(doc)) as response:
                self.assertEqual(response.status, status)
        self.assertEqual(len(self.search_calls), 1)
        options = self.search_calls[0][1]
        self.assertEqual(options["filters"], SearchFilters("prompts", 12, 21, include_unknown=True))
        self.assertEqual(options["query"], "")
        self.assertTrue(callable(options["enrich"]))

    async def test_conversation_search_normalizes_query_and_preserves_cursor(self) -> None:
        await self._authenticate()
        document = await self._register_document(
            resume_client_id="search-client",
            incarnation_id="search-document",
        )
        headers = self._client_headers(document)

        async with self.session.get(
            f"{self.endpoint}/api/threads/thread-1/conversation-search",
            params={"query": "  needle  ", "cursor": "opaque cursor"},
            headers=headers,
        ) as response:
            self.assertEqual(response.status, 200)
            self.assertEqual(
                await response.json(),
                {"query": "needle", "cursor": "opaque cursor"},
            )
        self.assertEqual(
            self.search_calls,
            [
                (
                    (document["client_id"], "thread-1"),
                    {"query": "needle", "cursor": "opaque cursor"},
                )
            ],
        )

    async def test_response_body_uses_the_same_compact_utf8_bytes_as_size_admission(
        self,
    ) -> None:
        await self._authenticate()
        document = await self._register_document(
            resume_client_id="inspection-bytes-client",
            incarnation_id="inspection-bytes-document",
        )
        headers = self._client_headers(document)
        payload = {
            "runtime_epoch": "epoch-界",
            "revision": 1,
            "thread_id": "thread-1",
            "query": "查找",
            "cursor": None,
            "occurrences": [{
                "turn_id": "turn-1",
                "item_id": "item-1",
                "snippet": "前缀😀查找后缀",
                "snippet_match_range": {"start": 4, "end": 6},
                "turn_cursor": "游标",
            }],
            "next_cursor": None,
        }
        self.gateway._ports.prepare_conversation_search = (
            lambda *_args, **_kwargs: ("inspection", payload)
        )

        async with self.session.get(
            f"{self.endpoint}/api/threads/thread-1/conversation-search",
            params={"query": "查找"},
            headers=headers,
        ) as response:
            body = await response.read()
            self.assertEqual(response.status, 200)
            self.assertEqual(response.content_type, "application/json")
            self.assertEqual(body, encode_thread_inspection_json(payload))
            self.assertEqual(int(response.headers["Content-Length"]), len(body))

    async def test_conversation_search_query_fails_before_port_dispatch(self) -> None:
        await self._authenticate()
        document = await self._register_document(
            resume_client_id="search-invalid-client",
            incarnation_id="search-invalid-document",
        )
        headers = self._client_headers(document)
        base = f"{self.endpoint}/api/threads/thread-1/conversation-search"

        for query in (
            "",
            "?query=",
            "?query=needle&query=other",
            "?query=needle&cursor=one&cursor=two",
            "?query=needle&other=value",
        ):
            with self.subTest(query=query):
                async with self.session.get(f"{base}{query}", headers=headers) as response:
                    self.assertEqual(response.status, 400)
                    payload = await response.json()
                self.assertEqual(
                    payload["error"]["code"],
                    "invalid_conversation_search_query",
                )
        self.assertEqual(self.search_calls, [])

    async def test_document_lock_is_released_before_inspection_execution(self) -> None:
        await self._authenticate()
        document = await self._register_document(
            resume_client_id="inspection-staged-client",
            incarnation_id="inspection-staged-document",
        )
        headers = self._client_headers(document)
        execution_started = threading.Event()
        allow_execution = threading.Event()

        def run_prepared(prepared):
            client_id = str(document["client_id"])
            self.assertFalse(
                self.gateway._client_operation_locks[client_id].locked()
            )
            execution_started.set()
            if not allow_execution.wait(timeout=2.0):
                raise AssertionError("inspection execution was not released")
            return prepared[1]

        async def request_inspection() -> tuple[int, dict]:
            async with self.session.get(
                f"{self.endpoint}/api/threads/thread-1/conversation-search",
                params={"query": "needle"},
                headers=headers,
            ) as response:
                return response.status, await response.json()

        self.gateway._ports.run_prepared_thread_read = run_prepared
        inspection = asyncio.create_task(request_inspection())
        try:
            self.assertTrue(
                await asyncio.to_thread(execution_started.wait, 1.0),
                "inspection execution did not start",
            )
            async with asyncio.timeout(0.5):
                async with self.session.get(
                    f"{self.endpoint}/api/meta",
                    headers=headers,
                ) as response:
                    self.assertEqual(response.status, 200)
        finally:
            allow_execution.set()
            inspection_status, inspection_payload = await inspection

        self.assertEqual(inspection_status, 200)
        self.assertEqual(
            inspection_payload,
            {"query": "needle", "cursor": None},
        )
