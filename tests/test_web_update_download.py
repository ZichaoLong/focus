"""Real pip resolution against a private test index plus transfer and timeout boundaries."""

from __future__ import annotations

import hashlib
import io
import json
import os
import pathlib
import subprocess
import sys
import threading
import time
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from bot.installation import update_process, update_worker, wheel_download as download
from bot.installation.offline import seal_wheelhouse, verify_wheelhouse
from bot.installation.python_runtime import venv_python


def make_wheel(name, requires=""):
    dist = f"{name}-1.0.dist-info"
    metadata = f"Metadata-Version: 2.1\nName: {name}\nVersion: 1.0\n{requires}\n".encode()
    content = io.BytesIO()
    with zipfile.ZipFile(content, "w") as archive:
        archive.writestr(f"{dist}/METADATA", metadata)
        archive.writestr(f"{dist}/WHEEL", "Wheel-Version: 1.0\nRoot-Is-Purelib: true\nTag: py3-none-any\n")
        archive.writestr(f"{dist}/RECORD", "")
        archive.writestr(f"{name}/data", b"x" * 100_000)
    return f"{name}-1.0-py3-none-any.whl", content.getvalue(), metadata


def test_managed_pip_resumes_across_failed_preparations_and_preserves_resolution(tmp_path, monkeypatch):
    # Use the same ensurepip as the dedicated runtime, regardless of the pip used
    # to install test tools. Never consult the operator's index or configuration.
    for key in list(os.environ):
        if key.upper().startswith("PIP_") or key.lower().endswith("_proxy"):
            monkeypatch.delenv(key)
    monkeypatch.setenv("PIP_CONFIG_FILE", os.devnull)
    venv = tmp_path / "venv"
    subprocess.run([sys.executable, "-I", "-m", "venv", "--copies", str(venv)], check=True, timeout=60)
    root_name, root_bytes, _ = make_wheel("probe", "Requires-Dist: small\nRequires-Dist: large-lib>=1")
    local = tmp_path / root_name
    local.write_bytes(root_bytes)
    lock = tmp_path / "constraints.txt"
    lock.write_text("large-lib==1.0\nsmall==1.0\n")
    large, data, meta = make_wheel("large_lib")
    small, other, _ = make_wheel("small")
    digest = hashlib.sha256(data).hexdigest()
    wheel_requests = []
    interrupted = True

    class Index(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_GET(self):
            if self.path == "/simple/large-lib/":
                extra = f'data-dist-info-metadata="sha256={hashlib.sha256(meta).hexdigest()}"'
                self.send(f'<a href="/{large}#sha256={digest}" {extra}>{large}</a>'.encode(), html=True)
            elif self.path == "/simple/small/":
                sha = hashlib.sha256(other).hexdigest()
                self.send(f'<a href="/{small}#sha256={sha}">{small}</a>'.encode(), html=True)
            elif self.path == f"/{large}.metadata":
                self.send(meta)
            elif self.path == f"/{small}":
                wheel_requests.append((small, None))
                self.send(other)
            elif self.path == f"/{large}":
                header = self.headers.get("Range")
                wheel_requests.append((large, header))
                start = int(header[6:-1]) if header else 0
                self.send(data, start=start, truncate=interrupted)
            else:
                self.send_error(404)

        def send(self, body, *, html=False, start=0, truncate=False):
            self.send_response(206 if start else 200)
            self.send_header("Content-Type", "text/html" if html else "application/octet-stream")
            self.send_header("Content-Length", str(len(body) - start))
            if start:
                self.send_header("Content-Range", f"bytes {start}-{len(body)-1}/{len(body)}")
            self.end_headers()
            self.wfile.write(body[start:start + 16384] if truncate else body[start:])

    server = ThreadingHTTPServer(("127.0.0.1", 0), Index)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        monkeypatch.setenv("PIP_INDEX_URL", f"http://user:test-secret@127.0.0.1:{server.server_port}/simple")
        retry = download.retry_directory(tmp_path)
        bundle = SimpleNamespace(wheel_path=local, dependency_lock_path=lock)
        report = Mock()
        for operation in ("a", "b"):
            root = tmp_path / "web-updates" / (operation * 32)
            tmp = root / "pip-tmp"
            tmp.mkdir(parents=True)
            with update_worker._worker_environment(root):
                if interrupted:
                    with pytest.raises(update_process.UpdateError) as error:
                        update_worker._download_dependencies(venv_python(venv), root, bundle, report)
                    assert "large-lib · 48.0 KiB / " in str(error.value)
                    assert "test-secret" not in str(error.value)
                else:
                    wheels = update_worker._download_dependencies(venv_python(venv), root, bundle, report)
            snapshot = (tmp / "transfer.json").read_text()
            assert "test-secret" not in snapshot
            assert "test-secret" not in str(report.call_args_list)
            assert not list(tmp.glob("pip-*"))
            part = retry / (digest + ".part")
            if interrupted:
                assert part.read_bytes() == data[:49152]
                name, current, total, _, failure = json.loads(snapshot)
                assert (name, current, total) == ("large-lib", 49152, len(data))
                assert failure in {"network interrupted", "incomplete response"}
                assert failure in str(error.value)
                assert wheel_requests == [(small, None), (large, None), (large, "bytes=16384-"), (large, "bytes=32768-")]
                interrupted = False
            else:
                assert wheel_requests[4:] == [(large, "bytes=49152-")]
                assert (wheels / large).read_bytes() == data
                assert (wheels / small).read_bytes() == other
                assert (wheels / root_name).read_bytes() == root_bytes
                seal_wheelhouse(wheels)
                verify_wheelhouse(wheels)
                assert json.loads(snapshot) == ["large-lib", len(data), len(data), len(data) - 49152, ""]
    finally:
        server.shutdown()
        thread.join()
        server.server_close()


class Response:
    def __init__(self, body, status=200, **headers):
        self.body = body
        self.status_code = status
        self.headers = {"Content-Length": str(len(body)), **headers}

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def iter_content(self, chunk_size):
        yield self.body


@pytest.fixture
def transfer(tmp_path, monkeypatch):
    monkeypatch.setattr(download.time, "sleep", lambda seconds: None)
    digest = hashlib.sha256(b"abcdef").hexdigest()
    retry = download.retry_directory(tmp_path)
    retry.mkdir(parents=True)
    part = retry / (digest + ".part")
    session = Mock()
    link = SimpleNamespace(filename="example-1-py3-none-any.whl", hash_name="sha256", hash=digest,
                           url_without_fragment="https://test:secret@invalid/")
    subject = download.WheelTransfer(session, retry, Mock())
    return subject, session, link, part


@pytest.mark.parametrize("reply", [
    Response(b"abcdef"),  # Range ignored
    Response(b"", 416),
    Response(b"def", 206, **{"Content-Range": "bytes 2-4/5"}),
    Response(b"def", 206, **{"Content-Range": "bytes 3-5/7"}),
    Response(b"def", 206, **{"Content-Range": "bytes 3-5/6", "Content-Length": "2"}),
    Response(b"xxx", 206, **{"Content-Range": "bytes 3-5/6"}),  # digest mismatch
])
def test_bad_range_or_wrong_content_restarts_without_appending(transfer, tmp_path, reply):
    subject, session, link, part = transfer
    part.write_bytes(b"abc")
    session.get.side_effect = [reply, Response(b"abcdef")]
    path, _ = subject.download(link, tmp_path)
    assert pathlib.Path(path).read_bytes() == part.read_bytes() == b"abcdef"
    headers = [call.kwargs["headers"] for call in session.get.call_args_list]
    assert headers[0]["Range"] == "bytes=3-"
    if reply.status_code != 200:
        assert len(headers) == 2 and "Range" not in headers[1]


def test_wrong_digest_never_reaches_wheelhouse(transfer, tmp_path):
    subject, session, link, part = transfer
    session.get.return_value = Response(b"wrong")
    with pytest.raises(download.TransferError, match="checksum"):
        subject.download(link, tmp_path)
    assert not part.exists() and not (tmp_path / link.filename).exists()
    subject.progress.assert_called_with("example", None, None, failure="wheel checksum mismatch")


@pytest.mark.parametrize("error,reason", [
    (ConnectionError("https://test:secret@invalid/"), "network interrupted"),
    (Response(b"secret", 403), "HTTP 403"),
])
def test_failure_reason_does_not_forward_url_headers_or_body(transfer, tmp_path, error, reason):
    subject, session, link, part = transfer
    snapshot = tmp_path / "transfer.json"
    subject.progress = download.publish_to(snapshot)
    session.get.side_effect = [error] * 3
    with pytest.raises((download.TransferError, ConnectionError)):
        subject.download(link, tmp_path)
    assert "secret" not in snapshot.read_text()
    probe = download.DownloadProgress(snapshot, Mock())
    assert not probe() and probe.failure == reason
    assert not part.exists()


@pytest.mark.parametrize("case", ["oversize", "unhashed", "unknown"])
def test_wheels_outside_retry_policy_still_download(transfer, tmp_path, monkeypatch, case):
    subject, session, link, part = transfer
    response = Response(b"abcdef")
    if case == "oversize":
        monkeypatch.setattr(download, "RETRY_LIMIT", 4)
    elif case == "unhashed":
        link.hash_name = link.hash = None
    else:
        response.headers = {}
    session.get.return_value = response
    path, _ = subject.download(link, tmp_path)
    assert pathlib.Path(path).read_bytes() == b"abcdef"
    assert not part.exists() and "Range" not in session.get.call_args.kwargs["headers"]


def test_prune_before_write_last_modified_expiry_and_foreign_files(transfer, tmp_path, monkeypatch):
    subject, session, link, part = transfer
    monkeypatch.setattr(download, "RETRY_LIMIT", 10)
    now = time.time()
    old, new, expired = [part.parent / (c * 64 + ".part") for c in "123"]
    for path, age in [(old, 60), (new, 1), (expired, download.RETRY_TTL + 1)]:
        path.write_bytes(b"1234")
        os.utime(path, (now - age, now - age))
    unrelated = part.parent / "notes"
    unrelated.write_bytes(b"keep")
    part.write_bytes(b"abc")
    session.get.return_value = Response(b"def", 206, **{"Content-Range": "bytes 3-5/6"})
    subject.download(link, tmp_path)
    assert part.read_bytes() == b"abcdef" and new.exists()
    assert not old.exists() and not expired.exists()
    assert sum(info.st_size for _, info in download.retry_files(part.parent)) == 10
    download.prune(part.parent, clear=True)
    assert list(part.parent.iterdir()) == [unrelated]


@pytest.mark.parametrize("kind", ["file", "directory", "hardlink"])
def test_retry_never_writes_or_prunes_through_links(transfer, tmp_path, kind):
    subject, session, link, part = transfer
    outside = tmp_path / "outside"
    outside.mkdir()
    original = outside / part.name
    original.write_bytes(b"keep")
    if kind == "directory":
        part.parent.rmdir()
        part.parent.symlink_to(outside, target_is_directory=True)
        with pytest.raises(OSError):
            download.retry_directory(tmp_path)
        with pytest.raises(OSError):
            download.prune(part.parent, clear=True)
    else:
        if kind == "file":
            part.symlink_to(original)
        else:
            part.hardlink_to(original)
        with pytest.raises(ValueError, match="Unsafe"):
            subject.download(link, tmp_path)
        download.prune(part.parent, clear=True)
    assert original.read_bytes() == b"keep"
    session.get.assert_not_called()


def test_progress_validates_snapshot_and_excludes_resumed_bytes_from_rate(tmp_path, monkeypatch):
    path = tmp_path / "transfer.json"
    report = Mock()
    probe = download.DownloadProgress(path, report)
    assert not probe()
    for payload in [["https://a:secret@invalid", 1, None, 1, ""], ["pkg", 2, 1, 0, ""],
                    ["pkg", True, 1, 0, ""], ["pkg", 1, 2, 0, "HTTP 404: secret"]]:
        path.write_text(json.dumps(payload))
        assert not probe()
    report.assert_not_called()
    publish = download.publish_to(path)
    monkeypatch.setattr(download.time, "monotonic", lambda: 5)
    publish("large-lib", 41943040, 62914560)
    assert not probe()
    assert probe.detail == "large-lib · 40.0 MiB / 60.0 MiB"
    monkeypatch.setattr(download.time, "monotonic", lambda: 7)
    publish("large-lib", 41943040 + 73728, 62914560, 73728)
    assert probe()
    report.assert_called_with("dependency_download", "large-lib · 36.0 KiB/s", 41943040 + 73728, 62914560)
    assert not probe()
    assert report.call_count == 2


def test_slow_download_can_outlive_old_twenty_minute_limit(monkeypatch):
    # Simulate 30 minutes at one progress report per minute without sleeping.
    clock = 0.0

    class SlowChild:
        def wait(self, *, timeout):
            nonlocal clock
            clock += timeout
            if clock < 1800:
                raise subprocess.TimeoutExpired("pip", timeout)

    monkeypatch.setattr(update_process.time, "monotonic", lambda: clock)
    update_process._wait(SlowChild(), update_worker.DEPENDENCY_IDLE_TIMEOUT, lambda: clock % 60 == 0)
    assert clock == 1800


@pytest.mark.parametrize("advanced,reason", [(None, "timed out"), (lambda: False, "no new download bytes")])
def test_tool_output_cannot_renew_timeout_or_expose_secrets(tmp_path, advanced, reason):
    script = "import time\nwhile True: print('secret', flush=True); time.sleep(.01)"
    with pytest.raises(update_process.UpdateError, match=reason) as error:
        update_process.run([sys.executable, "-I", "-c", script], cwd=tmp_path, label="download",
                           timeout=0.25, advanced=advanced)
    assert "secret" not in str(error.value)
