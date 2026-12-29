"""Git source preparation, using a local upload-pack behind the updater's SSH transport."""

import os
import shlex
import subprocess
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from bot.installation import update_source
from bot.installation.update_process import GitRefUnavailable, UpdateError, run

URL = "ssh://example.invalid/repo.git"


def git(root, *args):
    return subprocess.check_output(["git", *args], cwd=root, text=True).strip()


@pytest.fixture
def upstream(tmp_path, monkeypatch):
    root = tmp_path / "upstream"
    root.mkdir()
    monkeypatch.setenv("GIT_CONFIG_NOSYSTEM", "1")
    monkeypatch.setenv("GIT_CONFIG_GLOBAL", os.devnull)
    git(root, "init", "-q", "-b", "main")
    for n in range(120):
        (root / f"source-{n}").write_text(str(n))
    git(root, "add", ".")
    commit = ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qam"]
    git(root, *commit, "pinned")
    revision = git(root, "rev-parse", "HEAD")
    (root / "source-0").write_text("moved")
    git(root, *commit, "main has advanced")

    ssh = tmp_path / "ssh"
    ssh.write_text('#!/bin/sh\necho fetch >> "$TRANSFER_LOG"\nexec git-upload-pack "$UPSTREAM"\n')
    ssh.chmod(0o700)
    monkeypatch.setenv("GIT_SSH_VARIANT", "ssh")
    monkeypatch.setenv("GIT_SSH_COMMAND", shlex.quote(str(ssh)))
    monkeypatch.setenv("UPSTREAM", str(root))
    monkeypatch.setenv("TRANSFER_LOG", str(tmp_path / "connections"))
    return revision


@pytest.mark.parametrize("mode", ["full", "short", "refused"])
def test_fetches_complete_source_once_and_checks_out_the_original_pin(tmp_path, upstream, mode, monkeypatch):
    checkout = tmp_path / "src"
    requested = upstream[:9] if mode == "short" else upstream
    events = []

    def report(phase, message, current, total):
        events.append((phase, current, total))
        if phase == "source_checkout":
            # Make further network access impossible before building the work tree.
            (tmp_path / "upstream").rename(tmp_path / "disconnected")

    def transport(command, **kwargs):
        if mode == "refused" and "--depth=1" in command:
            raise GitRefUnavailable("direct object request refused")
        return run(command, **kwargs)

    monkeypatch.setattr(update_source, "run", transport)
    assert update_source.checkout_source(checkout, URL, requested, report) == upstream
    assert git(checkout, "rev-parse", "HEAD") == upstream
    assert git(checkout, "rev-parse", "--is-shallow-repository") == ("true" if mode == "full" else "false")
    assert not git(checkout, "remote")
    assert not list((checkout / ".git/objects/pack").glob("*.promisor"))
    assert (tmp_path / "connections").read_text().splitlines() == ["fetch"]
    assert all((checkout / f"source-{n}").read_text() == str(n) for n in range(120))
    assert events[0][0] == "source_revision" and events[-1][0] == "source_checkout"
    assert any(phase == "source_clone" and current and total is None for phase, current, total in events)


def test_refused_missing_pin_must_not_silently_build_main(tmp_path, upstream, monkeypatch):
    def refuse(command, **kwargs):
        if "--depth=1" in command:
            raise GitRefUnavailable("refused")
        return run(command, **kwargs)

    monkeypatch.setattr(update_source, "run", refuse)
    with pytest.raises(UpdateError, match="missing or ambiguous"):
        update_source.checkout_source(tmp_path / "src", URL, "0" * 40, Mock())
    assert not (tmp_path / "src/source-0").exists()


def test_stalled_transport_times_out_without_downloading_history(tmp_path, upstream, monkeypatch):
    (tmp_path / "ssh").write_text('#!/bin/sh\necho fetch >> "$TRANSFER_LOG"\nexec sleep 30\n')
    monkeypatch.setattr(update_source, "SOURCE_IDLE_TIMEOUT", 0.5)
    with pytest.raises(UpdateError, match="git fetch: no new download bytes"):
        update_source.checkout_source(tmp_path / "src", URL, upstream, Mock())
    assert (tmp_path / "connections").read_text().splitlines() == ["fetch"]


@pytest.mark.parametrize("request_length", [8, 40])
def test_rejects_ambiguous_prefix_and_wrong_fetch_head(tmp_path, request_length, monkeypatch):
    requested = "a" * request_length
    output = "b" * 40 if request_length == 40 else "a" * 40 + "\n" + requested + "b" * 32
    execute = Mock(return_value=output)
    monkeypatch.setattr(update_source, "run", execute)
    with pytest.raises(UpdateError, match="ambiguous|does not match"):
        update_source.checkout_source(tmp_path / "src", URL, requested, Mock())
    assert not any("checkout" in call.args[0] for call in execute.call_args_list)


def test_pack_probe_counts_only_new_bytes_and_ignores_rename_and_index(tmp_path, monkeypatch):
    root = tmp_path / ".git/objects/pack"
    root.mkdir(parents=True)
    pack = root / "tmp_pack_something"
    report = Mock()
    monkeypatch.setattr(update_source, "time", SimpleNamespace(monotonic=Mock(side_effect=[1, 2, 4])))
    progress = update_source.PackProgress(tmp_path, "download", report)
    (root / "tmp_idx_foo").write_bytes(b"x" * 8192)
    assert not progress()
    pack.write_bytes(b"x" * 1024)
    assert progress() and not progress()
    report.assert_called_once_with("source_clone", "download · 1.0 KiB/s", 1024, None)
    pack.write_bytes(b"x" * 3072)
    assert progress()
    pack.rename(root / "pack-final.pack")
    assert not progress() and report.call_count == 2


@pytest.mark.parametrize("detail, reason", [
    ("Could not resolve proxy", "DNS lookup failed"),
    ("Authentication failed", "authentication or access denied"),
    ("Failed to connect", "connection failed"),
    ("Connection timed out", "network timed out"),
    ("fatal: early EOF", "connection interrupted"),
    ("SSL certificate problem", "certificate or SSH host key verification failed"),
    ("unexpected fatal message", "command failed"),
])
def test_git_errors_are_classified_without_returning_remote_text(tmp_path, monkeypatch, detail, reason):
    script = tmp_path / "git"
    script.write_text('#!/bin/sh\necho "$DIAGNOSTIC https://secret:user@example.invalid" >&2\nexit 128\n')
    script.chmod(0o700)
    monkeypatch.setenv("PATH", str(tmp_path))
    monkeypatch.setenv("DIAGNOSTIC", detail)
    with pytest.raises(UpdateError, match=reason) as exc:
        update_source.checkout_source(tmp_path / "source", URL, "a" * 40, Mock())
    assert "secret" not in str(exc.value) and "example.invalid" not in str(exc.value)
