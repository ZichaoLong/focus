"""Fetch the pinned main source into a fresh, self-contained update checkout."""

from __future__ import annotations

import pathlib
import re
import time
from collections.abc import Callable

from bot.installation.update_process import GitRefUnavailable, UpdateError, run
from bot.installation.wheel_download import sizes

Reporter = Callable[[str, str, int | None, int | None], None]
SOURCE_IDLE_TIMEOUT = 300


class PackProgress:
    """Observe index-pack's growing file, including its final atomic rename."""

    def __init__(self, checkout: pathlib.Path, message: str, report: Reporter):
        self.packs = checkout / ".git" / "objects" / "pack"
        self.report = report
        self.message = message
        self.current = self.sample_bytes = 0
        self.sample_time = time.monotonic()

    def __call__(self) -> bool:
        # A fresh fetch writes one pack. Never count .idx files, or count
        # the same pack twice if renamed while the directory is being read.
        current = 0
        for path in self.packs.iterdir():
            if path.name.startswith("tmp_pack_") or path.suffix == ".pack":
                try:
                    current = max(current, path.stat().st_size)
                except FileNotFoundError:
                    continue
        if current <= self.current:
            return False
        self.current = current
        now = time.monotonic()
        elapsed = now - self.sample_time
        message = self.message
        if elapsed >= 0.5:
            rate = round((current - self.sample_bytes) / elapsed)
            message += f" · {sizes(rate, None)}/s"
        if elapsed >= 3:
            self.sample_time, self.sample_bytes = now, current
        self.report("source_clone", message, current, None)
        return True


def checkout_source(checkout: pathlib.Path, url: str, requested: str, report: Reporter) -> str:
    """Fetch complete blobs once. A history lookup must still resolve the original request."""
    if not re.fullmatch("[0-9a-f]{7,40}", requested):
        raise UpdateError("Missing or invalid main commit")
    checkout.mkdir()
    report("source_revision", f"Preparing main commit {requested[:12]}", None, None)
    run(["git", "init", "--quiet"], cwd=checkout, label="git init")

    def fetch(history: bool) -> None:
        message = "Downloading main history" if history else "Downloading main source"
        report("source_clone", message, None, None)
        # Keep even small transfers packed. There is no promisor remote and
        # the URL is not persisted in the checkout used by the build.
        run(["git", "-c", "fetch.unpackLimit=1", "fetch", "--quiet", "--no-tags",
             "--no-recurse-submodules", "--no-auto-gc", *([] if history else ["--depth=1"]),
             "--", url, "refs/heads/main" if history else requested],
            cwd=checkout, label="git fetch", timeout=SOURCE_IDLE_TIMEOUT,
            advanced=PackProgress(checkout, "Git (main history)" if history else "Git", report))

    history = len(requested) < 40
    if not history:
        try:
            fetch(False)
        except GitRefUnavailable:
            history = True
    if history:
        fetch(True)
        report("source_revision", f"Resolving main commit {requested[:12]}", None, None)
        matches = run(["git", "rev-parse", "--disambiguate=" + requested],
                      cwd=checkout, label="git revision").splitlines()
        if len(matches) != 1 or not matches[0].startswith(requested):
            raise UpdateError("Requested commit is missing or ambiguous in main history")
        expected = matches[0]
    else:
        expected = requested

    def commit(ref: str) -> str:
        value = run(["git", "rev-parse", "--verify", ref + "^{commit}"],
                    cwd=checkout, label="git revision")
        if not re.fullmatch("[0-9a-f]{40}", value) or value != expected:
            raise UpdateError("Downloaded source does not match the requested main commit")
        return value

    revision = commit(expected if history else "FETCH_HEAD")
    if history:
        run(["git", "merge-base", "--is-ancestor", revision, "FETCH_HEAD"],
            cwd=checkout, label="verify main history")
    report("source_checkout", f"Checking out main commit {revision[:12]}", None, None)
    run(["git", "checkout", "--quiet", "--detach", revision], cwd=checkout, label="git checkout")
    return commit("HEAD")
