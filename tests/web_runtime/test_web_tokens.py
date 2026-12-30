"""Reusable local credentials through a live HTTP and WebSocket Gateway."""

import asyncio
import threading
from unittest.mock import patch

from aiohttp import ClientSession, CookieJar, WSMsgType, WSServerHandshakeError

from bot.web_runtime.gateway import WebGateway
from bot.web_runtime.projection import FocusWebProjection
from bot.web_token_contract import new_web_token, web_token_verifier
from tests.web_runtime.gateway_harness import WebGatewayHarness


class WebTokenTests(WebGatewayHarness):
    def browser(self):
        session = ClientSession(cookie_jar=CookieJar(unsafe=True))
        self.addAsyncCleanup(session.close)
        return session

    async def control(self, action, **params):
        return await asyncio.to_thread(
            self.gateway.manage_web_tokens, f"web/token/{action}", params
        )

    async def create(self, name="Alice", ttl=None):
        token = new_web_token()
        result = await self.control(
            "create", name=name, verifier=web_token_verifier(token), ttl_seconds=ttl
        )
        self.assertEqual(result["endpoint"], self.endpoint)
        self.assertNotIn(token, str(result))
        return token, result["token"]["id"]

    async def login(self, browser, token, *, status=200):
        async with browser.post(
            f"{self.endpoint}/api/auth/bootstrap",
            json={"token": token},
            headers={"Origin": self.endpoint},
        ) as response:
            self.assertEqual(response.status, status)
            if status != 200:
                self.assertNotIn("Set-Cookie", response.headers)
                return None
            self.assertNotIn(token, response.headers["Set-Cookie"])
            return response.cookies["focus_web_session_default"].value

    async def meta_status(self, browser, document):
        async with browser.get(
            f"{self.endpoint}/api/meta", headers=self._client_headers(document)
        ) as response:
            return response.status

    async def connect(self, browser, token):
        cookie = await self.login(browser, token)
        document = await self._register_document(incarnation_id="tab", session=browser)
        socket = await self._connect_events(document, session=browser)
        self.addAsyncCleanup(socket.close)
        self.assertEqual((await socket.receive_json(timeout=3))["type"], "hello")
        return cookie, document, socket

    async def expect_disconnect(self, socket, revoked):
        event = await socket.receive_json(timeout=5)
        self.assertEqual(event["type"], "session_expired")
        self.assertEqual(event.get("reason") == "session_revoked", revoked)
        self.assertEqual((await socket.receive(timeout=3)).type, WSMsgType.CLOSE)

    async def test_repeated_login_and_precise_revocation_across_devices(self):
        alice, token_id = await self.create()
        bob, _ = await self.create("Bob")
        original = self.gateway._auth.bootstrap_token
        a, b, c = self.browser(), self.browser(), self.browser()
        cookie1, doc1, ws1 = await self.connect(a, alice)
        cookie2, doc2, ws2 = await self.connect(b, alice)
        self.assertNotEqual(cookie1, cookie2)
        self.assertEqual(await self.login(a, alice), cookie1)
        _, other, socket = await self.connect(c, bob)
        self.assertEqual(self.gateway._auth.bootstrap_token, original)
        await self._authenticate()
        local = await self._register_document(incarnation_id="local")
        result, _, _ = await asyncio.gather(
            self.control("revoke", id=token_id),
            self.expect_disconnect(ws1, True),
            self.expect_disconnect(ws2, True),
        )
        self.assertEqual(result, {"id": token_id, "status": "revoked"})
        for browser, doc in ((a, doc1), (b, doc2)):
            self.assertEqual(await self.meta_status(browser, doc), 401)
            with self.assertRaises(WSServerHandshakeError) as caught:
                await self._connect_events(doc, session=browser)
            self.assertEqual(caught.exception.status, 401)
        await self.login(a, alice, status=401)
        self.assertEqual(await self.meta_status(c, other), 200)
        self.assertEqual(await self.meta_status(self.session, local), 200)
        await socket.send_str("ping")
        self.assertEqual((await socket.receive(timeout=3)).data, "pong")
        self.assertEqual(await self.control("revoke", id=token_id), result)

    async def test_expiry_caps_session_even_after_renewal_and_closes_socket(self):
        token, token_id = await self.create(ttl=2)
        cookie, doc, socket = await self.connect(self.session, token)
        (summary,) = (await self.control("list"))["tokens"]
        self.assertEqual(summary["id"], token_id)
        self.assertIsNotNone(summary["last_used_at"])
        renewed = self.gateway._auth.renew_if_live(cookie)
        self.assertEqual(renewed.expires_at, summary["expires_at"])
        self.assertEqual(renewed.absolute_expires_at, summary["expires_at"])
        await self.expect_disconnect(socket, False)
        self.assertEqual(await self.meta_status(self.session, doc), 401)
        await self.login(self.session, token, status=401)

    async def test_new_gateway_accepts_only_surviving_links(self):
        token, _ = await self.create()
        revoked, token_id = await self.create("Bob")
        await self.login(self.session, token)
        await self.control("revoke", id=token_id)
        await asyncio.to_thread(self.gateway.stop)
        self.gateway = WebGateway(
            data_dir=self.root,
            config=self.gateway._config,
            projection=FocusWebProjection(),
            ports=self.gateway._ports,
        )
        self.endpoint = await asyncio.to_thread(self.gateway.start)
        await self.login(self.browser(), token)
        await self.login(self.browser(), revoked, status=401)
        await self.login(self.browser(), new_web_token(), status=401)
        await self.login(self.browser(), "fwt1.invalid", status=401)

    async def test_revocation_racing_verified_login_leaves_no_session(self):
        token, token_id = await self.create()
        verified, release = threading.Event(), threading.Event()
        store = self.gateway._web_tokens._store
        redeem = store.redeem

        def pause_after_verification(secret):
            record = redeem(secret)
            verified.set()
            assert release.wait(5)
            return record

        with patch.object(store, "redeem", side_effect=pause_after_verification):
            login = asyncio.create_task(self.login(self.session, token))
            self.assertTrue(await asyncio.to_thread(verified.wait, 3))
            try:
                revoke = asyncio.create_task(self.control("revoke", id=token_id))
                await asyncio.sleep(0.05)
                self.assertFalse(revoke.done())
            finally:
                release.set()
            cookie, _ = await asyncio.gather(login, revoke)
        self.assertIsNone(self.gateway._auth.authenticate(cookie))
        await self.login(self.browser(), token, status=401)

    async def test_control_rejects_bad_requests_and_failed_store_never_issues_session(self):
        token, _ = await self.create()
        for action, params in (
            ("list", {"extra": True}),
            ("bad", {}),
            ("revoke", {"id": ""}),
            ("create", {"verifier": web_token_verifier(token), "name": "x", "ttl_seconds": False}),
        ):
            with self.assertRaises(ValueError):
                await self.control(action, **params)
        with patch(
            "bot.stores.web_token_store.write_versioned_records", side_effect=OSError("disk")
        ):
            await self.login(self.session, token, status=500)
        self.assertFalse(self.gateway._auth._sessions)

    async def test_revocation_during_websocket_start_does_not_block_other_logins(self):
        alice, token_id = await self.create()
        bob, _ = await self.create("Bob")
        cookie = await self.login(self.session, alice)
        doc = await self._register_document(incarnation_id="slow-handshake")
        entered, release = threading.Event(), threading.Event()

        def slow_connection(client):
            entered.set()
            assert release.wait(8)

        with patch.object(self.gateway._ports, "client_connected", slow_connection):
            socket = await self._connect_events(doc)
            self.addAsyncCleanup(socket.close)
            self.assertTrue(await asyncio.to_thread(entered.wait, 3))
            revoke = asyncio.create_task(self.control("revoke", id=token_id))
            try:
                await self.expect_disconnect(socket, True)
                self.assertIsNone(self.gateway._auth.renew_if_live(cookie))
                await asyncio.wait_for(self.login(self.browser(), bob), timeout=3)
                await self.login(self.browser(), alice, status=401)
            finally:
                release.set()
            await revoke
        self.assertNotIn(doc["client_id"], self.gateway._websockets)
        self.assertNotIn(doc["client_id"], self.gateway._client_documents)
        self.assertFalse(self.gateway._socket_senders)

    async def test_uncertain_revocation_retires_sessions_and_can_be_retried(self):
        token, token_id = await self.create()
        cookie = await self.login(self.session, token)
        with patch("bot.atomic_file._fsync_directory", side_effect=OSError("sync failed")):
            with self.assertRaises(OSError):
                await self.control("revoke", id=token_id)
        self.assertIsNone(self.gateway._auth.authenticate(cookie))
        with patch("bot.atomic_file._fsync_directory") as sync:
            await self.control("revoke", id=token_id)
            sync.assert_called_once()
        await self.login(self.browser(), token, status=401)
