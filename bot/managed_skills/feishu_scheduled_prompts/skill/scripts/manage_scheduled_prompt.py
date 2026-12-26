from __future__ import annotations

import argparse
import json
import os
import pathlib
import re
import shutil
import subprocess
import sys
from dataclasses import asdict, dataclass, replace
from datetime import datetime, timezone

_TASK_ID_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{0,63}$")
_UNIT_PREFIX = "focus-scheduled"
_UNIT_SCALAR_FORBIDDEN = {"\x00", "\r", "\n"}


@dataclass(frozen=True, slots=True)
class ScheduledTaskSpec:
    task_id: str
    instance: str
    binding_id: str
    on_calendar: str
    description: str
    prompt_file: str
    ctl_path: str
    synthetic_source: str
    display_mode: str
    created_at: str
    expected_thread_id: str = ""  # Existing tasks follow their binding.

    @property
    def unit_name(self) -> str:
        return f"{_UNIT_PREFIX}-{self.task_id}"


def _xdg_data_home() -> pathlib.Path:
    raw = os.environ.get("XDG_DATA_HOME", "").strip()
    if raw:
        return pathlib.Path(raw).expanduser()
    return pathlib.Path.home() / ".local" / "share"


def _xdg_config_home() -> pathlib.Path:
    raw = os.environ.get("XDG_CONFIG_HOME", "").strip()
    if raw:
        return pathlib.Path(raw).expanduser()
    return pathlib.Path.home() / ".config"


def scheduled_task_root() -> pathlib.Path:
    return _xdg_data_home() / "focus" / "scheduled-tasks"


def systemd_user_dir() -> pathlib.Path:
    return _xdg_config_home() / "systemd" / "user"


def task_dir(task_id: str) -> pathlib.Path:
    return scheduled_task_root() / task_id


def metadata_path(task_id: str) -> pathlib.Path:
    return task_dir(task_id) / "task.json"


def prompt_path(task_id: str) -> pathlib.Path:
    return task_dir(task_id) / "prompt.txt"


def service_unit_path(task_id: str) -> pathlib.Path:
    return systemd_user_dir() / f"{_UNIT_PREFIX}-{task_id}.service"


def timer_unit_path(task_id: str) -> pathlib.Path:
    return systemd_user_dir() / f"{_UNIT_PREFIX}-{task_id}.timer"


def normalize_task_id(task_id: str) -> str:
    normalized = str(task_id or "").strip().lower()
    if not _TASK_ID_RE.fullmatch(normalized):
        raise ValueError("task_id 只允许小写 ASCII、数字、点、下划线、短横线，且长度 1-64。")
    return normalized


def _default_data_root() -> pathlib.Path:
    raw = os.environ.get("FOCUS_DATA_ROOT", "").strip()
    if raw:
        return pathlib.Path(raw).expanduser()
    return pathlib.Path.home() / ".local" / "share" / "focus"


def _default_bin_dir() -> pathlib.Path:
    raw = os.environ.get("FOCUS_BIN_DIR", "").strip()
    if raw:
        return pathlib.Path(raw).expanduser()
    return pathlib.Path.home() / ".local" / "bin"


def _is_executable_file(path: pathlib.Path) -> bool:
    return path.is_file() and os.access(path, os.X_OK)


def _unit_scalar(value: str, field_name: str, *, allow_empty: bool = True) -> str:
    normalized = str(value or "").strip()
    if any(char in normalized for char in _UNIT_SCALAR_FORBIDDEN):
        raise ValueError(f"{field_name} 不能包含换行或 NUL 字符。")
    if not allow_empty and not normalized:
        raise ValueError(f"{field_name} 不能为空。")
    return normalized


def _normalize_executable_path(value: str, field_name: str) -> str:
    normalized = str(value or "").strip()
    if not normalized or any(char in normalized for char in _UNIT_SCALAR_FORBIDDEN):
        raise ValueError(f"{field_name} 必须是可执行文件路径。")
    detected = shutil.which(normalized) if "/" not in normalized else ""
    path = pathlib.Path(detected or normalized).expanduser().resolve()
    if not _is_executable_file(path):
        raise ValueError(f"{field_name} 不存在或不可执行：{path}")
    return str(path)


def detect_ctl_path(explicit_path: str = "") -> str:
    normalized = str(explicit_path or "").strip()
    if normalized:
        return _normalize_executable_path(normalized, "--ctl-path")
    detected = shutil.which("focusctl")
    if detected:
        return _normalize_executable_path(detected, "focusctl")
    for candidate in (
        _default_bin_dir() / "focusctl",
        _default_data_root() / ".venv" / "bin" / "focusctl",
    ):
        if _is_executable_file(candidate):
            return str(candidate.resolve())
    raise ValueError(
        "未找到 `focusctl`；已检查 PATH、FOCUS_BIN_DIR/default ~/.local/bin "
        "以及 FOCUS_DATA_ROOT/default managed .venv。也可以通过 --ctl-path 显式指定。"
    )


def _run_systemctl(*args: str, check: bool = True) -> subprocess.CompletedProcess[str]:
    command = ["systemctl", "--user", *args]
    return subprocess.run(command, check=check, text=True, capture_output=True)


def _write_text(path: pathlib.Path, contents: str, *, mode: int = 0o600) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, mode)
    try:
        os.fchmod(fd, mode)
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            fd = -1
            handle.write(contents)
    finally:
        if fd >= 0:
            os.close(fd)


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def _execstart(spec: ScheduledTaskSpec) -> str:
    command = [
        _unit_scalar(spec.ctl_path, "ctl_path", allow_empty=False),
        "--instance",
        _unit_scalar(spec.instance, "instance", allow_empty=False),
        "prompt",
        "send",
        "--binding-id",
        _unit_scalar(spec.binding_id, "binding_id", allow_empty=False),
        "--text-file",
        _unit_scalar(spec.prompt_file, "prompt_file", allow_empty=False),
        "--synthetic-source",
        _unit_scalar(spec.synthetic_source, "synthetic_source", allow_empty=False),
        "--display-mode",
        _unit_scalar(spec.display_mode, "display_mode", allow_empty=False),
    ]
    if spec.expected_thread_id:
        command.extend([
            "--expected-thread-id",
            _unit_scalar(spec.expected_thread_id, "expected_thread_id", allow_empty=False),
        ])
    # Pass argv directly. ':' disables environment expansion and '%%' escapes unit specifiers.
    return ":" + " ".join(
        json.dumps(arg, ensure_ascii=False).replace("%", "%%") for arg in command
    )


def render_service_unit(spec: ScheduledTaskSpec) -> str:
    description = _unit_scalar(
        spec.description or f"FOCUS scheduled prompt: {spec.task_id}",
        "description",
        allow_empty=False,
    )
    return "\n".join(
        [
            "[Unit]",
            f"Description={description}",
            "",
            "[Service]",
            "Type=oneshot",
            f"ExecStart={_execstart(spec)}",
            "",
        ]
    )


def render_timer_unit(spec: ScheduledTaskSpec) -> str:
    description = _unit_scalar(
        spec.description or f"FOCUS scheduled timer: {spec.task_id}",
        "description",
        allow_empty=False,
    )
    on_calendar = _unit_scalar(spec.on_calendar, "on_calendar", allow_empty=False)
    return "\n".join(
        [
            "[Unit]",
            f"Description={description}",
            "",
            "[Timer]",
            f"OnCalendar={on_calendar}",
            "Persistent=true",
            f"Unit={spec.unit_name}.service",
            "",
            "[Install]",
            "WantedBy=timers.target",
            "",
        ]
    )


def save_spec(spec: ScheduledTaskSpec, *, prompt_text: str, replace_existing: bool = False) -> None:
    normalized_task_id = normalize_task_id(spec.task_id)
    prompt_file = prompt_path(normalized_task_id)
    stored = replace(spec, task_id=normalized_task_id, prompt_file=str(prompt_file))
    service = render_service_unit(stored)
    timer = render_timer_unit(stored)
    root = scheduled_task_root()
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    os.chmod(root, 0o700)
    directory = task_dir(normalized_task_id)
    try:
        directory.mkdir(mode=0o700, exist_ok=replace_existing)
    except FileExistsError as exc:
        raise ValueError(f"当前用户已存在同名任务：{normalized_task_id}，请先 show 核对。") from exc
    os.chmod(directory, 0o700)
    _write_text(prompt_file, prompt_text)
    _write_text(metadata_path(normalized_task_id), json.dumps(asdict(stored), ensure_ascii=False, indent=2) + "\n")
    _write_text(service_unit_path(normalized_task_id), service)
    _write_text(timer_unit_path(normalized_task_id), timer)


def load_spec(task_id: str) -> ScheduledTaskSpec:
    task_id = normalize_task_id(task_id)
    path = metadata_path(task_id)
    if not path.exists():
        raise ValueError(f"未找到 task：{task_id}")
    raw = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(raw, dict) or raw.get("task_id") != task_id:
        raise ValueError(f"任务元数据与目录不匹配：{task_id}")
    try:
        return ScheduledTaskSpec(**raw)
    except TypeError as exc:
        raise ValueError(f"任务元数据格式错误：{task_id}") from exc


def list_specs() -> list[ScheduledTaskSpec]:
    root = scheduled_task_root()
    if not root.exists():
        return []
    specs: list[ScheduledTaskSpec] = []
    for child in sorted(root.iterdir()):
        if not child.is_dir():
            continue
        meta = child / "task.json"
        if not meta.exists():
            continue
        specs.append(load_spec(child.name))
    return specs


def create_task(args: argparse.Namespace) -> int:
    task_id = normalize_task_id(args.task_id)
    expected = ""
    if not args.follow_binding:
        expected = _unit_scalar(
            args.thread_id if args.thread_id is not None else os.environ.get("CODEX_THREAD_ID", ""),
            "--thread-id 或 CODEX_THREAD_ID",
            allow_empty=False,
        )
    ctl_path = detect_ctl_path(args.ctl_path)
    prompt_text = pathlib.Path(args.prompt_file).expanduser().read_text(encoding="utf-8")
    spec = ScheduledTaskSpec(
        task_id=task_id,
        instance=str(args.instance or "").strip(),
        binding_id=str(args.binding_id or "").strip(),
        expected_thread_id=expected,
        on_calendar=_unit_scalar(args.on_calendar, "on_calendar", allow_empty=False),
        description=_unit_scalar(args.description, "description"),
        prompt_file="",
        ctl_path=ctl_path,
        synthetic_source=str(args.synthetic_source or "schedule").strip() or "schedule",
        display_mode=str(args.display_mode or "silent").strip() or "silent",
        created_at=_utc_now_iso(),
    )
    existed = any(path.exists() for path in (task_dir(task_id), service_unit_path(task_id), timer_unit_path(task_id)))
    if existed:
        if not args.replace:
            raise ValueError(f"当前用户已存在同名任务：{task_id}，请先 show 核对，再用 --replace 更新。")
        previous = load_spec(task_id)
        if (previous.instance, previous.binding_id, previous.expected_thread_id) != (
            spec.instance, spec.binding_id, spec.expected_thread_id
        ):
            raise ValueError("同名任务的实例、绑定或目标线程不同，请使用新的 task id。")
    save_spec(spec, prompt_text=prompt_text, replace_existing=existed)
    _run_systemctl("daemon-reload")
    _run_systemctl("enable", f"{spec.unit_name}.timer")
    _run_systemctl("restart" if existed else "start", f"{spec.unit_name}.timer")
    print(f"task: {task_id}")
    print(f"instance: {spec.instance}")
    print(f"binding: {spec.binding_id}")
    print(f"target: {spec.expected_thread_id or 'follow-binding'}")
    print(f"on_calendar: {spec.on_calendar}")
    print(f"prompt_file: {prompt_path(task_id)}")
    print(f"service_unit: {service_unit_path(task_id)}")
    print(f"timer_unit: {timer_unit_path(task_id)}")
    print(f"result: {'updated' if existed else 'created'}")
    return 0


def list_tasks() -> int:
    specs = list_specs()
    if not specs:
        print("当前没有已登记的 scheduled tasks。")
        return 0
    print("TASK_ID\tINSTANCE\tBINDING\tTARGET\tON_CALENDAR\tDISPLAY\tDESCRIPTION")
    for spec in specs:
        print(
            "\t".join(
                [
                    spec.task_id,
                    spec.instance,
                    spec.binding_id,
                    spec.expected_thread_id or "follow-binding",
                    spec.on_calendar,
                    spec.display_mode,
                    spec.description or "-",
                ]
            )
        )
    return 0


def show_task(task_id: str) -> int:
    spec = load_spec(task_id)
    print(f"task: {spec.task_id}")
    print(f"instance: {spec.instance}")
    print(f"binding: {spec.binding_id}")
    print(f"target: {spec.expected_thread_id or 'follow-binding'}")
    print(f"on_calendar: {spec.on_calendar}")
    print(f"display_mode: {spec.display_mode}")
    print(f"synthetic_source: {spec.synthetic_source}")
    print(f"description: {spec.description or '-'}")
    print(f"prompt_file: {spec.prompt_file}")
    print(f"service_unit: {service_unit_path(spec.task_id)}")
    print(f"timer_unit: {timer_unit_path(spec.task_id)}")
    print(f"created_at: {spec.created_at}")
    return 0


def remove_task(task_id: str) -> int:
    spec = load_spec(task_id)
    _run_systemctl("disable", "--now", f"{spec.unit_name}.timer", check=False)
    _run_systemctl("reset-failed", f"{spec.unit_name}.timer", f"{spec.unit_name}.service", check=False)
    for path in (
        service_unit_path(spec.task_id),
        timer_unit_path(spec.task_id),
        metadata_path(spec.task_id),
        prompt_path(spec.task_id),
    ):
        try:
            path.unlink()
        except FileNotFoundError:
            pass
    try:
        task_dir(spec.task_id).rmdir()
    except OSError:
        pass
    _run_systemctl("daemon-reload")
    print(f"task: {spec.task_id}")
    print("result: removed")
    return 0


def run_task_now(task_id: str) -> int:
    spec = load_spec(task_id)
    _run_systemctl("start", f"{spec.unit_name}.service")
    print(f"task: {spec.task_id}")
    print("result: started-now")
    return 0


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="manage_scheduled_prompt.py",
        description="Manage Linux systemd --user timers that send future prompts into Feishu-bound Codex threads.",
    )
    subparsers = parser.add_subparsers(dest="command", required=True)

    create = subparsers.add_parser("create")
    create.add_argument("--task-id", required=True)
    create.add_argument("--instance", required=True)
    create.add_argument("--binding-id", required=True)
    target = create.add_mutually_exclusive_group()
    target.add_argument("--thread-id", help="Pin this thread (default CODEX_THREAD_ID).")
    target.add_argument("--follow-binding", action="store_true", help="Follow future thread switches.")
    create.add_argument("--replace", action="store_true", help="Replace a same-target task after inspection.")
    create.add_argument("--on-calendar", required=True)
    create.add_argument("--prompt-file", required=True)
    create.add_argument("--description", default="")
    create.add_argument("--synthetic-source", default="schedule")
    create.add_argument("--display-mode", choices=("silent", "announce"), default="silent")
    create.add_argument("--ctl-path", default="")

    subparsers.add_parser("list")

    show = subparsers.add_parser("show")
    show.add_argument("--task-id", required=True)

    remove = subparsers.add_parser("remove")
    remove.add_argument("--task-id", required=True)

    run_now = subparsers.add_parser("run-now")
    run_now.add_argument("--task-id", required=True)
    return parser


def main(argv: list[str] | None = None) -> int:
    if sys.platform != "linux":
        print("该 helper 当前只支持 Linux systemd --user。", file=sys.stderr)
        return 2
    if shutil.which("systemctl") is None:
        print("未找到 `systemctl`；该 helper 需要 systemd --user。", file=sys.stderr)
        return 2
    args = _build_parser().parse_args(argv)
    try:
        if args.command == "create":
            return create_task(args)
        if args.command == "list":
            return list_tasks()
        if args.command == "show":
            return show_task(args.task_id)
        if args.command == "remove":
            return remove_task(args.task_id)
        if args.command == "run-now":
            return run_task_now(args.task_id)
    except subprocess.CalledProcessError as exc:
        message = (exc.stderr or exc.stdout or str(exc)).strip() or str(exc)
        print(message, file=sys.stderr)
        return 1
    except ValueError as exc:
        print(str(exc), file=sys.stderr)
        return 2
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
