"""Resumable wheel transfers for the independent updater.

Executed by path with the target Python before Focus is installed. Keep this
module stdlib-only outside the pip adapter. See docs/contracts/focus-web-update.zh-CN.md.
"""

from __future__ import annotations

import hashlib
import json
import os
import pathlib
import re
import shutil
import stat
import sys
import time

RETRY_LIMIT = 128 * 1024**2
RETRY_TTL = 24 * 3600
MAX_WHEEL = 512 * 1024**2
_PART = re.compile(r"[0-9a-f]{64}\.part")


def retry_directory(root: pathlib.Path) -> pathlib.Path:
    parent = root / "web-updates"
    retry = parent / "retry"
    if parent.is_symlink() or retry.is_symlink():
        raise OSError("Unsafe update retry directory")
    return retry


def retry_files(retry: pathlib.Path):
    if retry.is_symlink():
        raise OSError("Unsafe update retry directory")
    if retry.exists():
        for path in retry.iterdir():
            if _PART.fullmatch(path.name):
                info = path.lstat()
                if stat.S_ISREG(info.st_mode) and info.st_nlink == 1:
                    yield path, info


def prune(retry: pathlib.Path, *, clear: bool = False, reserve: int = 0,
          keep: pathlib.Path | None = None) -> None:
    """Reserve room before any writes. One machine-wide check owns the files."""
    now = time.time()
    used, count = reserve, int(keep is not None)
    for path, info in sorted(retry_files(retry), key=lambda entry: entry[1].st_mtime_ns, reverse=True):
        if path == keep:
            continue
        if (clear or not 0 <= now - info.st_mtime < RETRY_TTL or info.st_size == 0
                or used + info.st_size > RETRY_LIMIT or count >= 256):
            path.unlink()
        else:
            used += info.st_size
            count += 1
    if clear and retry.is_dir() and not any(retry.iterdir()):
        retry.rmdir()


class TransferError(Exception):
    """Retryable response or content error. Never includes a source URL."""


_FAILURES = frozenset({
    "", "network interrupted", "unexpected encoding", "invalid download response",
    "invalid wheel size", "wheel exceeds expected length", "incomplete response",
    "wheel checksum mismatch",
})


def _response_size(response, offset: int) -> tuple[int, int | None]:
    if response.status_code >= 400:
        raise TransferError(f"HTTP {response.status_code}")
    headers = response.headers
    if headers.get("Content-Encoding", "identity").lower() != "identity":
        raise TransferError("unexpected encoding")
    length = headers.get("Content-Length", "")
    size = int(length) if re.fullmatch(r"[0-9]{1,12}", length) else None
    if response.status_code == 200:
        # Some mirrors ignore Range. Never append a full response.
        return 0, size
    if response.status_code == 206 and offset:
        match = re.fullmatch(r"bytes ([0-9]{1,12})-([0-9]{1,12})/([0-9]{1,12})",
                             headers.get("Content-Range", ""))
        if match:
            start, end, total = map(int, match.groups())
            if (start == offset <= end and end + 1 == total
                    and (size is None or size == total - start)):
                return start, total
    raise TransferError("invalid download response")


def _digest(path: pathlib.Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


class WheelTransfer:
    def __init__(self, session, retry: pathlib.Path, progress, network_errors=(TimeoutError, ConnectionError)):
        self.session = session
        self.retry = retry
        self.progress = progress
        self.network_errors = network_errors

    def _fetch(self, url, dest, part, name):
        # Unhashed files never participate in a range request or cross-check reuse.
        path = part if part and part.exists() else dest
        offset = path.stat().st_size if part and path.exists() else 0
        headers = {"Accept-Encoding": "identity"}
        if offset:
            headers["Range"] = f"bytes={offset}-"
        with self.session.get(url, headers=headers, stream=True) as response:
            try:
                offset, total = _response_size(response, offset)
            except TransferError:
                if offset and response.status_code in {206, 416}:
                    path.unlink()
                raise
            if total is not None and not 0 < total <= MAX_WHEEL:
                raise TransferError("invalid wheel size")
            # An unbounded or oversized transfer can still finish and retry in
            # this operation's disposable pip directory, outside the retry store.
            target = part if part and total is not None and total <= RETRY_LIMIT else dest
            if target == part:
                prune(self.retry, reserve=total, keep=target)
            if path != target and path.exists():
                if offset:
                    path.replace(target)
                else:
                    path.unlink()
            current = offset
            self.progress(name, current, total)
            flags = os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW | (os.O_APPEND if offset else os.O_TRUNC)
            with os.fdopen(os.open(target, flags, 0o600), "wb") as stream:
                for chunk in response.iter_content(chunk_size=8192):
                    if not chunk:
                        continue
                    if current + len(chunk) > (total or MAX_WHEEL):
                        raise TransferError("wheel exceeds expected length")
                    stream.write(chunk)
                    current += len(chunk)
                    self.progress(name, current, total, len(chunk))
            if not current or (total is not None and current != total):
                raise TransferError("incomplete response")
            if total is None:
                self.progress(name, current, total)
        return target

    def download(self, link, location):
        filename = link.filename
        if not re.fullmatch(r"[A-Za-z0-9_.+-]{1,250}\.whl", filename):
            raise ValueError("Unsafe wheel filename")
        name = filename.split("-", 1)[0].replace("_", "-")
        dest = pathlib.Path(location) / filename
        digest = link.hash if link.hash_name == "sha256" else None
        if digest is not None and not re.fullmatch(r"[0-9a-f]{64}", digest):
            raise ValueError("Invalid wheel checksum")
        part = self.retry / (digest + ".part") if digest else None
        for path in (dest, part):
            if path and (path.is_symlink() or (path.exists() and (not path.is_file() or path.stat().st_nlink != 1))):
                raise ValueError("Unsafe transfer file")
        if part and part.exists() and _digest(part) == digest:
            shutil.copyfile(part, dest)
            self.progress(name, dest.stat().st_size, dest.stat().st_size)
            return str(dest), "application/octet-stream"

        for attempt in range(3):
            try:
                path = self._fetch(link.url_without_fragment, dest, part, name)
                if digest and _digest(path) != digest:
                    path.unlink()
                    raise TransferError("wheel checksum mismatch")
            except (TransferError, *self.network_errors) as exc:
                if attempt == 2:
                    reason = str(exc) if isinstance(exc, TransferError) else "network interrupted"
                    self.progress(name, None, None, failure=reason)
                    raise
                time.sleep(attempt + 1)
            else:
                if path != dest:
                    shutil.copyfile(path, dest)
                return str(dest), "application/octet-stream"
        raise AssertionError("exhausted download loop")


def publish_to(path: pathlib.Path):
    """Publish a small atomic snapshot, never pip output, headers or URLs."""
    last_time = 0.0
    last = ("", 0, None)
    received = 0

    def publish(name, current, total, added=0, *, failure=""):
        nonlocal last_time, last, received
        if failure:
            # Flush even the last sub-second sample on an interrupted stream.
            current, total = last[1:] if name == last[0] else (0, None)
        last = (name, current, total)
        received += added
        now = time.monotonic()
        if added and now - last_time < 0.5 and current != total:
            return
        temp = path.with_suffix(".tmp")
        temp.write_text(json.dumps([name, current, total, received, failure]), encoding="ascii")
        temp.replace(path)
        last_time = now

    return publish


def _size(value: int) -> str:
    if value >= 1024**2:
        return f"{value / 1024**2:.1f} MiB"
    if value >= 1024:
        return f"{value / 1024:.1f} KiB"
    return f"{value} B"


def sizes(current: int, total: int | None) -> str:
    return _size(current) + (f" / {_size(total)}" if total else "")


class DownloadProgress:
    """Parent-side progress probe. Only newly received bytes renew the deadline."""

    def __init__(self, path: pathlib.Path, report):
        self.path = path
        self.report = report
        self.last = ("", 0, None, 0, "")
        self.sample_time = 0.0
        self.sample_bytes = 0
        self.detail = ""
        self.failure = ""

    def __call__(self) -> bool:
        try:
            info = self.path.lstat()
            if not stat.S_ISREG(info.st_mode) or info.st_size > 512:
                return False
            with self.path.open("rb") as stream:
                data = json.loads(stream.read(512))
        except (FileNotFoundError, ValueError):
            return False
        if not isinstance(data, list) or len(data) != 5:
            return False
        name, current, total, received, failure = data
        if (not isinstance(name, str) or not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9.-]{0,249}", name)
                or type(current) is not int or not 0 <= current <= MAX_WHEEL
                or (total is not None and (type(total) is not int or not 0 < total <= MAX_WHEEL or current > total))
                or not isinstance(failure, str) or (failure not in _FAILURES and not re.fullmatch(r"HTTP [45][0-9]{2}", failure))
                or type(received) is not int or not self.last[3] <= received <= 2**53 or tuple(data) == self.last):
            return False
        now = time.monotonic()
        advanced = received > self.last[3]
        message = name
        if name != self.last[0] or current < self.last[1]:
            self.sample_time, self.sample_bytes = now, received
        elif advanced and now > self.sample_time:
            elapsed = now - self.sample_time
            message += f" · {_size(round((received - self.sample_bytes) / elapsed))}/s"
            if elapsed >= 3:
                self.sample_time, self.sample_bytes = now, received
        self.last = (name, current, total, received, failure)
        self.failure = failure
        self.detail = f"{name} · {sizes(current, total)}"
        self.report("dependency_download", message, current, total)
        return advanced


def main(args: list[str]) -> int:
    # pip 24.0 is bundled by the managed 3.11.15 runtime. Keep its resolver,
    # transport, authentication, certificates, tags and lock interpretation.
    # Only the single and batched HTTP wheel fetches use our transfer loop.
    from pip._internal.commands.download import DownloadCommand
    from pip._vendor.requests.exceptions import RequestException
    from pip._vendor.urllib3.exceptions import HTTPError

    root = pathlib.Path.cwd()
    retry = retry_directory(root.parent.parent)
    retry.mkdir(mode=0o700, exist_ok=True)
    prune(retry)
    progress = publish_to(root / "pip-tmp" / "transfer.json")

    class FocusDownload(DownloadCommand):
        def make_requirement_preparer(self, *args, **kwargs):
            preparer = super().make_requirement_preparer(*args, **kwargs)
            transfer = WheelTransfer(preparer._session, retry, progress,
                                     (RequestException, HTTPError, TimeoutError, ConnectionError))
            original = preparer._download

            def download(link, location):
                if link.is_wheel and link.scheme in {"http", "https"}:
                    return transfer.download(link, location)
                return original(link, location)

            def batch(links, location):
                for link in links:
                    yield link, download(link, location)

            preparer._download = download
            preparer._batch_download = batch
            return preparer

    return FocusDownload(name="download", summary="Download locked wheels").main(args)


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
