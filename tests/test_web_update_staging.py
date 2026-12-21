"""Cross-client admission, offline payload reuse and startup cleanup."""

import os
import pathlib
import time
import zipfile
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from unittest.mock import Mock

import pytest

from bot.installed_build_identity import InstalledBuildIdentity, write_installed_build_identity
from bot.installation import update, update_staging, wheel_download
from bot.installation.install_bundle import sha256_file
from bot.installation.offline import seal_wheelhouse, verify_wheelhouse
from bot.installation.python_runtime import venv_python
from bot.installation.update import FocusUpdateController, UpdateError

REV = "a" * 40


@pytest.fixture
def machine(tmp_path, monkeypatch):
    subject = FocusUpdateController(global_data_root=tmp_path)
    launch = Mock()
    discover = Mock(return_value=dict(revision=REV, version="", build_id="", digest=""))
    monkeypatch.setattr(update, "launch_worker", launch)
    monkeypatch.setattr(update, "resolve_candidate", discover)
    monkeypatch.setattr(update, "unavailable_reason", lambda: "")
    monkeypatch.setattr(update, "unit_active", lambda unit: False)
    return subject, launch, discover


def ready(subject):
    started = subject.start_check("main", "")
    op = started["operation_id"]
    staging = subject.journal.directory(op)
    python = venv_python(staging / "preflight-venv")
    python.parent.mkdir(parents=True)
    python.write_bytes(b"prepared")
    python.chmod(0o700)
    (staging / "preflight-venv" / "pyvenv.cfg").write_text("dedicated")
    bundle = staging / "install" / "focus-install-test.zip"
    bundle.parent.mkdir()
    bundle.write_bytes(b"test bundle")
    wheels = staging / "wheelhouse"
    wheels.mkdir()
    with zipfile.ZipFile(wheels / "focus-1-py3-none-any.whl", "w") as archive:
        archive.writestr("bot/__init__.py", "")
    seal_wheelhouse(wheels)
    requirements, _, _ = verify_wheelhouse(wheels)
    subject.journal.settle(op, "checking", state="ready", phase="ready", resolved_commit=REV,
                           staging_dir=str(staging), bundle_path=str(bundle), bundle_sha256=sha256_file(bundle),
                           offline_requirements=str(requirements), wheelhouse_path=str(wheels),
                           preflight={"python_runtime": {"version": "3.11"},
                                      "environment_stamp": update_staging.environment_stamp(staging / "preflight-venv")})
    return staging


@pytest.mark.parametrize("target", ["main", "stable"])
def test_current_skips_work_and_force_pins_queried_version(machine, tmp_path, target):
    subject, launch, discovery = machine
    channel = "stable" if target == "stable" else "local"
    if target == "stable":
        discovery.return_value.update(version="1.0", build_id="build", digest="b" * 64)
    write_installed_build_identity(tmp_path, InstalledBuildIdentity("1.0", channel, "build", REV))
    result = subject.start_check(target, "")
    assert result["check_result"]["outcome"] == "current"
    assert result["check_result"]["revision"] == REV
    assert result["staging_bytes"] == 0
    assert not subject.journal.path.exists()
    launch.assert_not_called()
    if target == "main":
        assert subject.start_check("main", REV)["check_result"]["outcome"] == "current"
        discovery.assert_called_once()
    forced = subject.start_check(target, "", True, "")
    assert forced["state"] == "checking" and forced["check_result"] is None
    assert forced["requested_commit"] == REV
    if target == "stable":
        assert forced["preflight"]["stable_sha256"] == "b" * 64
    launch.assert_called_once()


def test_explicit_abbreviation_requires_git_resolution(machine, tmp_path):
    subject, launch, discover = machine
    write_installed_build_identity(tmp_path, InstalledBuildIdentity("1.0", "local", "build", REV))
    assert subject.start_check("main", REV[:8])["requested_commit"] == REV[:8]
    discover.assert_not_called()
    launch.assert_called_once()


def test_web_and_mobile_reuse_verified_payload_without_modifying_it(machine):
    subject, launch, discover = machine
    staging = ready(subject)
    previous = subject.journal.read()
    files = {path: path.stat().st_mtime_ns for path in staging.rglob("*")}
    result = subject.start_check("main", "")
    assert result["check_result"]["outcome"] == "reused"
    assert result["operation_id"] == staging.name and result["staging_bytes"] > 0
    assert subject.snapshot()["check_result"] is None
    install = subject.installation_status()["installation_id"]
    batch = subject.prepare_latest(install, "main", staging.name, "1" * 32)
    assert batch["outcome"] == "prepared" and batch["operation"]["operation_id"] == staging.name
    assert subject.journal.read() == previous
    assert {path: path.stat().st_mtime_ns for path in staging.rglob("*")} == files
    discover.side_effect = UpdateError("offline")
    with pytest.raises(UpdateError, match="offline"):
        subject.start_check("main", "", True, staging.name)
    assert staging.exists() and subject.journal.read() == previous
    launch.assert_called_once()
    discover.side_effect = None
    with pytest.raises(UpdateError, match="更换"):
        subject.start_check("main", "", True, "")
    assert subject.start_check("main", "", True, staging.name)["operation_id"] != staging.name
    assert not staging.exists() and launch.call_count == 2


@pytest.mark.parametrize("broken", ["bundle_path", "offline_requirements", "wheels.json", "wheel", "python", "config"])
def test_damaged_preparation_is_replaced(machine, broken):
    subject, launch, _ = machine
    staging = ready(subject)
    if broken == "python":
        venv_python(staging / "preflight-venv").unlink()
    elif broken == "config":
        (staging / "preflight-venv" / "pyvenv.cfg").write_text("damaged")
    elif broken == "wheel":
        next((staging / "wheelhouse").glob("*.whl")).write_bytes(b"damaged")
    elif broken == "wheels.json":
        (staging / broken).unlink()
    else:
        pathlib.Path(subject.journal.read()[broken]).write_bytes(b"changed")
    result = subject.start_check("main", "")
    assert not staging.exists() and result["operation_id"] != staging.name
    assert result["state"] == "checking" and launch.call_count == 2


def test_current_does_not_replace_a_different_ready_target(machine, tmp_path):
    subject, launch, discovery = machine
    staging = ready(subject)
    write_installed_build_identity(tmp_path, InstalledBuildIdentity("1.0", "stable", "build", REV))
    discovery.return_value.update(version="1.0", build_id="build", digest="d" * 64)
    result = subject.start_check("stable", "")
    assert result["check_result"]["target"] == "stable"
    assert result["target"] == "main" and result["operation_id"] == staging.name
    assert subject.snapshot()["state"] == "ready" and staging.exists()
    launch.assert_called_once()


def test_web_and_batch_cannot_start_duplicate_workers(machine):
    subject, launch, discovery = machine
    install = subject.installation_status()["installation_id"]
    barrier = Barrier(2)

    def discover(*args):
        barrier.wait(timeout=5)
        return discovery.return_value

    discovery.side_effect = discover
    with ThreadPoolExecutor(max_workers=2) as pool:
        checks = [pool.submit(subject.start_check, "main", "", False, ""),
                  pool.submit(subject.prepare_latest, install, "main", "", "1" * 32)]
        assert sum(isinstance(f.exception(timeout=8), UpdateError) for f in checks) == 1
    launch.assert_called_once()


@pytest.mark.parametrize("state", ["checking", "cancelling", "applying", "unknown", "ready"])
def test_cleanup_protects_live_work_and_unconfirmed_units(machine, monkeypatch, state):
    subject, _, _ = machine
    staging = ready(subject)
    subject.journal.settle(staging.name, "ready", state=state)
    parent = staging.parent
    for name in ("b" * 32, "c" * 32, "d" * 32, "not-an-operation"):
        (parent / name).mkdir()
    external = parent.parent / "outside"
    external.mkdir()
    (parent / ("e" * 32)).symlink_to(external, target_is_directory=True)
    (parent / ("b" * 32) / "link").symlink_to(external, target_is_directory=True)
    monkeypatch.setattr(update, "unit_active", lambda unit: (None if "c" * 32 in unit else "d" * 32 in unit))
    subject.reclaim_staging()
    assert staging.exists() and not (parent / ("b" * 32)).exists()
    assert external.is_dir() and (parent / ("e" * 32)).is_symlink()
    assert all((parent / name).is_dir() for name in ("c" * 32, "d" * 32, "not-an-operation"))


@pytest.mark.parametrize("state", ["failed", "succeeded"])
def test_cleanup_after_restart_waits_for_updater_and_retains_result(machine, monkeypatch, state):
    subject, _, _ = machine
    staging = ready(subject)
    subject.journal.settle(staging.name, "ready", state="applying", unit=f"focus-update-{staging.name}-apply.service")
    restarted = FocusUpdateController(global_data_root=subject.journal.root)
    active = Mock(side_effect=[True, False, False, False])
    monkeypatch.setattr(update, "unit_active", active)

    def finish(_):
        assert staging.exists()
        subject.journal.settle(staging.name, "applying", state=state, phase=state)

    monkeypatch.setattr(update.time, "sleep", finish)
    restarted._cleanup_after_apply()
    assert not staging.exists()
    result = restarted.snapshot()
    assert result["operation_id"] == staging.name and result["state"] == state and result["staging_bytes"] == 0


def test_cleanup_failure_retries_without_changing_success(machine, monkeypatch):
    subject, _, _ = machine
    staging = ready(subject)
    subject.journal.settle(staging.name, "ready", state="succeeded", phase="succeeded")
    with monkeypatch.context() as context:
        context.setattr(update_staging, "remove_tree", Mock(side_effect=OSError("busy")))
        subject.reclaim_staging()
    assert staging.exists() and subject.snapshot()["state"] == "succeeded"
    subject.reclaim_staging()
    assert not staging.exists() and subject.snapshot()["state"] == "succeeded"


def test_redirected_parent_cannot_escape_managed_root(machine, tmp_path):
    subject, _, _ = machine
    external = tmp_path / "outside"
    protected = external / ("e" * 32)
    protected.mkdir(parents=True)
    (tmp_path / "web-updates").symlink_to(external, target_is_directory=True)
    subject.reclaim_staging()
    assert protected.exists() and subject.snapshot()["staging_bytes"] is None
    with pytest.raises(UpdateError, match="Unsafe"):
        subject.journal.directory(protected.name)


def test_progress_does_not_walk_staging(machine, monkeypatch):
    subject, _, _ = machine
    usage = Mock(side_effect=AssertionError("unexpected scan"))
    monkeypatch.setattr(update_staging, "staging_bytes", usage)
    subject.start_check("main", "")
    assert subject.snapshot()["staging_bytes"] is None
    subject.installation_status()
    usage.assert_not_called()


def test_retry_retention_usage_and_expiry_only_after_worker_exit(machine, tmp_path):
    subject, _, _ = machine
    op = subject.start_check("main", "")["operation_id"]
    retry = wheel_download.retry_directory(tmp_path)
    retry.mkdir(parents=True)
    part = retry / ("d" * 64 + ".part")
    part.write_bytes(b"partial")
    expired = time.time() - wheel_download.RETRY_TTL - 10
    os.utime(part, (expired, expired))
    for state in ("checking", "unknown", "cancelling"):
        subject.journal.settle(op, subject.journal.read()["state"], state=state)
        subject.reclaim_staging()
        assert part.exists()
    part.touch()
    subject.journal.settle(op, "cancelling", state="failed", phase="failed")
    subject.reclaim_staging()
    assert subject.snapshot()["staging_bytes"] > 0
    os.utime(part, (expired, expired))
    assert subject.snapshot()["staging_bytes"] == 0
    assert not part.exists()


def test_mobile_operation_includes_byte_sizes_without_changing_the_web_journal(machine):
    subject, _, _ = machine
    op = subject.start_check("main", "")["operation_id"]
    message = "nodejs-wheel-binaries · 35.7 KiB/s"
    progress = {"unit": "bytes", "current": 43407360, "total": 60588256}
    subject.journal.progress(op, "checking", phase="dependency_download", message=message, progress=progress)
    mobile = subject.installation_status()["operation"]
    assert mobile["progress"] == progress
    assert mobile["message"] == message + " · 41.4 MiB / 57.8 MiB"
    assert subject.snapshot()["message"] == message
