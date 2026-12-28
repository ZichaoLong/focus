"""One private, atomically replaced open-list preference per Focus instance."""

from __future__ import annotations

import json
import logging
from pathlib import Path
from uuid import uuid4

from bot.atomic_file import atomic_write_text


class WebOpenThreadsStore:
    """The instance service is the single writer. No runtime facts belong here."""

    def __init__(self, data_dir: Path) -> None:
        self.path = data_dir / "web_open_threads.json"

    def load(self) -> tuple[bool, set[str], bool]:
        """Return enabled, open IDs and whether a broken file was set aside."""
        try:
            raw = self.path.read_bytes()
        except FileNotFoundError:
            return True, set(), False
        try:
            record = json.loads(raw.decode("utf-8"))
            if not isinstance(record, dict) or type(record.get("version")) is not int:
                raise ValueError("Invalid Web open list")
            if record["version"] != 1:
                # A downgrade must never replace a newer format.
                raise OSError("Unsupported Web open list version")
            enabled = record.get("enabled")
            ids = record.get("threads")
            if (
                type(enabled) is not bool
                or not isinstance(ids, list)
                or (not enabled and ids)
                or any(not isinstance(key, str) or not key or key.strip() != key
                       or not key.isprintable() for key in ids)
                or len(set(ids)) != len(ids)
            ):
                raise ValueError("Invalid Web open list")
            return enabled, set(ids), False
        except (ValueError, RecursionError):
            backup = self.path.with_suffix(f".damaged-{uuid4().hex}.json")
            self.path.rename(backup)
            logging.getLogger(__name__).exception("Invalid Web open list preserved at %s", backup)
            return True, set(), True

    def save(self, enabled: bool, threads: set[str]) -> None:
        payload = {"version": 1, "enabled": enabled, "threads": sorted(threads) if enabled else []}
        atomic_write_text(self.path, json.dumps(payload) + "\n", mode=0o600)
