"""CLI presentation and local secret generation for Web collaborators."""

from __future__ import annotations

import argparse
import pathlib
import re
from datetime import datetime

from bot.cli_table import render_table
from bot.network_contract import parse_owned_web_gateway_endpoint
from bot.service_control_plane import (
    ServiceControlError,
    ServiceControlOutcomeUnknownError,
    control_request,
)
from bot.web_token_contract import (
    new_web_token,
    validate_web_token_id,
    validate_web_token_name,
    validate_web_token_ttl,
    web_token_id,
    web_token_verifier,
)


def _ttl(value: str | None) -> int | None:
    if value is None:
        value = "30d"
    match = re.fullmatch(r"([1-9][0-9]{0,9})([smhd])", value)
    if not match:
        raise ValueError("--ttl 需要正整数和单位 s、m、h 或 d，例如 30d。")
    return validate_web_token_ttl(
        int(match[1]) * {"s": 1, "m": 60, "h": 3600, "d": 86400}[match[2]]
    )


def _timestamp(value: object, *, missing: str = "-") -> str:
    if value is None:
        return missing
    if type(value) not in (int, float) or value <= 0:
        raise ValueError
    return datetime.fromtimestamp(value).astimezone().isoformat(timespec="seconds")


def _row(record: dict) -> list[str]:
    if (
        type(record) is not dict
        or set(record) != {"id", "name", "created_at", "expires_at", "last_used_at", "status"}
        or record["status"] not in ("active", "expired", "revoked")
        or record["created_at"] is None
    ):
        raise ValueError
    return [
        validate_web_token_id(record["id"]),
        validate_web_token_name(record["name"]),
        record["status"],
        _timestamp(record["created_at"]),
        _timestamp(record["expires_at"], missing="never"),
        _timestamp(record["last_used_at"]),
    ]


def run_web_token(args: argparse.Namespace, data_dir: pathlib.Path) -> int:
    action = args.token_action
    params = {}
    token_id = ""
    if action == "create":
        secret = new_web_token()
        verifier = web_token_verifier(secret)
        token_id = web_token_id(verifier)
        params = {
            "name": validate_web_token_name(args.name),
            "ttl_seconds": None if args.no_expiry else _ttl(args.ttl),
            "verifier": verifier,
        }
    elif action == "revoke":
        token_id = validate_web_token_id(args.id)
        params = {"id": token_id}

    try:
        result = control_request(data_dir, f"web/token/{action}", params, timeout_seconds=30)
        if type(result) is not dict:
            raise ValueError
        if action == "revoke":
            if result != {"status": "revoked", "id": token_id}:
                raise ValueError
            print(f"revoked {token_id}")
            return 0
        if action == "create":
            endpoint = parse_owned_web_gateway_endpoint(result["endpoint"]).origin
            record = result["token"]
            rows = [_row(record)]
            ttl = params["ttl_seconds"]
            expected_expiry = None if ttl is None else record["created_at"] + ttl
            if (
                record["id"] != token_id
                or record["name"] != args.name
                or record["status"] != "active"
                or record["expires_at"] != expected_expiry
            ):
                raise ValueError
        else:
            if type(result["tokens"]) is not list:
                raise ValueError
            rows = [_row(record) for record in result["tokens"]]
    except (
        ValueError,
        KeyError,
        TypeError,
        OverflowError,
        OSError,
        ServiceControlOutcomeUnknownError,
    ):
        if not token_id:
            raise ServiceControlError("无法核实 Web token 列表。") from None
        raise ServiceControlOutcomeUnknownError(
            f"请通过 web token list 核对 {token_id} 的状态。若创建后未取得链接，请吊销该 ID 后重新创建。"
        ) from None

    for line in render_table(["ID", "NAME", "STATUS", "CREATED", "EXPIRES", "LAST USED"], rows):
        print(line)
    if action == "create":
        print("\n此链接只显示一次，可反复登录并完全访问当前实例。请安全保存。")
        print(f"{endpoint}/#token={secret}")
    return 0
