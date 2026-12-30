"""Instance-scoped, durable verifiers for reusable local Web login links."""

from __future__ import annotations

import math
import pathlib
import secrets
import time
from contextlib import contextmanager
from dataclasses import asdict, dataclass, replace
from typing import Iterator

from bot.atomic_file import read_private_token_file
from bot.file_lock import acquire_file_lock, open_lock_file, release_file_lock
from bot.stores.versioned_records import (
    VersionedRecordsUnavailable,
    decode_versioned_records,
    write_versioned_records,
)
from bot.web_token_contract import (
    validate_web_token_id,
    validate_web_token_name,
    validate_web_token_ttl,
    web_token_id,
    web_token_verifier,
)


_SCHEMA_VERSION = 1


@dataclass(frozen=True, slots=True)
class WebTokenRecord:
    verifier: str
    name: str
    created_at: float
    expires_at: float | None
    last_used_at: float | None
    revoked_at: float | None

    @property
    def token_id(self) -> str:
        return web_token_id(self.verifier)

    def status(self, now: float) -> str:
        if self.revoked_at is not None:
            return "revoked"
        if self.expires_at is not None and self.expires_at <= now:
            return "expired"
        return "active"

    def summary(self, now: float) -> dict:
        return {
            "id": self.token_id,
            "name": self.name,
            "status": self.status(now),
            "created_at": self.created_at,
            "expires_at": self.expires_at,
            "last_used_at": self.last_used_at,
        }


class WebTokenStore:
    def __init__(self, data_dir: pathlib.Path):
        self._path = pathlib.Path(data_dir) / "web_tokens.json"

    def _read(self) -> dict[str, WebTokenRecord]:
        raw = read_private_token_file(self._path)
        if raw is None:
            return {}
        try:
            entries = decode_versioned_records(self._path, raw, schema_version=_SCHEMA_VERSION)
            records = {}
            for token_id, entry in entries.items():
                # Build with every field explicitly present. Missing expiry or
                # revocation metadata must never turn into an active grant.
                record = WebTokenRecord(**entry)
                if record.token_id != token_id:
                    raise ValueError
                validate_web_token_name(record.name)
                for stamp in (
                    record.created_at,
                    record.expires_at,
                    record.revoked_at,
                    record.last_used_at,
                ):
                    if stamp is not None and (
                        type(stamp) not in (int, float) or not math.isfinite(stamp) or stamp <= 0
                    ):
                        raise ValueError
                if record.created_at is None or (
                    record.expires_at is not None and record.expires_at <= record.created_at
                ):
                    raise ValueError
                records[token_id] = record
            return records
        except (VersionedRecordsUnavailable, ValueError, TypeError, OverflowError):
            raise ValueError("Invalid web_tokens.json") from None

    def _save(self, records: dict[str, WebTokenRecord]) -> None:
        write_versioned_records(
            self._path,
            {key: asdict(value) for key, value in records.items()},
            schema_version=_SCHEMA_VERSION,
        )

    @contextmanager
    def _locked(self) -> Iterator[dict[str, WebTokenRecord]]:
        with open_lock_file(self._path.with_suffix(".lock")) as handle:
            acquire_file_lock(handle, blocking=True)
            try:
                yield self._read()
            finally:
                release_file_lock(handle)

    def create(self, *, verifier: str, name: str, ttl_seconds: int | None) -> dict:
        token_id = web_token_id(verifier)
        validate_web_token_name(name)
        validate_web_token_ttl(ttl_seconds)
        with self._locked() as records:
            if token_id in records:
                raise ValueError("Web token ID already exists.")
            now = time.time()
            record = WebTokenRecord(
                verifier=verifier,
                name=name,
                created_at=now,
                expires_at=None if ttl_seconds is None else now + ttl_seconds,
                last_used_at=None,
                revoked_at=None,
            )
            records[token_id] = record
            self._save(records)
            return record.summary(now)

    def summaries(self) -> list[dict]:
        with self._locked() as records:
            now = time.time()
            newest = sorted(records.values(), key=lambda record: record.created_at, reverse=True)
            return [record.summary(now) for record in newest]

    def redeem(self, token: str) -> WebTokenRecord | None:
        try:
            verifier = web_token_verifier(token)
        except ValueError:
            return None
        token_id = web_token_id(verifier)
        with self._locked() as records:
            record = records.get(token_id)
            now = time.time()
            if (
                record is None
                or not secrets.compare_digest(record.verifier, verifier)
                or record.status(now) != "active"
            ):
                return None
            records[token_id] = replace(record, last_used_at=now)
            self._save(records)
            return records[token_id]

    def revoke(self, token_id: str) -> None:
        validate_web_token_id(token_id)
        with self._locked() as records:
            record = records.get(token_id)
            if record is None:
                raise ValueError("Unknown Focus Web token ID.")
            if record.revoked_at is None:
                records[token_id] = replace(record, revoked_at=time.time())
            # Retry a possibly failed directory sync even after a visible replace.
            self._save(records)
