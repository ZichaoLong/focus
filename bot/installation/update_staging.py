"""Filesystem boundary for one browser update's disposable build and offline payload."""

from __future__ import annotations

import hashlib
import logging
import os
import pathlib
import re
import shutil
import stat

from bot.installation.install_bundle import sha256_file
from bot.installation.offline import verify_wheelhouse
from bot.installation.python_runtime import venv_python
from bot.installation.update_process import UpdateError
from bot.installation.wheel_download import retry_directory, retry_files

_LOG = logging.getLogger(__name__)
_ID = re.compile(r"[0-9a-f]{32}")


def directory(root: pathlib.Path, operation_id: str) -> pathlib.Path:
    if not _ID.fullmatch(operation_id):
        raise UpdateError("Invalid update operation id")
    staging = root / "web-updates" / operation_id
    if staging.parent.is_symlink() or staging.is_symlink():
        raise UpdateError("Unsafe staging directory")
    return staging


def managed_ids(root: pathlib.Path) -> list[str]:
    parent = root / "web-updates"
    if parent.is_symlink():
        raise UpdateError("Unsafe staging directory")
    if not parent.is_dir():
        return []
    with os.scandir(parent) as entries:
        return [entry.name for entry in entries if _ID.fullmatch(entry.name)
                and entry.is_dir(follow_symlinks=False)]


def remove_tree(path: pathlib.Path) -> None:
    if path.is_symlink():
        raise UpdateError("Unsafe staging directory")
    if path.exists():
        shutil.rmtree(path)


def discard_build_files(staging: pathlib.Path, *names: str) -> None:
    # apply re-extracts the sealed bundle and runs from preflight-venv.
    for name in names:
        try:
            remove_tree(staging / name)
        except (OSError, UpdateError):
            _LOG.warning("Could not remove %s for update %s", name, staging.name, exc_info=True)


def staging_bytes(root: pathlib.Path) -> int | None:
    """Count allocated space only on demand, without descending through symlinks."""
    total = 0
    try:
        for _, info in retry_files(retry_directory(root)):
            total += info.st_blocks * 512 if hasattr(info, "st_blocks") else info.st_size
        pending = [directory(root, op) for op in managed_ids(root)]
        while pending:
            path = pending.pop()
            if path.is_symlink():
                continue
            with os.scandir(path) as entries:
                for entry in entries:
                    info = entry.stat(follow_symlinks=False)
                    if stat.S_ISDIR(info.st_mode):
                        pending.append(path / entry.name)
                    elif stat.S_ISREG(info.st_mode):
                        total += info.st_blocks * 512 if hasattr(info, "st_blocks") else info.st_size
    except (OSError, UpdateError):
        return None
    return total


def environment_stamp(venv: pathlib.Path) -> str:
    """Detect changed or missing trial-install files without rereading the entire venv."""
    digest = hashlib.sha256()
    pending = [venv]
    while pending:
        path = pending.pop()
        with os.scandir(path) as entries:
            for entry in sorted(entries, key=lambda item: item.name):
                info = entry.stat(follow_symlinks=False)
                if stat.S_ISDIR(info.st_mode):
                    pending.append(path / entry.name)
                else:
                    digest.update(os.fsencode(entry.path))
                    digest.update(f"\0{info.st_mode}:{info.st_size}:{info.st_ctime_ns}\0".encode())
    return digest.hexdigest()


def reusable(staging: pathlib.Path, operation: dict) -> bool:
    """Check the exact offline inputs without changing a possibly concurrent apply."""
    bundle = pathlib.Path(operation["bundle_path"])
    wheels = staging / "wheelhouse"
    requirements = staging / "offline-requirements.txt"
    venv = staging / "preflight-venv"
    python = venv_python(venv)
    runtime = operation["preflight"].get("python_runtime")
    if (not isinstance(runtime, dict) or not runtime
            or operation["staging_dir"] != str(staging)
            or bundle.parent != staging / "install"
            or operation["wheelhouse_path"] != str(wheels)
            or operation["offline_requirements"] != str(requirements)):
        return False
    try:
        if any(key in runtime and (not isinstance(runtime[key], str) or not pathlib.Path(runtime[key]).is_dir())
               for key in ("base_prefix", "stdlib")):
            return False
        if not wheels.is_dir() or wheels.is_symlink():
            return False
        for path in (bundle, python, venv / "pyvenv.cfg", requirements, staging / "wheels.json"):
            if not path.is_file() or path.resolve(strict=True) != path:
                return False
        stamp = operation["preflight"].get("environment_stamp")
        if stamp and stamp != environment_stamp(venv):
            return False
        if not os.access(python, os.X_OK) or sha256_file(bundle) != operation["bundle_sha256"]:
            return False
        verify_wheelhouse(wheels, read_only=True)
    except (OSError, RuntimeError, ValueError):
        return False
    return True
