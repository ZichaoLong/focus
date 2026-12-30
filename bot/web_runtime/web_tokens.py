"""Coordinate durable Web credentials and their sessions on the Gateway loop."""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable

from bot.stores.web_token_store import WebTokenStore
from bot.web_runtime.auth import WebAuthManager, WebAuthSession
from bot.web_token_contract import WEB_TOKEN_PREFIX, validate_web_token_id


class WebTokenController:
    def __init__(
        self,
        store: WebTokenStore,
        auth: WebAuthManager,
        close_session: Callable[[str], Awaitable[None]],
    ) -> None:
        self._store = store
        self._auth = auth
        self._close_session = close_session
        # The file lock protects the records. This lock also covers the gap
        # between a verified read and the in-memory session commit.
        self._exchange = asyncio.Lock()

    async def exchange(self, token: str, previous_cookie: str) -> WebAuthSession | None:
        if not token.startswith(WEB_TOKEN_PREFIX):
            return self._auth.exchange_bootstrap(token)
        async with self._exchange:
            record = await asyncio.to_thread(self._store.redeem, token)
            if record is None:
                return None
            return self._auth.issue_web_token_session(
                record.token_id, record.expires_at, previous_cookie
            )

    async def control(self, method: str, params: dict, endpoint: str) -> dict:
        if method == "web/token/create" and set(params) == {"name", "verifier", "ttl_seconds"}:
            summary = await asyncio.to_thread(self._store.create, **params)
            return {"endpoint": endpoint, "token": summary}
        if method == "web/token/list" and not params:
            return {"tokens": await asyncio.to_thread(self._store.summaries)}
        if method == "web/token/revoke" and set(params) == {"id"}:
            token_id = validate_web_token_id(params["id"])
            await self._revoke(token_id)
            return {"id": token_id, "status": "revoked"}
        raise ValueError("Invalid Web token control request.")

    async def _revoke(self, token_id: str) -> None:
        # Stop existing sessions before the write, even if its final sync
        # fails. Keep exchanges serialized through persistence only. A slow
        # WebSocket close must not block other collaborators signing in.
        closing = None
        try:
            async with self._exchange:
                sessions = self._auth.revoke_web_token_sessions(token_id)
                closing = asyncio.gather(*(self._close_session(key) for key in sessions))
                await asyncio.to_thread(self._store.revoke, token_id)
        finally:
            if closing is not None:
                await closing
