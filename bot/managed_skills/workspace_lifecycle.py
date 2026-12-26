"""Workspace installation lifecycle for FOCUS-packaged managed skills."""

from __future__ import annotations

import hashlib
import importlib
import pathlib
import shutil
import tempfile
from dataclasses import dataclass


_MANAGED_SKILL_MARKER = ".focus-managed"


@dataclass(frozen=True, slots=True)
class _ManagedSkillSpec:
    name: str
    package: str


_MANAGED_SKILLS: tuple[_ManagedSkillSpec, ...] = (
    _ManagedSkillSpec(
        name="feishu-send-image", package="bot.managed_skills.feishu_send_image"
    ),
    _ManagedSkillSpec(
        name="feishu-scheduled-prompts",
        package="bot.managed_skills.feishu_scheduled_prompts",
    ),
)
SKILL_NAMES = tuple(spec.name for spec in _MANAGED_SKILLS)
_DEFAULT_MANAGED_SKILL_NAME = SKILL_NAMES[0]


def _managed_skill_spec(skill_name: str) -> _ManagedSkillSpec:
    normalized = str(skill_name or "").strip()
    for spec in _MANAGED_SKILLS:
        if spec.name == normalized:
            return spec
    raise ValueError(f"未知受管 skill：{normalized}")


def _managed_skill_source_dir(
    skill_name: str = _DEFAULT_MANAGED_SKILL_NAME,
) -> pathlib.Path:
    package = importlib.import_module(_managed_skill_spec(skill_name).package)
    return pathlib.Path(package.__file__).resolve().parent / "skill"


def _managed_skill_target_dir(
    skill_name: str = _DEFAULT_MANAGED_SKILL_NAME,
) -> pathlib.Path:
    return pathlib.Path.cwd() / ".agents" / "skills" / skill_name


def _managed_skill_marker_path(skill_dir: pathlib.Path) -> pathlib.Path:
    return skill_dir / _MANAGED_SKILL_MARKER


def _version(root: pathlib.Path) -> str:
    """Identify the packaged content even across different builds of one release."""
    digest = hashlib.sha256()
    for path in sorted(root.rglob("*")):
        relative = path.relative_to(root)
        if path.is_symlink():
            raise ValueError(f"skill 内有符号链接，拒绝处理：{path}")
        if "__pycache__" in relative.parts or relative.as_posix() == _MANAGED_SKILL_MARKER:
            continue
        if not path.is_dir():
            if not path.is_file():
                raise ValueError(f"skill 中存在特殊文件：{path}")
            digest.update(relative.as_posix().encode() + b"\0")
            digest.update(hashlib.sha256(path.read_bytes()).digest())
    return digest.hexdigest()


def _managed_version(target: pathlib.Path) -> str | None:
    marker = _managed_skill_marker_path(target)
    if not marker.is_file() or marker.is_symlink():
        return None
    lines = marker.read_text(encoding="utf-8").splitlines()
    if lines[:2] != ["managed_by=focus", f"skill={target.name}"]:
        return None
    if len(lines) == 2:
        return "legacy"
    if len(lines) == 3 and lines[2].startswith("sha256="):
        return lines[2].removeprefix("sha256=")
    return None


def _selected(skill_name: str | None) -> tuple[_ManagedSkillSpec, ...]:
    return (_managed_skill_spec(skill_name),) if skill_name is not None else _MANAGED_SKILLS


@dataclass(frozen=True, slots=True)
class _SkillStatus:
    source: pathlib.Path
    target: pathlib.Path
    available: str
    installed: str
    state: str


def _status(spec: _ManagedSkillSpec) -> _SkillStatus:
    source = _managed_skill_source_dir(spec.name)
    if not (source / "SKILL.md").is_file():
        raise ValueError(f"skill 源目录不完整：{source}")
    target = _managed_skill_target_dir(spec.name)
    available = _version(source)
    if target.is_symlink() or (target.exists() and not target.is_dir()):
        return _SkillStatus(source, target, available, "-", "unmanaged")
    if not target.exists():
        return _SkillStatus(source, target, available, "-", "missing")
    managed = _managed_version(target)
    installed = _version(target)
    if managed is None:
        state = "unmanaged"
    elif managed == "legacy":
        state = "legacy"
    elif managed != installed:
        state = "modified"
    else:
        state = "current" if installed == available else "outdated"
    return _SkillStatus(source, target, available, installed, state)


def _handle_skill_status(skill_name: str | None = None) -> int:
    for spec in _selected(skill_name):
        status = _status(spec)
        print(f"{spec.name}: {status.state}  installed={status.installed[:12]}  available={status.available[:12]}")
        print(f"target: {status.target}")
        if status.state == "legacy":
            print("旧标记无法检测本地修改，更新或卸载前请检查并备份。")
    return 0


def _install_copy(status: _SkillStatus) -> None:
    target = status.target
    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=target.parent) as temp:
        staging = pathlib.Path(temp) / "new"
        previous = pathlib.Path(temp) / "old"
        shutil.copytree(status.source, staging, ignore=shutil.ignore_patterns("__pycache__"))
        _managed_skill_marker_path(staging).write_text(
            f"managed_by=focus\nskill={target.name}\nsha256={status.available}\n", encoding="utf-8",
        )
        if target.exists():
            target.rename(previous)
        try:
            staging.rename(target)
        except OSError:
            if previous.exists():
                previous.rename(target)
            raise


def _handle_skill_install(skill_name: str | None = None, *, update_only: bool = False) -> int:
    plan = [_status(spec) for spec in _selected(skill_name)]
    for status in plan:
        if status.state == "modified":
            raise ValueError(f"受管 skill 有本地修改，请先备份并核对：{status.target}")
        if status.state == "unmanaged" and status.installed != status.available and not update_only:
            raise ValueError(f"目标 skill 已存在且不是 FOCUS 受管安装，请先手动处理：{status.target}")

    for status in plan:
        name = status.target.name
        if update_only and status.state in {"missing", "unmanaged"}:
            print(f"跳过非受管或未安装的 skill: {name}")
            continue
        if status.state in {"current", "unmanaged"}:
            print(f"当前目录已可用 skill: {name}")
        else:
            _install_copy(status)
            print(f"{'已更新' if update_only else '已安装'} skill: {name} ({status.available[:12]})")
        print(f"target: {status.target}")
    return 0


def _handle_skill_uninstall(skill_name: str | None = None) -> int:
    plan = [_status(spec) for spec in _selected(skill_name)]
    for status in plan:
        if status.state in {"unmanaged", "modified"}:
            raise ValueError(f"目标 skill 未受管或有本地修改，拒绝删除：{status.target}")
    for status in plan:
        if status.state == "missing":
            print(f"未安装 skill: {status.target.name}")
            continue
        shutil.rmtree(status.target)
        print(f"已卸载 skill: {status.target.name}")
        print(f"target: {status.target}")
    return 0
